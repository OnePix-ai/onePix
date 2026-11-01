import { z } from "zod";
import { createHash } from "node:crypto";
import { FileAssetReferenceStore } from "./asset-reference-store.js";
import { resourceRefSchema,artifactRefSchema,sha256Schema,assetAdoptionReceiptSchema, type AssetAdoptionReceiptV1 } from "@onepix/domain";
import { assetAdoptionAdmissionSchema, assetAdoptionRejectionSchema, type AssetAdoptionRejectionV1, type AssetAdoptionAdmissionV1, type AssetAdoptionEntryV1, type AssetAdoptionStore } from "@onepix/application";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readOnlyAssetRecord } from "./asset-evidence-read.js";
const namespace = "asset-adoptions-v1";
const hydrationSchema=z.object({package:resourceRefSchema,receipt_digest:sha256Schema,manifest_digest:sha256Schema}).strict();
const imageRejectionSchema=z.object({code:z.literal("asset_adopted_image_invalid"),retryable:z.literal(false),receipt_digest:sha256Schema,manifest_digest:sha256Schema}).strict();
const imageMaterializationSchema=z.object({receipt:resourceRefSchema,images:z.array(z.object({entry_id:z.string().min(1).max(128),artifact:artifactRefSchema}).strict()).min(1).max(128),receipt_digest:sha256Schema,manifest_digest:sha256Schema}).strict();
const schema = z.object({ schema_version: z.literal(1), id: assetAdoptionReceiptSchema.shape.id, admission: assetAdoptionAdmissionSchema, entries: z.array(assetAdoptionReceiptSchema.shape.entries.element).max(128), receipt: assetAdoptionReceiptSchema.optional(),hydration:hydrationSchema.optional(),image_materialization:imageMaterializationSchema.optional(),image_rejection:imageRejectionSchema.optional(),rejection:assetAdoptionRejectionSchema.optional() }).strict();
const same = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);
export class FileAssetAdoptionStore implements AssetAdoptionStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 async load(id: string) {
  assetAdoptionReceiptSchema.shape.id.parse(id);
  const state = await readOnlyAssetRecord(this.root, namespace, id, value => schema.parse(value), value => value.id);
  if (!state) return undefined;
  const request = state.admission.request;
  if(state.rejection&&(state.entries.length>0||state.receipt||state.hydration||state.image_materialization||state.image_rejection))throw Error("asset_adoption_rejection_conflict");
  if (state.id !== request.id || new Set(state.entries.map(entry => entry.entry_id)).size !== state.entries.length || state.entries.some(entry => entry.target.task_id !== request.target_task_id)) throw Error("asset_adoption_identity_conflict");
  if (state.receipt && (!same(state.entries, state.receipt.entries) || !same(state.receipt.version, request.version) || !same(state.receipt.target_work, request.target_work) || !same(state.receipt.target_scope, request.target_scope) || state.receipt.target_task_id !== request.target_task_id || state.receipt.id !== request.id || state.receipt.source_authorization_digest !== state.admission.source_authorization_digest || state.receipt.target_admission_digest !== state.admission.target_admission_digest)) throw Error("asset_adoption_identity_conflict");
  if(state.hydration&&(!state.receipt||state.hydration.package.task_id!==request.target_task_id||state.hydration.manifest_digest!==state.receipt.version.digest||state.hydration.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex")))throw Error("asset_hydration_original_mismatch");
  if(state.image_materialization&&(!state.receipt||state.image_materialization.receipt.task_id!==request.target_task_id||state.image_materialization.manifest_digest!==state.receipt.version.digest||state.image_materialization.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex")||state.image_materialization.images.some(row=>row.artifact.task_id!==request.target_task_id||row.artifact.kind!=="image")))throw Error("adopted_image_original_mismatch");
  if(state.image_rejection&&(!state.receipt||state.image_materialization||state.image_rejection.manifest_digest!==state.receipt.version.digest||state.image_rejection.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex")))throw Error("adopted_image_rejection_mismatch");
  return state;
 }
 async reserve(raw: AssetAdoptionAdmissionV1) {
  const admission = assetAdoptionAdmissionSchema.parse(raw), id = admission.request.id;
  return withAgentRecordLease(this.root, namespace, id, async () => {
   const prior = await this.load(id); if (prior) { if (!same(prior.admission, admission)) throw Error("asset_adoption_identity_conflict"); if(prior.rejection)throw Error("asset_adoption_preflight_rejected"); return prior; }
   const state = schema.parse({ schema_version: 1, id, admission, entries: [] }); await writeAgentRecord(this.root, namespace, id, state, undefined, { createOnly: true }); return state;
  });
 }
 async reject(raw:AssetAdoptionAdmissionV1,rawRejection:AssetAdoptionRejectionV1){
  const admission=assetAdoptionAdmissionSchema.parse(raw),rejection=assetAdoptionRejectionSchema.parse(rawRejection),id=admission.request.id;
  return withAgentRecordLease(this.root,namespace,id,async()=>{
   const prior=await this.load(id);
   if(prior){if(!same(prior.admission,admission)||!prior.rejection||!same(prior.rejection,rejection))throw Error("asset_adoption_rejection_conflict");return prior;}
   const state=schema.parse({schema_version:1,id,admission,entries:[],rejection});
   await writeAgentRecord(this.root,namespace,id,state,undefined,{createOnly:true});return state;
  });
 }
 async recordEntry(id: string, expectedCount: number, raw: AssetAdoptionEntryV1) {
  const entry = assetAdoptionReceiptSchema.shape.entries.element.parse(raw);
  return withAgentRecordLease(this.root, namespace, id, async () => {
   const state = await this.load(id); if (!state||state.rejection) throw Error("asset_adoption_not_reserved");
   const prior = state.entries.find(item => item.entry_id === entry.entry_id);
   if (prior) { if (!same(prior, entry)) throw Error("asset_adoption_entry_conflict"); return state; }
   if (state.receipt || state.entries.length !== expectedCount || entry.target.task_id !== state.admission.request.target_task_id) throw Error("asset_adoption_revision_conflict");
   const next = schema.parse({ ...state, entries: [...state.entries, entry] }); await writeAgentRecord(this.root, namespace, id, next); return next;
  });
 }
 async commit(id: string, raw: AssetAdoptionReceiptV1) {
  const receipt = assetAdoptionReceiptSchema.parse(raw);
  return withAgentRecordLease(this.root, namespace, id, async () => {
   const state = await this.load(id); if (!state || state.rejection || !same(state.entries, receipt.entries)) throw Error("asset_adoption_entry_conflict");
   if (state.receipt) { if (!same(state.receipt, receipt)) throw Error("asset_adoption_identity_conflict"); return state.receipt; }
   const request = state.admission.request;
   if (receipt.id !== id || receipt.target_task_id !== request.target_task_id || !same(receipt.version, request.version) || !same(receipt.target_work, request.target_work) || !same(receipt.target_scope, request.target_scope) || receipt.source_authorization_digest !== state.admission.source_authorization_digest || receipt.target_admission_digest !== state.admission.target_admission_digest) throw Error("asset_adoption_identity_conflict");
   await new FileAssetReferenceStore(this.root).addEdges([{ id: `ref_${createHash("sha256").update(canonicalAgentJson({ id, receipt })).digest("hex").slice(0,40)}`, from: { kind: "task-snapshot", id, scope: receipt.target_scope, task_id: receipt.target_task_id }, to: receipt.version, relation: "snapshot" }]);
   await writeAgentRecord(this.root, namespace, id, schema.parse({ ...state, receipt })); return receipt;
  });
 }
 async recordHydration(id:string,raw:z.input<typeof hydrationSchema>){
  const value=hydrationSchema.parse(raw);return withAgentRecordLease(this.root,namespace,id,async()=>{const state=await this.load(id);if(!state?.receipt||value.package.task_id!==state.receipt.target_task_id||value.manifest_digest!==state.receipt.version.digest||value.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex"))throw Error("asset_hydration_original_mismatch");if(state.hydration){if(!same(state.hydration,value))throw Error("asset_hydration_original_conflict");return state.hydration;}await writeAgentRecord(this.root,namespace,id,schema.parse({...state,hydration:value}));return value;});
 }

 async recordImages(id:string,raw:z.input<typeof imageMaterializationSchema>,admit:()=>Promise<void>){
  const value=imageMaterializationSchema.parse(raw);return withAgentRecordLease(this.root,namespace,id,async()=>{const state=await this.load(id);if(!state?.receipt||state.image_rejection||value.receipt.task_id!==state.receipt.target_task_id||value.manifest_digest!==state.receipt.version.digest||value.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex")||value.images.some(row=>row.artifact.task_id!==state.receipt!.target_task_id||row.artifact.kind!=="image"))throw Error("adopted_image_original_mismatch");if(state.image_materialization){if(!same(state.image_materialization,value))throw Error("adopted_image_original_conflict");return value;}await writeAgentRecord(this.root,namespace,id,schema.parse({...state,image_materialization:value}),{check:admit,assertActive:()=>undefined});return value;});
 }

 async rejectImages(id:string,raw:z.input<typeof imageRejectionSchema>,admit:()=>Promise<void>){
  const value=imageRejectionSchema.parse(raw);return withAgentRecordLease(this.root,namespace,id,async()=>{const state=await this.load(id);if(!state?.receipt||state.image_materialization||value.manifest_digest!==state.receipt.version.digest||value.receipt_digest!==createHash("sha256").update(canonicalAgentJson(state.receipt)).digest("hex"))throw Error("adopted_image_rejection_mismatch");if(state.image_rejection){if(!same(state.image_rejection,value))throw Error("adopted_image_rejection_conflict");return value;}await writeAgentRecord(this.root,namespace,id,schema.parse({...state,image_rejection:value}),{check:admit,assertActive:()=>undefined});return value;});
 }

}
