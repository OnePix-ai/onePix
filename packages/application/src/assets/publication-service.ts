import { z } from "zod";
import { assetPublicationSchema, assetRootBindingSchema, assetVersionManifestSchema, assetVersionRefSchema, resourceScopeSchema, sha256Schema, taskIdSchema, sameResourceScope, type AssetPublicationV1 } from "@onepix/domain";
import { canonicalCreationValue } from "../creation/canonical-value.js";
import { validateAssetClosure } from "./manifest.js";
import type { AssetEntryObservationV1 } from "./contracts.js";
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const work = assetPublicationSchema.shape.source_work;
export const assetPublishRequestSchema = z.object({ schema_version: z.literal(1), operation_id: id, source_task_id: taskIdSchema, source_work: work, manifest: assetVersionManifestSchema, target_scope: resourceScopeSchema, expected_catalog_revision: z.number().int().safe().nonnegative() }).strict();
export type AssetPublishRequestV1 = z.infer<typeof assetPublishRequestSchema>;
export const assetPublicationIntentSchema = z.object({
 schema_version: z.literal(1), operation_id: id, publication_task_id: taskIdSchema, source_task_id: taskIdSchema, source_work: work,
 version: assetVersionRefSchema, manifest: assetVersionManifestSchema, root_binding: assetRootBindingSchema,
 request_digest: sha256Schema, payload_digest: sha256Schema, source_authorization_digest: sha256Schema, target_admission_digest: sha256Schema,
 expected_catalog_revision: z.number().int().safe().nonnegative(),
}).strict().superRefine((value, ctx) => {
 if (value.publication_task_id === value.source_task_id || value.version.asset_id !== value.manifest.asset.asset_id || value.version.revision !== value.manifest.asset.revision || !sameResourceScope(value.version.scope, value.manifest.asset.scope) || !sameResourceScope(value.version.scope, value.root_binding.scope)) ctx.addIssue({ code: "custom", message: "asset_publication_intent_mismatch" });
});
export type AssetPublicationIntentV1 = z.infer<typeof assetPublicationIntentSchema>;
export interface AssetPublicationStateV1 { readonly schema_version: 1; readonly id: string; readonly intent: AssetPublicationIntentV1; readonly receipt?: AssetPublicationV1 | undefined; }
export interface AssetPublicationStore {
 withPublication?<T>(request:AssetPublishRequestV1,operation:()=>Promise<T>):Promise<T>;
 load(operationId: string): Promise<AssetPublicationStateV1 | undefined>;
 createIntent(intent: AssetPublicationIntentV1): Promise<AssetPublicationStateV1>;
 commitReceipt(operationId: string, receipt: AssetPublicationV1): Promise<AssetPublicationV1>;
}
export interface AssetPublicationPort { publish(request: AssetPublishRequestV1, signal: AbortSignal): Promise<AssetPublicationV1>; }
export interface AssetPublicationDependencies {
 readonly store: AssetPublicationStore;
 readonly authority: {
  admit(request: AssetPublishRequestV1, signal: AbortSignal): Promise<AssetPublicationIntentV1>;
  revalidate(intent: AssetPublicationIntentV1, signal: AbortSignal): Promise<void>;
 };
 readonly payload: { prepare(intent: AssetPublicationIntentV1, signal: AbortSignal): Promise<{ digest: string; entries: readonly AssetEntryObservationV1[] }> };
 readonly output: { publish(intent: AssetPublicationIntentV1, signal: AbortSignal, revalidate: () => Promise<void>): Promise<AssetPublicationV1["receipt"]> };
 readonly catalog: { select(publication: AssetPublicationV1, expectedRevision: number, signal: AbortSignal): Promise<void> };
}
async function digest(value: unknown): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalCreationValue(value))))).map(byte => byte.toString(16).padStart(2, "0")).join(""); }
/** This service never calls a model or edits the completed source task. */
export class AssetPublicationService implements AssetPublicationPort {
 private readonly ports: AssetPublicationDependencies;

 constructor(ports: AssetPublicationDependencies) {this.ports=ports;}
 async publish(raw: AssetPublishRequestV1, signal: AbortSignal): Promise<AssetPublicationV1> {
  const request = assetPublishRequestSchema.parse(raw);
  return this.ports.store.withPublication?this.ports.store.withPublication(request,()=>this.publishLocked(request,signal)):this.publishLocked(request,signal);
 }
 private async publishLocked(request:AssetPublishRequestV1,signal:AbortSignal):Promise<AssetPublicationV1>{
  signal.throwIfAborted();
  const intent = assetPublicationIntentSchema.parse(await this.ports.authority.admit(request, signal));
  if (intent.operation_id !== request.operation_id || intent.request_digest !== await digest(request) || intent.version.digest !== await digest(intent.manifest) || intent.source_task_id !== request.source_task_id || canonicalCreationValue(intent.source_work) !== canonicalCreationValue(request.source_work) || !sameResourceScope(intent.root_binding.scope, request.target_scope) || intent.expected_catalog_revision !== request.expected_catalog_revision) throw Error("asset_publication_admission_mismatch");
  const prior = await this.ports.store.load(intent.operation_id);
  if (prior && canonicalCreationValue(prior.intent) !== canonicalCreationValue(intent)) throw Error("asset_publication_identity_conflict");
  if (!prior) {
   await this.ports.authority.revalidate(intent, signal); signal.throwIfAborted();
   const payload = await this.ports.payload.prepare(intent, signal);
   if (payload.digest !== intent.payload_digest) throw Error("asset_publication_payload_changed");
   validateAssetClosure(intent.manifest, payload.entries);
   await this.ports.authority.revalidate(intent, signal); signal.throwIfAborted();
  }
  // Re-enter the idempotent store to repair an interrupted intent-to-task binding.
  await this.ports.store.createIntent(intent);
  const state = await this.ports.store.load(intent.operation_id);
  if (!state) throw Error("asset_publication_intent_missing");
  let publication = state.receipt;
  if (!publication) {
   const revalidate = async () => {
    signal.throwIfAborted();
    await this.ports.authority.revalidate(intent, signal);
    signal.throwIfAborted();
   };
   await revalidate();
   const receipt = await this.ports.output.publish(intent, signal, revalidate);
   publication = await this.ports.store.commitReceipt(intent.operation_id, assetPublicationSchema.parse({ schema_version: 1, version: intent.version, operation_id: intent.operation_id, publication_task_id: intent.publication_task_id, source_task_id: intent.source_task_id, source_work: intent.source_work, root_binding: intent.root_binding, payload_digest: intent.payload_digest, receipt }));
  }
  await this.ports.authority.revalidate(intent, signal); signal.throwIfAborted();
  await this.ports.catalog.select(publication, intent.expected_catalog_revision, signal);
  return publication;
 }
}
