import { z } from "zod";
import { artifactRefSchema, resourceRefSchema, sha256Schema } from "./media-ref.js";
import { nativeFileIdentitySchema } from "./native-file-identity.js";
import { resourceScopeSchema, sameResourceScope } from "./resources.js";
import { taskIdSchema } from "./ids.js";

const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const count = z.number().int().safe().nonnegative();
const positive = count.min(1);
const rational = z.object({ numerator: positive, denominator: positive }).strict();
const workRef = z.object({ id, revision: count, digest: sha256Schema }).strict();
const retainedEvidence = z.object({ record_id: id, digest: sha256Schema }).strict();

export const assetIdentitySchema = z.object({ scope: resourceScopeSchema, asset_id: id, revision: count }).strict();
export const assetVersionRefSchema = assetIdentitySchema.extend({ digest: sha256Schema }).strict();
export type AssetVersionRefV1 = z.infer<typeof assetVersionRefSchema>;

export const MAX_CREATION_ASSET_REFERENCES = 64;
export function creationAssetReferenceKey(ref: AssetVersionRefV1): string {
  return JSON.stringify([ref.scope.kind, ref.scope.kind === "project" ? ref.scope.project_id : null,
    ref.asset_id, ref.revision, ref.digest]);
}
export const creationAssetReferencesSchema = z.array(assetVersionRefSchema).max(MAX_CREATION_ASSET_REFERENCES)
  .refine(refs => new Set(refs.map(creationAssetReferenceKey)).size === refs.length, "Duplicate material reference");

