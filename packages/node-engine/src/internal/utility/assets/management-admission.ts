import {z} from "zod";
import {assetWorkspaceCommandSchema,creationJournalEventSchema,type AssetWorkspaceCommandV1,type CreationJournalEventV2} from "@onepix/agent-contracts";
import {resourceScopeSchema,type ResourceScope,type AssetVersionRefV1} from "@onepix/domain";
import {canonicalCreationValue} from "@onepix/application";
import {createHash} from "node:crypto";
import type {FileAssetPublicationStore} from "@onepix/persistence";
import type {CreationManagementEvidence} from "../resources/resource-management-intent.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex"),digest=z.string().regex(/^[a-f0-9]{64}$/u);
const sourceTargetSchema=z.object({name:z.string().min(1).max(256),name_ambiguous:z.literal(true).optional()}).strict();
const admissionSchema=z.object({schema_version:z.literal(1),kind:z.literal("asset-management-admission"),key:digest,request_digest:digest,task_session_id:z.string(),source_event_id:z.string(),source_digest:digest,target_scope:resourceScopeSchema,source_target:sourceTargetSchema.optional(),command:assetWorkspaceCommandSchema,action:creationJournalEventSchema}).strict().refine(value=>value.action.payload.type==="action.intent"&&value.action.task_session_id===value.task_session_id&&hash(value.command)===value.request_digest,"asset_management_admission_invalid");
const resultSchema=z.object({schema_version:z.literal(1),kind:z.literal("asset-management-result"),admission_key:digest,request_digest:digest,action_digest:digest,output:z.json()}).strict();
export type AssetManagementAdmission=z.infer<typeof admissionSchema>;
export interface AssetManagementRequest {execution:{task_session_id:string;action:CreationJournalEventV2};evidence:CreationManagementEvidence;command:AssetWorkspaceCommandV1;target_scope:ResourceScope;source_target?:z.infer<typeof sourceTargetSchema>|undefined;}
/** A human request admits one exact operation for each action/source identity/host scope. Model choices cannot mint another admission. */
export class AssetManagementAdmissions {
 constructor(private readonly store:Pick<FileAssetPublicationStore,"commandEvidence"|"retainCommandEvidence">){}
 private key(request:AssetManagementRequest){const source="version"in request.command?{scope:request.command.version.scope,asset_id:request.command.version.asset_id}:request.command.operation==="import"?{transfer:request.command.transfer}:{operation:request.command.operation};return hash({kind:"asset-human-management-v1",task_session_id:request.execution.task_session_id,event_id:request.evidence.event_id,event_digest:request.evidence.digest,action:request.command.operation,source,target_scope:request.target_scope});}
 async read(request:AssetManagementRequest){
  if(request.execution.task_session_id!==request.evidence.task_session_id)throw Error("asset_management_admission_invalid");
  const key=this.key(request),raw=await this.store.commandEvidence(key);if(raw===undefined)return undefined;const value=admissionSchema.parse(raw);
  if(value.key!==key||value.task_session_id!==request.execution.task_session_id||value.source_event_id!==request.evidence.event_id||value.source_digest!==request.evidence.digest||value.request_digest!==hash(request.command))throw Error("asset_management_original_request_conflict");return value;
 }
 async admit(request:AssetManagementRequest,check:()=>Promise<void>){
  const prior=await this.read(request);if(prior)return prior;
  const value=admissionSchema.parse({schema_version:1,kind:"asset-management-admission",key:this.key(request),request_digest:hash(request.command),task_session_id:request.execution.task_session_id,source_event_id:request.evidence.event_id,source_digest:request.evidence.digest,target_scope:request.target_scope,...(request.source_target?{source_target:request.source_target}:{}),command:request.command,action:request.execution.action});
  try{await this.store.retainCommandEvidence(value.key,value,check);}catch(error){if(!(error instanceof Error)||error.message!=="asset_command_identity_conflict")throw error;}
  const stored=await this.read(request);if(!stored)throw Error("asset_management_admission_missing");return stored;
 }
 async result(admission:AssetManagementAdmission){
  const raw=await this.store.commandEvidence(hash(["asset-human-result-v1",admission.key]));if(raw===undefined)return undefined;const result=resultSchema.parse(raw);
  if(result.admission_key!==admission.key||result.request_digest!==admission.request_digest||result.action_digest!==hash(admission.action))throw Error("asset_management_original_request_conflict");return result.output;
 }
 async complete(admission:AssetManagementAdmission,output:unknown,check:()=>Promise<void>){await this.store.retainCommandEvidence(hash(["asset-human-result-v1",admission.key]),resultSchema.parse({schema_version:1,kind:"asset-management-result",admission_key:admission.key,request_digest:admission.request_digest,action_digest:hash(admission.action),output}),check);}
 assertOriginalAction(admission:AssetManagementAdmission,execution:AssetManagementRequest["execution"]){if(hash(admission.action)!==hash(execution.action))throw Error("asset_management_original_operation_pending");}
}

/** The receipt describes the original admitted result, even when a later action replays it. */
export function assetManagementReceipt(admission:AssetManagementAdmission,output:unknown){
 const value=z.record(z.string(),z.json()).parse(output);
 return {...value,management_receipt:{schema_version:1 as const,original_user_event_id:admission.source_event_id,original_action_id:admission.action.event_id,request_digest:admission.request_digest}};
}

export function assetManagementTargetScope(command:AssetWorkspaceCommandV1,taskScope:ResourceScope):ResourceScope{return command.operation==="promote"?{kind:"global"}:"version"in command&&["edit","archive","restore","rebind"].includes(command.operation)?command.version.scope:taskScope;}
/** A name refers only to a unique current, unarchived identity in the admitted read scopes. */
export async function assetManagementSourceTarget(command:AssetWorkspaceCommandV1,scopes:readonly ResourceScope[],prior:AssetManagementAdmission|undefined,catalog:{list(scope:ResourceScope):Promise<{entries:readonly {version:AssetVersionRefV1;name:string;selected:boolean}[]}>;archived(version:AssetVersionRefV1):Promise<boolean>}){
 if(prior)return prior.source_target;
 if(!("version"in command))return undefined;
 const rows=[...new Map((await Promise.all(scopes.map(scope=>catalog.list(scope)))).flatMap(value=>value.entries).filter(row=>row.selected).map(row=>[hash(row.version),row])).values()],source=rows.find(row=>hash(row.version)===hash(command.version));
 if(!source)return undefined;
 const same=rows.filter(row=>row.name.normalize("NFKC").toLowerCase()===source.name.normalize("NFKC").toLowerCase()),available=[];
 for(const row of same)if(command.operation==="restore"||!await catalog.archived(row.version))available.push(row);
 return {name:source.name,...(available.length!==1||hash(available[0]!.version)!==hash(command.version)?{name_ambiguous:true as const}:{})};
}
