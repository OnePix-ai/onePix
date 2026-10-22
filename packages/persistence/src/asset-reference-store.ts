import {readOnlyAssetRecord} from "./asset-evidence-read.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { assetReferenceEdgeSchema, assetReferenceGraphSchema, assetVersionRefSchema, taskIdSchema, type AssetReferenceEdgeV1, type AssetVersionRefV1 } from "@onepix/domain";
import type { AssetReferenceStore } from "@onepix/application";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "asset-references-v1";
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const graphSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(256), graph: assetReferenceGraphSchema }).strict();
const lifecycleStateSchema=z.object({revision:z.number().int().safe().nonnegative(),archived:z.boolean()}).strict();
const lifecycleReceiptSchema=z.object({before:lifecycleStateSchema,after:lifecycleStateSchema}).strict();
const lifecycleOperationSchema=z.object({operation_id:z.string().min(1).max(128),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),receipt:lifecycleReceiptSchema}).strict();
const lifecycleSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(128), version: assetVersionRefSchema, revision: z.number().int().safe().nonnegative(), archived: z.boolean(), operations:z.array(lifecycleOperationSchema).max(1024).optional() }).strict();
export class FileAssetReferenceStore implements AssetReferenceStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 private async graph(id: string) {
  return (await readOnlyAssetRecord(this.root, namespace, id, value => graphSchema.parse(value), value => value.id))?.graph ?? assetReferenceGraphSchema.parse({ schema_version: 1, revision: 0, edges: [] });
 }
 async addEdges(raw: readonly AssetReferenceEdgeV1[]): Promise<void> {
  const edges = z.array(assetReferenceEdgeSchema).max(512).parse(raw);
  await withAgentRecordLease(this.root, namespace, "references", async () => {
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
 async forTask(taskId: string) { return (await this.graph(`task:${taskIdSchema.parse(taskId)}`)).edges; }
 async forVersion(version: AssetVersionRefV1) { return (await this.graph(`version:${hash(assetVersionRefSchema.parse(version))}`)).edges; }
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
  return withAgentRecordLease(this.root, namespace, "history-retention", async () => { signal.throwIfAborted(); return operation(); });
 }
}