/** Portable file names must remain unambiguous on supported desktop filesystems. */
export const assetEntryPathSchema = z.string().min(1).max(1024).refine(path => {
  if (path !== path.normalize("NFC") || /[\\\x00-\x1f\x7f<>:"|?*]/u.test(path)) return false;
  if (["asset-manifest.v1.json", "asset-transfer.v1.json"].includes(path.toLowerCase())) return false;
  return path.split("/").every(segment => Boolean(segment) && segment !== "." && segment !== ".." &&
    !/[. ]$/u.test(segment) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment));
}, "asset_entry_path_unsafe");

const metadataSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("json") }).strict(),
  z.object({ kind: z.literal("document") }).strict(),
  z.object({ kind: z.literal("image"), width: positive.max(65536), height: positive.max(65536) }).strict(),
  z.object({ kind: z.literal("audio"), sample_rate: positive.max(384000), samples: positive, channels: positive.max(32) }).strict(),
  z.object({ kind: z.literal("video"), width: positive.max(65536), height: positive.max(65536), fps: rational, duration_frames: positive }).strict(),
]);
export const assetEntrySchema = z.object({
  id, path: assetEntryPathSchema, digest: sha256Schema, byte_count: positive,
  media_type: z.enum(["application/json", "text/plain", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/png", "image/jpeg", "image/webp", "audio/wav", "audio/mpeg", "audio/mp4", "video/mp4"]),
  role: z.enum(["definition", "view", "variant", "media", "evidence", "reproduction"]),
  required: z.boolean(), metadata: metadataSchema,
}).strict().superRefine((entry, ctx) => {
  const kind = entry.metadata.kind;
  const expected = kind === "json" ? entry.media_type === "application/json" : kind === "document"
    ? ["text/plain", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(entry.media_type)
    : entry.media_type.startsWith(`${kind}/`);
  const maximum = kind === "json" ? 1_000_000 : kind === "image" ? 16 * 1024 * 1024 : kind === "audio" ? 64 * 1024 * 1024 : kind === "video" ? 512 * 1024 * 1024 : 20 * 1024 * 1024;
  if (!expected || entry.byte_count > maximum) ctx.addIssue({ code: "custom", message: "asset_entry_media_boundary" });
  if (["definition", "evidence"].includes(entry.role) && kind !== "json" || ["view", "variant"].includes(entry.role) && kind !== "image") ctx.addIssue({ code: "custom", message: "asset_entry_role_mismatch" });
});
export type AssetVersionEntryV1 = z.infer<typeof assetEntrySchema>;
const evidenceSchema = z.object({
  kind: z.enum(["generation", "transformation", "adoption", "source", "assessment"]), entry_id: id,
  trust: z.enum(["local-verified", "imported-claim"]),
}).strict();

export const assetLibraryMetadataSchema = z.object({description:z.string().max(4096).optional(),tags:z.array(z.string().min(1).max(64)).max(32).optional()}).strict();

/** Identity omits its digest: the version ref hashes this complete, immutable manifest. */
export const assetVersionManifestSchema = z.object({
  schema_version: z.literal(1), asset: assetIdentitySchema, name: z.string().min(1).max(256),
  content: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("media"), entry_id: id }).strict(),
    z.object({ kind: z.literal("subject"), definition_entry_id: id, view_entry_ids: z.array(id).min(1).max(64), variant_entry_ids: z.array(id).max(64) }).strict(),
  ]),
  entries: z.array(assetEntrySchema).min(1).max(128), evidence: z.array(evidenceSchema).max(128),
  derived_from: assetVersionRefSchema.optional(),
  metadata: assetLibraryMetadataSchema.optional(),
}).strict().superRefine((manifest, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  const entries = new Map(manifest.entries.map(entry => [entry.id, entry]));
  if (entries.size !== manifest.entries.length || new Set(manifest.entries.map(entry => entry.path.toLowerCase())).size !== manifest.entries.length) fail("asset_duplicate_entry");
  if (manifest.entries.reduce((sum, entry) => sum + BigInt(entry.byte_count), 0n) > 2n * 1024n ** 3n || new TextEncoder().encode(JSON.stringify(manifest)).byteLength > 1_000_000) fail("asset_closure_boundary");
  const requireEntry = (entryId: string, role: AssetVersionEntryV1["role"]) => {
    const entry = entries.get(entryId);
    if (!entry || !entry.required || entry.role !== role) fail("asset_required_entry_missing");
  };
  if (manifest.content.kind === "media") {
    requireEntry(manifest.content.entry_id, "media");
    if (entries.get(manifest.content.entry_id)?.metadata.kind === "json") fail("asset_media_not_json");
  } else {
    requireEntry(manifest.content.definition_entry_id, "definition");
    const selected = [...manifest.content.view_entry_ids, ...manifest.content.variant_entry_ids];
    if (new Set(selected).size !== selected.length) fail("asset_duplicate_view");
    manifest.content.view_entry_ids.forEach(entryId => requireEntry(entryId, "view"));
    manifest.content.variant_entry_ids.forEach(entryId => requireEntry(entryId, "variant"));
  }
  for (const proof of manifest.evidence) {
    const entry = entries.get(proof.entry_id);
    if (!entry || entry.role !== "evidence" || !entry.required) fail("asset_evidence_entry_missing");
  }
});
export type AssetVersionManifestV1 = z.infer<typeof assetVersionManifestSchema>;

export const assetRootBindingSchema = z.object({
  scope: resourceScopeSchema, root_id: id, identity: nativeFileIdentitySchema, revision: count,
}).strict();
export const MANAGED_ASSET_ROOT_ID = "root_managed_assets";
const legacyPublicationReceipt = z.object({
  native_manifest_digest: sha256Schema, outcome: z.literal("committed"), retained_evidence: retainedEvidence,
}).strict();
const managedPublicationReceipt = z.object({
  managed_manifest_digest: sha256Schema, outcome: z.literal("committed"), retained_evidence: retainedEvidence,
}).strict();
export const assetPublicationSchema = z.object({
  schema_version: z.literal(1), version: assetVersionRefSchema, operation_id: id,
  publication_task_id: taskIdSchema, source_task_id: taskIdSchema, source_work: workRef,
  root_binding: assetRootBindingSchema, payload_digest: sha256Schema,
  receipt: z.union([legacyPublicationReceipt, managedPublicationReceipt]),
}).strict()
  .refine(value => sameResourceScope(value.version.scope, value.root_binding.scope), "asset_publication_scope_mismatch")
  .refine(value => value.root_binding.root_id === MANAGED_ASSET_ROOT_ID
    ? value.root_binding.revision === 0 && "managed_manifest_digest" in value.receipt
    : "native_manifest_digest" in value.receipt, "asset_publication_custody_mismatch");
