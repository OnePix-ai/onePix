import { z } from "zod";
import { assetAdoptionReceiptSchema, assetPublicationSchema, assetVersionManifestSchema, assetRootBindingSchema, assetVersionRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema, sameResourceScope, resourceRefSchema, artifactRefSchema, type AssetAdoptionReceiptV1, type AssetPublicationV1, type AssetVersionManifestV1, type AssetVersionEntryV1, type ResourceRef, type ArtifactRef } from "@onepix/domain";
import { canonicalCreationValue } from "../creation/canonical-value.js";
import {assetLocationBindingSchema,type AssetLocationBindingV1} from "./location-service.js";
import type {ProductionMediaReaderV1} from "./contracts.js";
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
export const assetAdoptionRequestSchema = z.object({ schema_version: z.literal(1), id, version: assetVersionRefSchema, target_task_id: taskIdSchema, target_work: assetAdoptionReceiptSchema.shape.target_work, target_scope: resourceScopeSchema }).strict();
export type AssetAdoptionRequestV1 = z.infer<typeof assetAdoptionRequestSchema>;
export const assetAdoptionAdmissionSchema = z.object({ schema_version: z.literal(1), request: assetAdoptionRequestSchema, request_digest: sha256Schema, source_authorization_digest: sha256Schema, target_admission_digest: sha256Schema, source_root: assetRootBindingSchema }).strict().refine(value => sameResourceScope(value.source_root.scope, value.request.version.scope), "asset_adoption_source_scope_mismatch");
export type AssetAdoptionAdmissionV1 = z.infer<typeof assetAdoptionAdmissionSchema>;
export type AssetAdoptionEntryV1 = AssetAdoptionReceiptV1["entries"][number];
export const assetAdoptionRejectionSchema = z.object({code:z.enum(["asset_source_unavailable","asset_source_invalid"]),message:z.string().min(1).max(2048),retryable:z.literal(true),applied:z.literal(false),phase:z.literal("preflight")}).strict();
export type AssetAdoptionRejectionV1 = z.infer<typeof assetAdoptionRejectionSchema>;
export interface AssetAdoptionStateV1 { readonly schema_version: 1; readonly id: string; readonly admission: AssetAdoptionAdmissionV1; readonly entries: readonly AssetAdoptionEntryV1[]; readonly receipt?: AssetAdoptionReceiptV1 | undefined; readonly rejection?: AssetAdoptionRejectionV1 | undefined; }
export interface AssetAdoptionStore {
 load(id: string): Promise<AssetAdoptionStateV1 | undefined>;
 reserve(admission: AssetAdoptionAdmissionV1): Promise<AssetAdoptionStateV1>;
 reject(admission: AssetAdoptionAdmissionV1, rejection: AssetAdoptionRejectionV1): Promise<AssetAdoptionStateV1>;
 recordEntry(id: string, expectedCount: number, entry: AssetAdoptionEntryV1): Promise<AssetAdoptionStateV1>;
 commit(id: string, receipt: AssetAdoptionReceiptV1): Promise<AssetAdoptionReceiptV1>;
}
export interface AssetAdoptionDependencies {
 readonly authority: { admit(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetAdoptionAdmissionV1>; revalidate(admission: AssetAdoptionAdmissionV1, signal: AbortSignal): Promise<void> };
 readonly store: AssetAdoptionStore;
 readonly source: {
  open(admission: AssetAdoptionAdmissionV1, signal: AbortSignal): Promise<{ manifest: AssetVersionManifestV1; publication: AssetPublicationV1; location?:AssetLocationBindingV1 }>;
  withStream?<T>(admission:AssetAdoptionAdmissionV1,entry:AssetVersionEntryV1,operation:(source:ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,signal:AbortSignal):Promise<T>;
  read(admission: AssetAdoptionAdmissionV1, entry: AssetVersionEntryV1, signal: AbortSignal): Promise<Uint8Array>;
 };
 readonly target: {
  preflight?(admission: AssetAdoptionAdmissionV1, entries: readonly AssetVersionEntryV1[]): void;
  writeStream?(admission:AssetAdoptionAdmissionV1,entry:AssetVersionEntryV1,source:ProductionMediaReaderV1&{size:number;sha256:string},signal:AbortSignal):Promise<ResourceRef|ArtifactRef>;
  write(admission: AssetAdoptionAdmissionV1, entry: AssetVersionEntryV1, bytes: Uint8Array, signal: AbortSignal): Promise<ResourceRef | ArtifactRef>;
  verify(admission: AssetAdoptionAdmissionV1, entry: AssetAdoptionEntryV1, signal: AbortSignal): Promise<void>;
 };
}
export interface AssetAdoptionPort { adopt(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetAdoptionReceiptV1>; }
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
async function bytesDigest(bytes: Uint8Array): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))).map(byte => byte.toString(16).padStart(2, "0")).join(""); }
const digest = (value: unknown) => bytesDigest(new TextEncoder().encode(canonicalCreationValue(value)));
/** Entry links, not foreign task references, are the executable portable format. */
function visitJson(value: unknown, link: (entryId: string) => unknown): unknown {
 let nodes = 0;
 const visit = (node: unknown, depth: number): unknown => {
  if (++nodes > 32768 || depth > 64) throw Error("asset_json_boundary");
  if (Array.isArray(node)) return node.map(item => visit(item, depth + 1));
  if (!node || typeof node !== "object") return node;
  const row = node as Record<string, unknown>;
  if (row.kind === "asset-entry") {
   if (Object.keys(row).length !== 2 || typeof row.entry_id !== "string") throw Error("asset_entry_link_invalid");
   return link(row.entry_id);
  }
  if (resourceRefSchema.safeParse(row).success || artifactRefSchema.safeParse(row).success) throw Error("asset_portable_foreign_task_ref");
  return Object.fromEntries(Object.entries(row).map(([key, item]) => [key, visit(item, depth + 1)]));
 };
 return visit(value, 0);
}
export class AssetAdoptionService implements AssetAdoptionPort {
 private readonly ports: AssetAdoptionDependencies;

