import {readOnlyAssetRecord,recoverAssetRecord} from "./asset-evidence-read.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { assetPublicationSchema, MANAGED_ASSET_ROOT_ID, taskIdSchema, type AssetPublicationV1, type AssetReferenceEdgeV1 } from "@onepix/domain";
import {assetLocationBindingSchema, type AssetLocationBindingV1, assetPublicationIntentSchema, type AssetPublicationIntentV1, type AssetPublicationStore } from "@onepix/application";
import { assetCatalogStateSchema } from "./asset-catalog-store.js";
import { AgentRecordParseCache, canonicalAgentJson, listAgentRecords, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { FileAssetReferenceStore } from "./asset-reference-store.js";
const namespace = "asset-publications-v1";
const evidenceNamespace = "asset-native-evidence-v1";
const commandEvidenceSchema=z.object({schema_version:z.literal(1),id:z.string().regex(/^command_[a-f0-9]{64}$/u),value:z.json().refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=1_000_000)}).strict();
const unpublishedRejectionSchema=z.object({schema_version:z.literal(1),kind:z.literal("unpublished-asset-command"),intent:assetPublicationIntentSchema}).strict();
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const publicationOriginId = (operationId: string, taskId: string) => `ref_${hash({ operationId, taskId }).slice(0, 40)}`;
const stateSchema = z.object({ schema_version: z.literal(1), id: assetPublicationIntentSchema.shape.operation_id, intent: assetPublicationIntentSchema, receipt: assetPublicationSchema.optional() }).strict();
const taskIndexSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(256), task_id: taskIdSchema, operation_id: assetPublicationIntentSchema.shape.operation_id }).strict();
const taskIndexId = (taskId: string) => `task-index:${taskIdSchema.parse(taskId)}`;
const nativeEvidenceSchema = z.object({ schema_version: z.literal(1), id: z.string().min(1).max(128), operation_id: assetPublicationIntentSchema.shape.operation_id, proof: z.object({ schema_version: z.literal(1), state: z.literal("committed"), task_id: assetPublicationSchema.shape.publication_task_id, output_owner_task_id: assetPublicationSchema.shape.publication_task_id, manifest_sha256: assetPublicationSchema.shape.payload_digest, expected_root_identity: assetPublicationSchema.shape.root_binding.shape.identity, expected_project_revision: z.number().int().safe().nonnegative(), project_id: z.string().min(1).max(128), artifact_count: z.number().int().positive(), total_bytes: z.number().int().safe().nonnegative(), attempt_id: z.string().min(1).max(128), protocol_version: z.literal("2.0"), slot: z.number().int().min(0).max(31), prepared_at: z.iso.datetime(), updated_at: z.iso.datetime() }).strict() }).strict();
const managedEvidenceSchema = z.object({
 schema_version: z.literal(1),
 id: z.string().regex(/^managed_[a-f0-9]{64}$/u),
 kind: z.literal("managed-asset-commit"),
 operation_id: assetPublicationIntentSchema.shape.operation_id,
 publication_task_id: taskIdSchema,
 root_binding: assetPublicationSchema.shape.root_binding,
 intent_digest: assetPublicationSchema.shape.payload_digest,
 manifest_digest: assetPublicationSchema.shape.payload_digest,
}).strict();
function isManagedBinding(binding: AssetPublicationV1["root_binding"]) {
 return binding.root_id === MANAGED_ASSET_ROOT_ID && binding.revision === 0;
}
function assertManagedBinding(binding: AssetPublicationV1["root_binding"]) {
 if (!isManagedBinding(binding)) throw Error("asset_publication_custody_mismatch");
}
function managedEvidence(intent: AssetPublicationIntentV1) {
 assertManagedBinding(intent.root_binding);
 const intent_digest = hash(intent);
 return managedEvidenceSchema.parse({
  schema_version: 1, kind: "managed-asset-commit", id: `managed_${intent_digest}`, intent_digest,
  operation_id: intent.operation_id, publication_task_id: intent.publication_task_id,
  root_binding: intent.root_binding, manifest_digest: intent.payload_digest,
 });
}
function assertIntent(value: AssetPublicationIntentV1): void {
 if (hash(value.manifest) !== value.version.digest) throw Error("asset_publication_manifest_changed");
}
function matchesPublicationOrigin(origin: AssetReferenceEdgeV1, intent: AssetPublicationIntentV1): boolean {
 const taskId = origin.from.task_id;
 return origin.relation === "publication" && origin.from.kind === "publication" && origin.from.id === intent.operation_id
  && (taskId === intent.source_task_id || taskId === intent.publication_task_id)
  && origin.id === publicationOriginId(intent.operation_id, taskId)
  && canonicalAgentJson(origin.from.scope) === canonicalAgentJson(intent.version.scope)
  && canonicalAgentJson(origin.to) === canonicalAgentJson(intent.version);
}
function assertProof(intent: AssetPublicationIntentV1, proof: z.infer<typeof nativeEvidenceSchema>["proof"]): void {
 if (intent.root_binding.root_id === MANAGED_ASSET_ROOT_ID) throw Error("asset_publication_custody_mismatch");
 const projectId = intent.root_binding.scope.kind === "project" ? intent.root_binding.scope.project_id : "project_00000000000000000000000000";
 if (proof.task_id !== intent.publication_task_id || proof.output_owner_task_id !== intent.publication_task_id || proof.manifest_sha256 !== intent.payload_digest || proof.expected_root_identity !== intent.root_binding.identity || proof.expected_project_revision !== intent.root_binding.revision || proof.project_id !== projectId) throw Error("asset_publication_native_mismatch");
}
function parsePublicationRecord(raw: unknown) {
   const id=z.object({id:z.string()}).passthrough().parse(raw).id;
   if(id.startsWith("catalog:"))return{id,catalog:assetCatalogStateSchema.parse(raw)};
   if(id.startsWith("location:")){z.object({id:z.string(),location:assetLocationBindingSchema}).strict().parse(raw);return{id};}
   if(id.startsWith("task-index:")){taskIndexSchema.parse(raw);return{id};}
   const state=stateSchema.parse(raw);assertIntent(state.intent);return{id,state};
}
/** Durable owner records and commit evidence are outside deletable task histories. */
export class FileAssetPublicationStore implements AssetPublicationStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async commandEvidence(id:string){const key=commandEvidenceSchema.shape.id.parse(`command_${id}`);return(await readOnlyAssetRecord(this.root,evidenceNamespace,key,value=>commandEvidenceSchema.parse(value),value=>value.id))?.value;}
 async retainCommandEvidence(id:string,value:unknown,admit:()=>Promise<void>,assertActive:()=>void=()=>undefined){
  const record=commandEvidenceSchema.parse({schema_version:1,id:`command_${id}`,value});
  await withAgentRecordLease(this.root,evidenceNamespace,record.id,async()=>{const prior=await this.commandEvidence(id);if(prior!==undefined){if(hash(prior)!==hash(record.value))throw Error("asset_command_identity_conflict");return;}await writeAgentRecord(this.root,evidenceNamespace,record.id,record,{check:admit,assertActive},{createOnly:true});});
 }
 async unpublishedRejection(intent:AssetPublicationIntentV1){
  const raw=await this.commandEvidence(hash(["unpublished-asset-command-v1",intent.operation_id]));if(raw===undefined)return undefined;
  const value=unpublishedRejectionSchema.parse(raw);if(hash(value.intent)!==hash(intent))throw Error("asset_publication_identity_conflict");return value;
 }
 /** The publication lease fences managed commit evidence. */
 async rejectUnpublished(raw:AssetPublicationIntentV1,admit:()=>Promise<void>){
  const intent=assetPublicationIntentSchema.parse(raw);assertIntent(intent);assertManagedBinding(intent.root_binding);if(!intent.operation_id.startsWith("asset_command_"))throw Error("asset_publication_command_required");
  return withAgentRecordLease(this.root,namespace,intent.operation_id,async()=>{
   const prior=await this.load(intent.operation_id);if(prior?.receipt)return undefined;
   if(prior&&hash(prior.intent)!==hash(intent))throw Error("asset_publication_identity_conflict");
   if(prior&&await this.hasManagedEvidence(intent))return undefined;
   const value=unpublishedRejectionSchema.parse({schema_version:1,kind:"unpublished-asset-command",intent});
   await this.retainCommandEvidence(hash(["unpublished-asset-command-v1",intent.operation_id]),value,admit);
   return value;
  });
 }
 // The cache holds frozen parsing results keyed by the verified record
 // digest only. Each scan still validates the directory, names and bytes.
 readonly #parsed = new AgentRecordParseCache<ReturnType<typeof parsePublicationRecord>>();
 private scanRecords(){
  return listAgentRecords(this.root,namespace,parsePublicationRecord,record=>record.id,undefined,this.#parsed,8192);
 }
 async listCatalogProjectIds(){
  const ids=new Set<string>();
  for(const record of await this.scanRecords()){
   const catalog=record.catalog;
   if(!catalog||(!catalog.revision&&!catalog.entries.length))continue;
   const scope=catalog.scope??catalog.entries[0]?.version.scope;
   if(scope?.kind==="project")ids.add(scope.project_id);
  }
  return [...ids].sort();
 }
 async listOriginals(scope:AssetPublicationV1["version"]["scope"]) {
  const records=await this.scanRecords();
  const result=[];
  for (const { id, state } of records) {
   if (!state || canonicalAgentJson(state.intent.version.scope) !== canonicalAgentJson(scope)) continue;
   // An unfinished retired publication has no executable owner.
   if (!state.receipt && !isManagedBinding(state.intent.root_binding)) continue;
   const retained = await this.load(id);
   if (retained) result.push(retained);
  }return result;
 }
 /** Enumerate once per discovery. Reopen only in-scope publications using
  * the regular read-only receipt verifier, never the catalog projection. */
 async listRetainedByScope(scopes:readonly AssetPublicationV1["version"]["scope"][],signal:AbortSignal) {
  signal.throwIfAborted();
  if(!scopes.length)return [];
  const groups=new Map<string,{publication:AssetPublicationV1;manifest:AssetPublicationIntentV1["manifest"]}[]>();
  const keys=scopes.map(scope=>canonicalAgentJson(scope));
  for(const key of keys)groups.set(key,[]);
  const candidates=(await this.scanRecords()).flatMap(({id,state})=>{
   if(!state?.receipt)return [];
   const group=groups.get(canonicalAgentJson(state.intent.version.scope));
   return group?[{id,group,version:state.intent.version}]:[];
  });
  // Bound concurrent file descriptors, drain every started read even if one
  // fails, and retain the original deterministic ordering within each scope.
  for(let start=0;start<candidates.length;start+=4){
   signal.throwIfAborted();
   const batch=candidates.slice(start,start+4);
   const values=await Promise.allSettled(batch.map(({id})=>this.load(id)));
   signal.throwIfAborted();
   for(const [index,value] of values.entries()){
    if(value.status==="rejected")throw value.reason;
    const state=value.value;
    if(!state?.receipt)continue;
    const {group,version}=batch[index]!;
    if(canonicalAgentJson(version)!==canonicalAgentJson(state.intent.version))throw Error("asset_publication_identity_conflict");
    group.push({publication:state.receipt,manifest:state.intent.manifest});
   }
  }
  return keys.map(key=>groups.get(key)!);
 }
 async listRetained(scope:AssetPublicationV1["version"]["scope"]){return(await this.listOriginals(scope)).flatMap(state=>state.receipt?[{publication:state.receipt,manifest:state.intent.manifest}]:[]);}
 async withPublication<T>(request:import("@onepix/application").AssetPublishRequestV1,operation:()=>Promise<T>):Promise<T>{return withAgentRecordLease(this.root,namespace,request.operation_id,operation);}
 async findPublication(version: AssetPublicationV1["version"]): Promise<AssetPublicationV1> {
  const references = new FileAssetReferenceStore(this.root);
  await references.assertAvailable(version);
  const origin = (await references.forVersion(version)).find(edge => edge.relation === "publication");
  const state = origin && await this.load(origin.from.id);
  if (!origin || !state?.receipt || canonicalAgentJson(state.intent.version) !== canonicalAgentJson(version)
    || !matchesPublicationOrigin(origin, state.intent)) throw Error("asset_publication_missing");
  return state.receipt;
 }
 async isRetiredPublicationOrigin(origin: AssetReferenceEdgeV1): Promise<boolean> {
  const state = await this.readState(origin.from.id);
  if (!state || state.receipt || !matchesPublicationOrigin(origin, state.intent)) return false;
  // A retired native commit can leave publication edges without a receipt.
  const { intent } = state, { scope } = intent.version;
  const nativeRootId = scope.kind === "global" ? "root_global" : `root_${scope.project_id}`;
  if (intent.root_binding.root_id !== nativeRootId) return false;
  const indexed = await this.loadByTask(intent.publication_task_id);
  return indexed?.intent.operation_id === intent.operation_id && !indexed.receipt;
 }
 async loadLocation(version: AssetPublicationV1["version"]): Promise<AssetLocationBindingV1> {
  const publication = await this.findPublication(version), id = `location:${hash(version)}`;
  const stored = await readOnlyAssetRecord(this.root, namespace, id, value => z.object({id:z.string(),location:assetLocationBindingSchema}).strict().parse(value), value => value.id);
  if(stored && canonicalAgentJson(stored.location.version)!==canonicalAgentJson(version))throw Error("asset_location_identity_conflict");
  return stored?.location ?? {schema_version:1,version:publication.version,revision:0,binding:publication.root_binding};
 }
 private async readState(operationId: string) {
  const id = assetPublicationIntentSchema.shape.operation_id.parse(operationId);
  const state = await readOnlyAssetRecord(this.root, namespace, id, value => stateSchema.parse(value), value => value.id);
  if (!state) return undefined;
  assertIntent(state.intent);
  if (state.id !== state.intent.operation_id) throw Error("asset_publication_identity_conflict");
  return state;
 }
 async load(operationId: string) {
  const state = await this.readState(operationId);
  if (state?.receipt) await this.assertReceipt(state.intent, state.receipt);
  return state;
 }
 async loadByTask(taskId: string) {
  const id = taskIndexId(taskId);
  const index = await readOnlyAssetRecord(this.root, namespace, id, value => taskIndexSchema.parse(value), value => value.id);
  if (!index) return undefined;
  if (index.id !== id || index.task_id !== taskId) throw Error("asset_publication_task_conflict");
  const state = await this.load(index.operation_id);
  if (!state || state.intent.publication_task_id !== taskId) throw Error("asset_publication_task_conflict");
  return state;
 }
 async createIntent(raw: AssetPublicationIntentV1) {
  const intent = assetPublicationIntentSchema.parse(raw); assertIntent(intent); assertManagedBinding(intent.root_binding);
  return withAgentRecordLease(this.root, namespace, intent.operation_id, async () => {
   if(await this.unpublishedRejection(intent))throw Error("asset_publication_not_started");
   await new FileAssetReferenceStore(this.root).assertAvailable(intent.version);
   const prior = await this.load(intent.operation_id);
   if (prior && canonicalAgentJson(prior.intent) !== canonicalAgentJson(intent)) throw Error("asset_publication_identity_conflict");
   const index = taskIndexSchema.parse({ schema_version: 1, id: taskIndexId(intent.publication_task_id), task_id: intent.publication_task_id, operation_id: intent.operation_id });
   const existing = await readOnlyAssetRecord(this.root, namespace, index.id, value => taskIndexSchema.parse(value), value => value.id);
   if (existing && canonicalAgentJson(existing) !== canonicalAgentJson(index)) throw Error("asset_publication_task_conflict");
   const state = prior ?? stateSchema.parse({ schema_version: 1, id: intent.operation_id, intent });
   if (!prior) await writeAgentRecord(this.root, namespace, state.id, state, undefined, { createOnly: true });
   if (!existing) await writeAgentRecord(this.root, namespace, index.id, index, undefined, { createOnly: true });
   return state;
  });
 }
 async hasManagedEvidence(intent: AssetPublicationIntentV1): Promise<boolean> {
  const expected = managedEvidence(intent);
  const proof = await readOnlyAssetRecord(this.root, evidenceNamespace, expected.id, value => managedEvidenceSchema.parse(value), value => value.id);
  if (proof && hash(proof) !== hash(expected)) throw Error("asset_publication_identity_conflict");
  return proof !== undefined;
 }
 async retainManagedEvidence(raw: AssetPublicationIntentV1, verifyStaged: () => Promise<void>, admit: () => Promise<void>, assertActive: () => void) {
  const intent = assetPublicationIntentSchema.parse(raw), proof = managedEvidence(intent);
  return withAgentRecordLease(this.root, namespace, intent.operation_id, async () => {
   const state = await this.loadByTask(intent.publication_task_id);
   if (!state || hash(state.intent) !== proof.intent_digest) throw Error("asset_publication_original_intent");
   if (await this.unpublishedRejection(intent)) throw Error("asset_publication_not_started");
   await verifyStaged();
   const check = async () => { await admit(); assertActive(); };
   const prior = await recoverAssetRecord(this.root, evidenceNamespace, proof.id, value => managedEvidenceSchema.parse(value), value => value.id, check);
   if (prior && hash(prior) !== hash(proof)) throw Error("asset_publication_identity_conflict");
   if (!prior) await writeAgentRecord(this.root, evidenceNamespace, proof.id, proof, {check, assertActive}, {createOnly: true});
   return { record_id: proof.id, digest: hash(proof) };
  });
 }
 private async assertReceipt(intent: AssetPublicationIntentV1, publication: AssetPublicationV1) {
  for (const key of ["operation_id", "publication_task_id", "source_task_id", "source_work", "version", "root_binding", "payload_digest"] as const) if (canonicalAgentJson(publication[key]) !== canonicalAgentJson(intent[key])) throw Error("asset_publication_identity_conflict");
  const ref = publication.receipt.retained_evidence;
  if ("managed_manifest_digest" in publication.receipt) {
   const expected = managedEvidence(intent);
   if (ref.record_id !== expected.id || ref.digest !== hash(expected) || !await this.hasManagedEvidence(intent)) throw Error("asset_publication_evidence_missing");
   if (publication.receipt.managed_manifest_digest !== expected.manifest_digest) throw Error("asset_publication_managed_mismatch");
   return;
  }
  // A migrated version retains its original receipt and proof for exact task references.
  const evidence = await readOnlyAssetRecord(this.root, evidenceNamespace, ref.record_id, value => nativeEvidenceSchema.parse(value), value => value.id);
  if (!evidence || evidence.operation_id !== intent.operation_id || hash(evidence) !== ref.digest) throw Error("asset_publication_evidence_missing");
  assertProof(intent, evidence.proof);
  if (publication.receipt.native_manifest_digest !== intent.payload_digest) throw Error("asset_publication_native_mismatch");
 }
 async commitReceipt(operationId: string, raw: AssetPublicationV1) {
  const publication = assetPublicationSchema.parse(raw); assertManagedBinding(publication.root_binding);
  return withAgentRecordLease(this.root, namespace, operationId, async () => {
   const prior = await this.load(operationId); if (!prior) throw Error("asset_publication_intent_missing");
   await this.assertReceipt(prior.intent, publication);
   await new FileAssetReferenceStore(this.root).addEdges([publication.source_task_id, publication.publication_task_id].map(taskId => ({ id: publicationOriginId(operationId, taskId), from: { kind: "publication" as const, id: operationId, scope: publication.version.scope, task_id: taskId }, to: publication.version, relation: "publication" as const })));
   if(prior.intent.manifest.derived_from)await new FileAssetReferenceStore(this.root).addEdges([{id:`ref_${hash({operationId,relation:"derived"}).slice(0,40)}`,from:{kind:"derived-version",id:operationId,scope:publication.version.scope},to:prior.intent.manifest.derived_from,relation:"derived"}]);
   if (prior.receipt) { if (canonicalAgentJson(prior.receipt) !== canonicalAgentJson(publication)) throw Error("asset_publication_identity_conflict"); return prior.receipt; }
   await writeAgentRecord(this.root, namespace, operationId, stateSchema.parse({ ...prior, receipt: publication })); return publication;
  });
 }
}