export type AssetPublicationV1 = z.infer<typeof assetPublicationSchema>;

export const assetAdoptionReceiptSchema = z.object({
  schema_version: z.literal(1), id, version: assetVersionRefSchema, publication_digest: sha256Schema,
  target_task_id: taskIdSchema, target_work: workRef, target_scope: resourceScopeSchema,
  source_authorization_digest: sha256Schema, target_admission_digest: sha256Schema,
  entries: z.array(z.object({ entry_id: id, source_digest: sha256Schema, target: z.union([resourceRefSchema, artifactRefSchema]), transform: z.enum(["identity", "json-remap"]) }).strict()).min(1).max(128),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.entries.map(entry => entry.entry_id)).size !== value.entries.length || value.entries.some(entry => entry.target.task_id !== value.target_task_id || entry.transform === "identity" && entry.target.digest !== entry.source_digest || entry.transform === "json-remap" && "kind" in entry.target)) ctx.addIssue({ code: "custom", message: "asset_adoption_entry_mismatch" });
});
export type AssetAdoptionReceiptV1 = z.infer<typeof assetAdoptionReceiptSchema>;

export const assetReferenceEdgeSchema = z.object({
  id, from: z.object({ kind: z.enum(["publication", "task-snapshot", "derived-version", "work", "series"]), id, scope: resourceScopeSchema, task_id: taskIdSchema.optional() }).strict(),
  to: assetVersionRefSchema, relation: z.enum(["publication", "adoption", "derived", "selected", "snapshot"]),
}).strict();
export type AssetReferenceEdgeV1 = z.infer<typeof assetReferenceEdgeSchema>;
export const assetReferenceGraphSchema = z.object({ schema_version: z.literal(1), revision: count, edges: z.array(assetReferenceEdgeSchema).max(4096) }).strict()
  .refine(value => new Set(value.edges.map(edge => edge.id)).size === value.edges.length, "asset_reference_duplicate");
export type AssetReferenceGraphV1 = z.infer<typeof assetReferenceGraphSchema>;

export const assetTransferManifestSchema = z.object({
  schema_version: z.literal(1), source_version: assetVersionRefSchema, manifest: assetVersionManifestSchema,
  evidence_claims: z.array(z.object({ entry_id: id, kind: z.enum(["provider", "human"]), digest: sha256Schema, trust: z.literal("imported-claim") }).strict()).max(128),
}).strict().superRefine((value, ctx) => {
  if (value.source_version.asset_id !== value.manifest.asset.asset_id || value.source_version.revision !== value.manifest.asset.revision || !sameResourceScope(value.source_version.scope, value.manifest.asset.scope) || value.evidence_claims.some(proof => !value.manifest.entries.some(entry => entry.id === proof.entry_id && entry.role === "evidence"))) ctx.addIssue({ code: "custom", message: "asset_transfer_identity_mismatch" });
});
export type AssetTransferManifestV1 = z.infer<typeof assetTransferManifestSchema>;

export const assetMatchModeSchema=z.enum(["literal","semantic"]);
export const assetMatchSchema=z.object({
  score:z.number().min(0).max(1),terms:z.array(z.string().min(1).max(64)).min(1).max(6),
}).strict();
export const assetCatalogQuerySchema=z.object({schema_version:z.literal(1),match:assetMatchModeSchema.optional(),name:z.string().max(128).optional(),kind:z.enum(["media","subject"]).optional(),required_views:z.array(z.string().min(1).max(128)).max(16).default([]),limit:z.number().int().min(1).max(50).default(50),cursor:z.string().max(2048).nullable().default(null)}).strict();
export type AssetCatalogQueryV1=z.infer<typeof assetCatalogQuerySchema>;
