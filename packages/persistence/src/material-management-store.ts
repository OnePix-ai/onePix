import {FileAssetReferenceStore} from "./asset-reference-store.js";
import {materialDeletionPlanSchema,type MaterialDeletionPlanV1} from "./material-deletion-plan.js";
import {createHash} from "node:crypto";
import {z} from "zod";
import {artifactRecordSchema,assetEntrySchema,assetRootBindingSchema,resourceScopeSchema,sameResourceScope} from "@onepix/domain";
import {assetPublicationIntentSchema,materialActionSchema,materialImportHandleSchema,materialOperationIdSchema,materialValueSchema} from "@onepix/application";
import {canonicalAgentJson,listAgentRecords,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
import {readOnlyAssetRecord} from "./asset-evidence-read.js";
const namespace="manual-materials-v1",hash=(value:unknown)=>createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
export const materialSourceOwnerId=(operation:string)=>`task_${hash(["manual-material-source",materialOperationIdSchema.parse(operation)]).slice(0,26)}`;
export const materialImportRecordSchema=z.object({schema_version:z.literal(1),id:materialImportHandleSchema,operation_id:materialOperationIdSchema,scope:resourceScopeSchema,root_binding:assetRootBindingSchema,record:artifactRecordSchema,media_type:assetEntrySchema.shape.media_type,display_name:z.string().min(1).max(256),created_at:z.iso.datetime({offset:true})}).strict().refine(value=>sameResourceScope(value.scope,value.root_binding.scope)&&value.record.task_id===materialSourceOwnerId(value.operation_id),"material_import_owner_mismatch");
export type MaterialImportRecordV1=z.infer<typeof materialImportRecordSchema>;
const operationInputSchema=z.object({id:materialOperationIdSchema,scope:resourceScopeSchema,root_binding:assetRootBindingSchema,action:materialActionSchema.refine(value=>["create","import","edit","delete"].includes(value.kind)),user_operation_id:z.string().min(1).max(128),created_at:z.iso.datetime({offset:true})}).strict().refine(value=>sameResourceScope(value.scope,value.root_binding.scope)&&"operation_id"in value.action&&value.action.operation_id===value.id,"material_operation_owner_mismatch");
const retiredOperationSchema=z.object({schema_version:z.literal(1),id:materialOperationIdSchema,scope:resourceScopeSchema,request_digest:z.string().regex(/^[a-f0-9]{64}$/u),retired:z.literal(true),result:materialValueSchema.refine(value=>value.kind==="deleted")}).strict();
const operationSchema=operationInputSchema.extend({schema_version:z.literal(1),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),deletion:materialDeletionPlanSchema.optional(),intent:assetPublicationIntentSchema.optional(),result:materialValueSchema.optional()}).strict();
export type ManualMaterialOperationV1=z.infer<typeof operationSchema>;
/** User admissions and picked snapshots live beside the existing asset records, never in Agent journals. */
export class FileMaterialManagementStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async imported(id:string){return readOnlyAssetRecord(this.root,namespace,materialImportHandleSchema.parse(id),value=>materialImportRecordSchema.parse(value),value=>value.id);}
 async capture(raw:MaterialImportRecordV1,check:()=>Promise<void>){
  const value=materialImportRecordSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,value.id,async()=>{
   const prior=await this.imported(value.id);if(prior){if(hash(prior)!==hash(value))throw Error("material_import_conflict");return prior;}
   await writeAgentRecord(this.root,namespace,value.id,value,{check,assertActive:()=>undefined},{createOnly:true});return value;
  });
 }
 private async originalRecord(id:string){const value=await readOnlyAssetRecord(this.root,namespace,materialOperationIdSchema.parse(id),raw=>z.union([operationSchema,retiredOperationSchema]).parse(raw),row=>row.id);if(value&&!("retired"in value)&&value.request_digest!==hash({scope:value.scope,action:value.action}))throw Error("material_operation_corrupt");return value;}
 async operation(id:string){const value=await this.originalRecord(id);if(value&&"retired"in value)throw Error("material_deleted");return value;}
 async pendingDeletions(scope:import("@onepix/domain").ResourceScope){
  const rows=await listAgentRecords(this.root,namespace,raw=>{
   const id=z.object({id:z.string()}).passthrough().parse(raw).id;
   if(id.startsWith("material_import_")){materialImportRecordSchema.parse(raw);return{id};}
   const record=z.union([operationSchema,retiredOperationSchema]).parse(raw);
   if(!("retired"in record)&&record.request_digest!==hash({scope:record.scope,action:record.action}))throw Error("material_operation_corrupt");
   return{id,pending:!("retired"in record)&&record.action.kind==="delete"&&record.deletion&&!record.result&&sameResourceScope(record.scope,scope)?record:undefined};
  },row=>row.id,undefined,undefined,8192);return rows.flatMap(row=>"pending"in row&&row.pending?[row.pending]:[]);
 }
 async status(id:string){const value=await this.originalRecord(id);return value?{scope:value.scope,result:value.result}:undefined;}
 async resultFor(action:import("@onepix/application").MaterialActionV1,scope:import("@onepix/domain").ResourceScope){if(!("operation_id"in action))return;const value=await this.originalRecord(action.operation_id);if(!value)return;if(value.request_digest!==hash({scope,action}))throw Error("material_operation_conflict");return value.result;}
 async retireSources(deletionId:string,assetId:string,sourceIds:readonly string[],check:()=>Promise<void>){
  return withAgentRecordLease(this.root,namespace,deletionId,async()=>{
   const owner=await this.operation(deletionId);if(!owner?.deletion||owner.action.kind!=="delete"||owner.action.version.asset_id!==assetId||!await new FileAssetReferenceStore(this.root).deletion(owner.action.version))throw Error("material_deletion_owner_missing");
   if(hash([...sourceIds].sort())!==hash([...owner.deletion.source_operations].sort()))throw Error("material_deletion_source_mismatch");
   for(const id of new Set(sourceIds)){const source=await this.originalRecord(id);if(!source)throw Error("material_source_operation_missing");if("retired"in source)continue;if(source.intent?.version.asset_id!==assetId||!sameResourceScope(source.scope,owner.scope))throw Error("material_source_operation_mismatch");const tombstone=retiredOperationSchema.parse({schema_version:1,id,scope:source.scope,request_digest:source.request_digest,retired:true,result:{kind:"deleted",operation_id:id,asset_id:assetId}});await writeAgentRecord(this.root,namespace,id,tombstone,{check,assertActive:()=>undefined});}
  });
 }
 async reserve(raw:z.input<typeof operationInputSchema>,check:()=>Promise<void>):Promise<ManualMaterialOperationV1>{
  const input=operationInputSchema.parse(raw),request_digest=hash({scope:input.scope,action:input.action});
  return withAgentRecordLease(this.root,namespace,input.id,async()=>{
   const prior=await this.operation(input.id);await check();
   if(prior){if(prior.request_digest!==request_digest)throw Error("material_operation_conflict");return prior;}
   const value=operationSchema.parse({...input,schema_version:1,request_digest});
   await writeAgentRecord(this.root,namespace,value.id,value,{check,assertActive:()=>undefined},{createOnly:true});return value;
  });
 }
 async retainIntent(id:string,raw:z.input<typeof assetPublicationIntentSchema>,check:()=>Promise<void>){
  const intent=assetPublicationIntentSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const prior=await this.operation(id);if(!prior)throw Error("material_operation_missing");
   if(prior.intent&&hash(prior.intent)!==hash(intent))throw Error("material_operation_conflict");
   if(!sameResourceScope(intent.version.scope,prior.scope)||hash(intent.root_binding)!==hash(prior.root_binding)||intent.source_authorization_digest!==prior.request_digest)throw Error("material_publication_owner_mismatch");
   if(prior.intent)return prior.intent;
   await writeAgentRecord(this.root,namespace,id,operationSchema.parse({...prior,intent}),{check,assertActive:()=>undefined});return intent;
  });
 }
 async retainDeletion(id:string,raw:MaterialDeletionPlanV1,check:()=>Promise<void>){
  const deletion=materialDeletionPlanSchema.parse(raw);return withAgentRecordLease(this.root,namespace,id,async()=>{const prior=await this.operation(id);if(!prior||prior.action.kind!=="delete")throw Error("material_deletion_owner_missing");if(prior.deletion){if(hash(prior.deletion)===hash(deletion))return prior.deletion;if(await new FileAssetReferenceStore(this.root).deletion(prior.action.version))throw Error("material_deletion_plan_conflict");}await writeAgentRecord(this.root,namespace,id,operationSchema.parse({...prior,deletion}),{check,assertActive:()=>undefined});return deletion;});
 }
 async complete(id:string,raw:z.input<typeof materialValueSchema>,check:()=>Promise<void>){
  const result=materialValueSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const prior=await this.operation(id);if(!prior)throw Error("material_operation_missing");await check();
   if(result.kind!=="saved"&&result.kind!=="deleted"||result.operation_id!==id)throw Error("material_result_invalid");
   if(result.kind==="deleted"&&(!prior.deletion||prior.action.kind!=="delete"||prior.action.version.asset_id!==result.asset_id))throw Error("material_deletion_receipt_required");
   if(result.kind==="saved"&&(!prior.intent||hash(result.version)!==hash(prior.intent.version)))throw Error("material_publication_receipt_required");
   if(prior.result){if(hash(prior.result)!==hash(result))throw Error("material_operation_conflict");return prior.result;}
   await writeAgentRecord(this.root,namespace,id,operationSchema.parse({...prior,result}),{check,assertActive:()=>undefined});return result;
  });
 }
}
