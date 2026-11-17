import {readOnlyAssetRecord,recoverAssetRecord} from "./asset-evidence-read.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { assetPublicationSchema, MANAGED_ASSET_ROOT_ID, taskIdSchema, type AssetPublicationV1 } from "@onepix/domain";
import {assetLocationBindingSchema, type AssetLocationBindingV1, assetPublicationIntentSchema, type AssetPublicationIntentV1, type AssetPublicationStore } from "@onepix/application";
import { assetCatalogStateSchema } from "./asset-catalog-store.js";
import { canonicalAgentJson, listAgentRecords, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { FileAssetReferenceStore } from "./asset-reference-store.js";
import type { ProjectOutputIntentRecordV1 } from "./project-output-intent-store.js";
const namespace = "asset-publications-v1";
const evidenceNamespace = "asset-native-evidence-v1";
const commandEvidenceSchema=z.object({schema_version:z.literal(1),id:z.string().regex(/^command_[a-f0-9]{64}$/u),value:z.json().refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=1_000_000)}).strict();
const unpublishedRejectionSchema=z.object({schema_version:z.literal(1),kind:z.literal("unpublished-asset-command"),intent:assetPublicationIntentSchema}).strict();
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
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
function managedEvidence(intent: AssetPublicationIntentV1) {
 if (intent.root_binding.root_id !== MANAGED_ASSET_ROOT_ID || intent.root_binding.revision !== 0) throw Error("asset_publication_custody_mismatch");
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
function assertProof(intent: AssetPublicationIntentV1, proof: z.infer<typeof nativeEvidenceSchema>["proof"]): void {
 if (intent.root_binding.root_id === MANAGED_ASSET_ROOT_ID) throw Error("asset_publication_custody_mismatch");
 const projectId = intent.root_binding.scope.kind === "project" ? intent.root_binding.scope.project_id : "project_00000000000000000000000000";
 if (proof.task_id !== intent.publication_task_id || proof.output_owner_task_id !== intent.publication_task_id || proof.manifest_sha256 !== intent.payload_digest || proof.expected_root_identity !== intent.root_binding.identity || proof.expected_project_revision !== intent.root_binding.revision || proof.project_id !== projectId) throw Error("asset_publication_native_mismatch");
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
 /** The publication lease fences commit evidence. A legacy reserved intent
  * additionally requires a native output-absence guard. */
 async rejectUnpublished(raw:AssetPublicationIntentV1,admit:()=>Promise<void>,withReservedOutputAbsent?:(seal:(boundary?:{verify():Promise<void>;assertActive():void})=>Promise<z.infer<typeof unpublishedRejectionSchema>>)=>Promise<z.infer<typeof unpublishedRejectionSchema>|undefined>){
  const intent=assetPublicationIntentSchema.parse(raw);assertIntent(intent);if(!intent.operation_id.startsWith("asset_command_"))throw Error("asset_publication_command_required");
  return withAgentRecordLease(this.root,namespace,intent.operation_id,async()=>{
   const prior=await this.load(intent.operation_id);if(prior?.receipt)return undefined;
   if(prior&&hash(prior.intent)!==hash(intent))throw Error("asset_publication_identity_conflict");
   const value=unpublishedRejectionSchema.parse({schema_version:1,kind:"unpublished-asset-command",intent});
   const seal=async(boundary?:{verify():Promise<void>;assertActive():void})=>{await this.retainCommandEvidence(hash(["unpublished-asset-command-v1",intent.operation_id]),value,async()=>{await admit();await boundary?.verify();},()=>boundary?.assertActive());return value;};
   if(!prior)return seal();
   if(intent.root_binding.root_id===MANAGED_ASSET_ROOT_ID)return await this.hasManagedEvidence(intent)?undefined:seal();
   return withReservedOutputAbsent?.(seal);
  });
 }
 private scanRecords(){
  return listAgentRecords(this.root,namespace,(raw)=>{
   const id=z.object({id:z.string()}).passthrough().parse(raw).id;
   if(id.startsWith("catalog:"))return{id,catalog:assetCatalogStateSchema.parse(raw)};
   if(id.startsWith("location:")){z.object({id:z.string(),location:assetLocationBindingSchema}).strict().parse(raw);return{id};}
   if(id.startsWith("task-index:")){taskIndexSchema.parse(raw);return{id};}
   const state=stateSchema.parse(raw);assertIntent(state.intent);return{id,state};
  },record=>record.id,undefined,undefined,8192);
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
  for(const record of records){if(!("state"in record)||!record.state||canonicalAgentJson(record.state.intent.version.scope)!==canonicalAgentJson(scope))continue;
   const state=await this.load(record.id);if(state)result.push(state);
  }return result;
 }
 async listRetained(scope:AssetPublicationV1["version"]["scope"]){return(await this.listOriginals(scope)).flatMap(state=>state.receipt?[{publication:state.receipt,manifest:state.intent.manifest}]:[]);}
 /** Unselected versions and versions whose catalog projection has not settled are also migration candidates. */
 async listLegacyPublications():Promise<AssetPublicationV1[]> {
  return (await this.scanRecords()).flatMap(record => {
   const receipt = record.state?.receipt;
   return receipt && receipt.root_binding.root_id !== MANAGED_ASSET_ROOT_ID ? [receipt] : [];
  });
 }
 async withPublication<T>(request:import("@onepix/application").AssetPublishRequestV1,operation:()=>Promise<T>):Promise<T>{return withAgentRecordLease(this.root,namespace,request.operation_id,operation);}
 async findPublication(version: AssetPublicationV1["version"]): Promise<AssetPublicationV1> {
  await new FileAssetReferenceStore(this.root).assertAvailable(version);
  const edges = await new FileAssetReferenceStore(this.root).forVersion(version);
  const origin = edges.find(edge => edge.relation === "publication");
  const publication = origin ? (await this.load(origin.from.id))?.receipt : undefined;
  if (!publication || canonicalAgentJson(publication.version) !== canonicalAgentJson(version)) throw Error("asset_publication_missing");
  return publication;
 }
 async loadLocation(version: AssetPublicationV1["version"]): Promise<AssetLocationBindingV1> {
  const publication = await this.findPublication(version), id = `location:${hash(version)}`;
  const stored = await readOnlyAssetRecord(this.root, namespace, id, value => z.object({id:z.string(),location:assetLocationBindingSchema}).strict().parse(value), value => value.id);
  if(stored && canonicalAgentJson(stored.location.version)!==canonicalAgentJson(version))throw Error("asset_location_identity_conflict");
  return stored?.location ?? {schema_version:1,version:publication.version,revision:0,binding:publication.root_binding};
 }
 /** Use the same publication lease as deletion before inspecting or restoring an older closure. */
 async withLocationMigration<T>(version: AssetPublicationV1["version"], operation: () => Promise<T>): Promise<T> {
  return withAgentRecordLease(this.root, namespace, `location:${hash(version)}`, operation);
 }
 async commitLocation(version: AssetPublicationV1["version"], expectedRevision:number, binding:AssetPublicationV1["root_binding"], admit:()=>Promise<void>):Promise<void> {
  const id=`location:${hash(version)}`;
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const before=await this.loadLocation(version);if(before.revision!==expectedRevision)throw Error("asset_location_revision_conflict");
   const location=assetLocationBindingSchema.parse({schema_version:1,version,revision:before.revision+1,binding});
   await writeAgentRecord(this.root,namespace,id,{id,location},{check:admit,assertActive:()=>undefined});
  });
 }
 async load(operationId: string) {
  const id = assetPublicationIntentSchema.shape.operation_id.parse(operationId);
  const state = await readOnlyAssetRecord(this.root, namespace, id, value => stateSchema.parse(value), value => value.id);
  if (!state) return undefined;
  assertIntent(state.intent);
  if (state.id !== state.intent.operation_id) throw Error("asset_publication_identity_conflict");
  if (state.receipt) await this.assertReceipt(state.intent, state.receipt);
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
  const intent = assetPublicationIntentSchema.parse(raw); assertIntent(intent);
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
 async retainNativeEvidence(operationId: string, raw: ProjectOutputIntentRecordV1) {
  return withAgentRecordLease(this.root, namespace, operationId, async () => {
   const state = await this.load(operationId); if (!state) throw Error("asset_publication_intent_missing");
   const record = nativeEvidenceSchema.parse({ schema_version: 1, id: `native_${hash({ operationId, proof: raw })}`, operation_id: operationId, proof: raw });
   assertProof(state.intent, record.proof);
   const prior = await readOnlyAssetRecord(this.root, evidenceNamespace, record.id, value => nativeEvidenceSchema.parse(value), value => value.id);
   if (prior && hash(prior) !== hash(record)) throw Error("asset_publication_identity_conflict");
   if (!prior) await writeAgentRecord(this.root, evidenceNamespace, record.id, record, undefined, { createOnly: true });
   return { record_id: record.id, digest: hash(record) };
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
  const evidence = await readOnlyAssetRecord(this.root, evidenceNamespace, ref.record_id, value => nativeEvidenceSchema.parse(value), value => value.id);
  if (!evidence || evidence.operation_id !== intent.operation_id || hash(evidence) !== ref.digest) throw Error("asset_publication_evidence_missing");
  assertProof(intent, evidence.proof);
  if (publication.receipt.native_manifest_digest !== intent.payload_digest) throw Error("asset_publication_native_mismatch");
 }
 async commitReceipt(operationId: string, raw: AssetPublicationV1) {
  const publication = assetPublicationSchema.parse(raw);
  return withAgentRecordLease(this.root, namespace, operationId, async () => {
   const prior = await this.load(operationId); if (!prior) throw Error("asset_publication_intent_missing");
   await this.assertReceipt(prior.intent, publication);
   await new FileAssetReferenceStore(this.root).addEdges([publication.source_task_id, publication.publication_task_id].map(taskId => ({ id: `ref_${hash({ operationId, taskId }).slice(0,40)}`, from: { kind: "publication" as const, id: operationId, scope: publication.version.scope, task_id: taskId }, to: publication.version, relation: "publication" as const })));
   if(prior.intent.manifest.derived_from)await new FileAssetReferenceStore(this.root).addEdges([{id:`ref_${hash({operationId,relation:"derived"}).slice(0,40)}`,from:{kind:"derived-version",id:operationId,scope:publication.version.scope},to:prior.intent.manifest.derived_from,relation:"derived"}]);
   if (prior.receipt) { if (canonicalAgentJson(prior.receipt) !== canonicalAgentJson(publication)) throw Error("asset_publication_identity_conflict"); return prior.receipt; }
   await writeAgentRecord(this.root, namespace, operationId, stateSchema.parse({ ...prior, receipt: publication })); return publication;
  });
 }
}
