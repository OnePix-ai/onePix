import {FileAssetPublicationStore} from "./asset-publication-store.js";
import {taskSessionDeletionReceiptSchema} from "./task-session-deletion-receipt.js";
import {taskSessionIdSchema,taskSessionSchema} from "@onepix/domain";
import {readOnlyAssetRecord} from "./asset-evidence-read.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { assetReferenceEdgeSchema, assetReferenceGraphSchema, assetVersionRefSchema, taskIdSchema, type AssetReferenceEdgeV1, type AssetVersionRefV1 } from "@onepix/domain";
import {FileAssetCatalogStore} from "./asset-catalog-store.js";
import type { AssetReferenceStore } from "@onepix/application";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "asset-references-v1";
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const graphSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(256), graph: assetReferenceGraphSchema }).strict();
const lifecycleStateSchema=z.object({revision:z.number().int().safe().nonnegative(),archived:z.boolean()}).strict();
const lifecycleReceiptSchema=z.object({before:lifecycleStateSchema,after:lifecycleStateSchema}).strict();
const lifecycleOperationSchema=z.object({operation_id:z.string().min(1).max(128),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),receipt:lifecycleReceiptSchema}).strict();
const lifecycleSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(128), version: assetVersionRefSchema, revision: z.number().int().safe().nonnegative(), archived: z.boolean(), operations:z.array(lifecycleOperationSchema).max(1024).optional() }).strict();
const deletionSchema=z.object({schema_version:z.literal(1),id:z.string(),version:assetVersionRefSchema,operation_id:z.string().min(1).max(128)}).strict();
const sessionRetirementSchema=z.object({id:z.string(),task_id:taskIdSchema,sessions:z.array(z.object({task_session_id:taskSessionIdSchema,revision:z.number().int().safe().nonnegative()}).strict()).max(16)}).strict();
const retiredSchema=z.object({id:z.string(),task_id:taskIdSchema,retired:z.literal(true)}).strict();
export class FileAssetReferenceStore implements AssetReferenceStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async deletion(version:AssetVersionRefV1){const id=`deleted:${hash({scope:version.scope,asset_id:version.asset_id})}`;return readOnlyAssetRecord(this.root,namespace,id,v=>deletionSchema.parse(v),v=>v.id);}
 async isDeleted(version:AssetVersionRefV1){return !!await this.deletion(version);}
 async assertAvailable(version:AssetVersionRefV1){if(await this.deletion(version))throw Error("asset_deleted");}
 private async retired(taskId:string){
  const task=taskIdSchema.parse(taskId),id=`retired:${task}`;if(await readOnlyAssetRecord(this.root,namespace,id,v=>retiredSchema.parse(v),v=>v.id))return true;
  const pendingId=`session-retirement:${task}`,pending=await readOnlyAssetRecord(this.root,namespace,pendingId,v=>sessionRetirementSchema.parse(v),v=>v.id);
  for(const original of pending?.sessions??[]){const record=await readOnlyAssetRecord(this.root,"task-sessions",original.task_session_id,value=>{const result=taskSessionDeletionReceiptSchema.safeParse(value);if(result.success)return result.data;taskSessionSchema.parse(value);return undefined;},value=>value?.task_session_id??original.task_session_id);if(record?.revision===original.revision&&record.task_ids.includes(task))return true;}return false;
 }
 async withSessionRetirement<T>(sessionId:string,revision:number,taskIds:readonly string[],operation:()=>Promise<T>):Promise<T>{
  taskSessionIdSchema.parse(sessionId);return withAgentRecordLease(this.root,namespace,"session-retirement",async()=>{
   for(const raw of new Set(taskIds)){const task=taskIdSchema.parse(raw),id=`session-retirement:${task}`,before=await readOnlyAssetRecord(this.root,namespace,id,v=>sessionRetirementSchema.parse(v),v=>v.id),sessions=(before?.sessions??[]).filter(r=>r.task_session_id!==sessionId);sessions.push({task_session_id:sessionId,revision});await writeAgentRecord(this.root,namespace,id,sessionRetirementSchema.parse({id,task_id:task,sessions}));}
   return operation();
  });
 }
 async unregisterTask(taskId:string){
  const task=taskIdSchema.parse(taskId);await withAgentRecordLease(this.root,namespace,"references",async()=>{
   const id=`retired:${task}`;if(!await this.retired(task))await writeAgentRecord(this.root,namespace,id,{id,task_id:task,retired:true});
   // Graph rows retain provenance. The committed retirement is the authoritative activity fence.
  });
 }
 async withDeletionProtection<T>(operation:()=>Promise<T>):Promise<T>{return withAgentRecordLease(this.root,"asset-publications-v1","asset-delete",()=>withAgentRecordLease(this.root,namespace,"references",operation));}
 async beginDeletion(version:AssetVersionRefV1,operationId:string,check:()=>Promise<void>,independent?:(edge:AssetReferenceEdgeV1)=>Promise<boolean>){
  return this.withDeletionProtection(async()=>{
   await check();const prior=await this.deletion(version);if(prior){if(prior.operation_id!==operationId||hash(prior.version)!==hash(version))throw Error("asset_deletion_conflict");return prior;}
   const catalog=await new FileAssetCatalogStore(this.root).list(version.scope),originals=(await new FileAssetPublicationStore(this.root).listOriginals(version.scope)).filter(row=>row.intent.version.asset_id===version.asset_id);
   if(originals.some(row=>!row.receipt))throw Error("asset_publication_pending");
   const versions=[...new Map([...catalog.entries.filter(r=>r.version.asset_id===version.asset_id).map(r=>r.version),...originals.map(row=>row.intent.version)].map(ref=>[hash(ref),ref])).values()];
   if(!versions.some(row=>hash(row)===hash(version)))throw Error("asset_catalog_head_conflict");
   for(const ref of versions)for(const edge of await this.forVersion(ref))if(edge.relation!=="publication"&&!(edge.relation==="derived"&&independent&&await independent(edge)))throw Error("asset_referenced");
   const id=`deleted:${hash({scope:version.scope,asset_id:version.asset_id})}`,value=deletionSchema.parse({schema_version:1,id,version,operation_id:operationId});await writeAgentRecord(this.root,namespace,id,value,{check,assertActive:()=>undefined},{createOnly:true});return value;
  });
 }
 private async active(edges: readonly AssetReferenceEdgeV1[], matchesGraph: (edge: AssetReferenceEdgeV1) => boolean) {
  const publications = new FileAssetPublicationStore(this.root);
  const rows = [];
  for (const edge of edges) {
   if (edge.relation === "publication") {
    if (matchesGraph(edge) && await publications.isRetiredPublicationOrigin(edge)) continue;
   } else if (edge.from.task_id && await this.retired(edge.from.task_id)) continue;
   rows.push(edge);
  }
  return rows;
 }
 private async graph(id: string) {
  return (await readOnlyAssetRecord(this.root, namespace, id, value => graphSchema.parse(value), value => value.id))?.graph ?? assetReferenceGraphSchema.parse({ schema_version: 1, revision: 0, edges: [] });
 }
 async addEdges(raw: readonly AssetReferenceEdgeV1[]): Promise<void> {
  const edges = z.array(assetReferenceEdgeSchema).max(512).parse(raw);
  await withAgentRecordLease(this.root, namespace, "references", async () => {
   for(const edge of edges){await this.assertAvailable(edge.to);if(edge.relation!=="publication"&&edge.from.task_id&&await this.retired(edge.from.task_id))throw Error("asset_reference_task_deleted");}
   const groups = new Map<string, AssetReferenceEdgeV1[]>();
   for (const edge of edges) for (const key of [`version:${hash(edge.to)}`, ...(edge.from.task_id ? [`task:${edge.from.task_id}`] : [])]) groups.set(key, [...groups.get(key) ?? [], edge]);
   for (const [id, additions] of groups) {
    const before = await this.graph(id), next = [...before.edges];
    for (const edge of additions) {
     const prior = next.find(item => item.id === edge.id);
     if (prior && canonicalAgentJson(prior) !== canonicalAgentJson(edge)) throw Error("asset_reference_identity_conflict");
     if (!prior) next.push(edge);
    }
    if (next.length !== before.edges.length) await writeAgentRecord(this.root, namespace, id, graphSchema.parse({ schema_version: 1, id, graph: { schema_version: 1, revision: before.revision + 1, edges: next } }));
   }
  });
 }
 async forTask(taskId: string) {
  const id = taskIdSchema.parse(taskId);
  return this.active((await this.graph(`task:${id}`)).edges, edge => edge.from.task_id === id);
 }
 async forVersion(version: AssetVersionRefV1) {
  const versionHash = hash(assetVersionRefSchema.parse(version));
  return this.active((await this.graph(`version:${versionHash}`)).edges, edge => hash(edge.to) === versionHash);
 }
 async lifecycle(version: AssetVersionRefV1) {
  const ref = assetVersionRefSchema.parse(version), id = `lifecycle:${hash(ref)}`;
  return await readOnlyAssetRecord(this.root, namespace, id, value => lifecycleSchema.parse(value), value => value.id) ?? { revision: 0, archived: false };
 }
 async lifecycleReceipt(version:AssetVersionRefV1,operationId:string,requestDigest:string){
  const state=await this.lifecycle(version),prior=("operations" in state?state.operations:undefined)?.find(row=>row.operation_id===operationId);
  if(prior&&prior.request_digest!==requestDigest)throw Error("asset_lifecycle_operation_conflict");
  return prior?.receipt;
 }
 /** Lifecycle state and its original receipt share one atomic record, including across process restart. */
 async transitionLifecycle(version:AssetVersionRefV1,request:{operation_id:string;request_digest:string;expected_revision:number;archived:boolean},admit:()=>Promise<void>){
  const ref=assetVersionRefSchema.parse(version),id=`lifecycle:${hash(ref)}`;
  lifecycleOperationSchema.omit({receipt:true}).parse({operation_id:request.operation_id,request_digest:request.request_digest});
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const before=await this.lifecycle(ref),operations=("operations" in before?before.operations:undefined)??[],prior=operations.find(row=>row.operation_id===request.operation_id);
   await admit();
   if(prior){if(prior.request_digest!==request.request_digest)throw Error("asset_lifecycle_operation_conflict");return prior.receipt;}
   if(before.revision!==request.expected_revision)throw Error("asset_lifecycle_revision_conflict");
   if(before.archived===request.archived)throw Error("asset_lifecycle_state_conflict");
   if(operations.length>=1024)throw Error("asset_lifecycle_receipt_limit");
   const receipt={before:{revision:before.revision,archived:before.archived},after:{revision:before.revision+1,archived:request.archived}};
   const state=lifecycleSchema.parse({schema_version:1,id,version:ref,...receipt.after,operations:[...operations,{operation_id:request.operation_id,request_digest:request.request_digest,receipt}]});
   await writeAgentRecord(this.root,namespace,id,state,{check:admit,assertActive:()=>undefined});return receipt;
  });
 }
 async setArchived(version: AssetVersionRefV1, expectedRevision: number, archived: boolean, admit: () => Promise<void>) {
  const ref = assetVersionRefSchema.parse(version), id = `lifecycle:${hash(ref)}`;
  return withAgentRecordLease(this.root, namespace, id, async () => {
   const before = await this.lifecycle(ref); if (before.revision !== expectedRevision) throw Error("asset_lifecycle_revision_conflict");
   const state = lifecycleSchema.parse({ schema_version: 1, id, version: ref, revision: before.revision + 1, archived, ...("operations" in before ? {operations:before.operations} : {}) });
   await writeAgentRecord(this.root, namespace, id, state, { check: admit, assertActive: () => undefined }); return state;
  });
 }
 async withHistoryProtection<T>(taskId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  taskIdSchema.parse(taskId); signal.throwIfAborted();
  // Validate the publication owner and live references under the same ordered leases as deletion.
  return withAgentRecordLease(this.root, "asset-publications-v1", "history-retention", () =>
   withAgentRecordLease(this.root, namespace, "history-retention", async () => { signal.throwIfAborted(); return operation(); }));
 }
}