 constructor(ports: AssetAdoptionDependencies) {this.ports=ports;}
 async adopt(raw: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetAdoptionReceiptV1> {
  const request = assetAdoptionRequestSchema.parse(raw); signal.throwIfAborted();
  const admission = assetAdoptionAdmissionSchema.parse(await this.ports.authority.admit(request, signal));
  if (!same(admission.request, request) || admission.request_digest !== await digest(request)) throw Error("asset_adoption_admission_mismatch");
  const prior = await this.ports.store.load(request.id);
  if (prior && !same(prior.admission, admission)) throw Error("asset_adoption_identity_conflict");
  if (prior?.rejection) throw Error(prior.rejection.code);
  if (prior?.receipt) {
   await this.ports.authority.revalidate(admission, signal);
   for (const entry of prior.entries) await this.ports.target.verify(admission, entry, signal);
   return prior.receipt;
  }
  const {ordered,json,read,publication}=await this.prepareOriginal(admission,prior,signal);
  let state = await this.ports.store.reserve(admission);
  for (const entry of ordered) {
   state = (await this.ports.store.load(request.id)) ?? state;
   const existing = state.entries.find(item => item.entry_id === entry.id);
   if (existing) { await this.ports.target.verify(admission, existing, signal); continue; }
   const value = json.get(entry.id);
   const transformed = value === undefined ? undefined : entry.role === "definition" ? visitJson(value, entryId => { const ref = state.entries.find(item => item.entry_id === entryId)?.target; if (!ref) throw Error("asset_entry_link_not_materialized"); return ref; }) : value;
   await this.ports.authority.revalidate(admission, signal); signal.throwIfAborted();
   let target: ResourceRef | ArtifactRef, expectedDigest: string;
   if (transformed === undefined && this.ports.source.withStream && this.ports.target.writeStream) {
    target = await this.ports.source.withStream(admission,entry,async source=>{
     if(source.size!==entry.byte_count||source.sha256!==entry.digest)throw Error("asset_adoption_source_changed");
     return this.ports.target.writeStream!(admission,entry,source,signal);
    },signal); expectedDigest=entry.digest;
   } else {
    const bytes = transformed === undefined ? await read(entry) : new TextEncoder().encode(`${canonicalCreationValue(transformed)}\n`);
    target=await this.ports.target.write(admission,entry,bytes,signal);expectedDigest=await bytesDigest(bytes);
   }
   if (target.task_id !== request.target_task_id || target.digest !== expectedDigest || "kind" in target && target.kind !== entry.metadata.kind) throw Error("asset_adoption_target_mismatch");
   const mapping: AssetAdoptionEntryV1 = { entry_id: entry.id, source_digest: entry.digest, target, transform: entry.metadata.kind === "json" ? "json-remap" : "identity" };
   state = await this.ports.store.recordEntry(request.id, state.entries.length, mapping);
  }
  await this.ports.authority.revalidate(admission, signal); signal.throwIfAborted();
  const receipt = assetAdoptionReceiptSchema.parse({ schema_version: 1, id: request.id, version: request.version, publication_digest: await digest(publication), target_task_id: request.target_task_id, target_work: request.target_work, target_scope: request.target_scope, source_authorization_digest: admission.source_authorization_digest, target_admission_digest: admission.target_admission_digest, entries: state.entries });
  return this.ports.store.commit(request.id, receipt);
 }
 /** Read-only source validation plus a terminal rejection receipt, never target reservation or media writes.
  * All target effects are fenced by reserve(), so an authentic absent original can be classified here.
  * Existing reservations (even empty ones) and unreadable records are never evidence of no effect. */
 async preflight(raw:AssetAdoptionRequestV1,signal:AbortSignal):Promise<AssetAdoptionRejectionV1|undefined>{
  const request=assetAdoptionRequestSchema.parse(raw);signal.throwIfAborted();
  const admission=assetAdoptionAdmissionSchema.parse(await this.ports.authority.admit(request,signal));
  if(!same(admission.request,request)||admission.request_digest!==await digest(request))throw Error("asset_adoption_admission_mismatch");
  const prior=await this.ports.store.load(request.id);
  if(prior){if(!same(prior.admission,admission))throw Error("asset_adoption_identity_conflict");return prior.rejection;}
  try{await this.prepareOriginal(admission,undefined,signal);}catch(error){
   const state=await this.ports.store.load(request.id);if(state?.rejection&&same(state.admission,admission))return state.rejection;
   throw error;
  }
  return undefined;
 }
 private async prepareOriginal(admission:AssetAdoptionAdmissionV1,prior:AssetAdoptionStateV1|undefined,signal:AbortSignal){
  try{return await this.prepare(admission,signal);}catch(error){
   signal.throwIfAborted();
   if(!prior){
    await this.ports.authority.revalidate(admission,signal);signal.throwIfAborted();
    const unavailable=error instanceof Error&&error.message==="asset_root_unbound"||(error as {code?:string}|null)?.code==="ENOENT";
    await this.ports.store.reject(admission,{code:unavailable?"asset_source_unavailable":"asset_source_invalid",message:unavailable?"The exact asset source is unavailable or its root binding changed. Query assets and use an adoptable version, or ask the user to locate the source. Do not retry this same unavailable version unchanged.":"The exact asset failed source validation before target writes. Query assets for an available alternative or repair the source; do not change permissions or guess file paths.",retryable:true,applied:false,phase:"preflight"});
   }
   throw error;
  }
 }
 private async prepare(admission:AssetAdoptionAdmissionV1,signal:AbortSignal){
  const request=admission.request;
  const { manifest: rawManifest, publication: rawPublication, location } = await this.ports.source.open(admission, signal), manifest = assetVersionManifestSchema.parse(rawManifest), publication = assetPublicationSchema.parse(rawPublication);
  if (!same(publication.version, request.version) || await digest(manifest) !== request.version.digest || !(same(publication.root_binding, admission.source_root) || location && same(assetLocationBindingSchema.parse(location).version,request.version) && same(location.binding,admission.source_root))) throw Error("asset_adoption_publication_mismatch");
  this.ports.target.preflight?.(admission, manifest.entries);
  const json = new Map<string, unknown>(), dependencies = new Map<string, string[]>(), byId = new Map(manifest.entries.map(entry => [entry.id, entry]));
  const read = async (entry: AssetVersionEntryV1) => {
   await this.ports.authority.revalidate(admission, signal); signal.throwIfAborted();
   const bytes = new Uint8Array(await this.ports.source.read(admission, entry, signal));
   if (bytes.byteLength !== entry.byte_count || await bytesDigest(bytes) !== entry.digest) throw Error("asset_adoption_source_changed");
   return bytes;
  };
  // Validate all portable definition links before writing any target media.
  for (const entry of manifest.entries.filter(item => item.metadata.kind === "json")) {
   const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await read(entry)));
   if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("asset_json_object_required");
   const refs: string[] = [];
   if (entry.role === "definition") visitJson(value, entryId => { if (!byId.has(entryId)) throw Error("asset_entry_link_missing"); refs.push(entryId); return null; });
   json.set(entry.id, value); dependencies.set(entry.id, refs);
  }
  const ordered: AssetVersionEntryV1[] = [], active = new Set<string>(), done = new Set<string>();
  const order = (entry: AssetVersionEntryV1) => {
   if (active.has(entry.id)) throw Error("asset_entry_link_cycle"); if (done.has(entry.id)) return;
   active.add(entry.id); for (const ref of dependencies.get(entry.id) ?? []) order(byId.get(ref)!); active.delete(entry.id); done.add(entry.id); ordered.push(entry);
  };
  for (const entry of manifest.entries.filter(item => item.metadata.kind !== "json")) order(entry);
  for (const entry of manifest.entries) order(entry);
  return{ordered,json,read,publication};
 }
}
