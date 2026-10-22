import { assetLibraryMetadataSchema, assetIdentitySchema, assetVersionManifestSchema, assetVersionRefSchema, sameResourceScope, type AssetVersionManifestV1, type AssetVersionRefV1, type ResourceScope } from "@onepix/domain";
import { canonicalCreationValue } from "../creation/canonical-value.js";
async function hash(bytes: Uint8Array): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))).map(byte => byte.toString(16).padStart(2, "0")).join(""); }
const encoded = (value: unknown) => new TextEncoder().encode(canonicalCreationValue(value));
/** A pure local derivation plan; publication still requires both original scope permissions. */
export async function compileAssetScopeTransform(input: {
 readonly source: AssetVersionManifestV1; readonly source_version: AssetVersionRefV1;
 readonly target_scope: ResourceScope; readonly target_asset_id: string;
 readonly revision?: number; readonly name?: string; readonly metadata?: import("zod").infer<typeof assetLibraryMetadataSchema>;
 readonly definition_bytes: ReadonlyMap<string, Uint8Array>;
}): Promise<{ manifest: AssetVersionManifestV1; definition_overrides: ReadonlyMap<string, Uint8Array> }> {
 const source = assetVersionManifestSchema.parse(input.source), original = assetVersionRefSchema.parse(input.source_version);
 if (original.asset_id !== source.asset.asset_id || original.revision !== source.asset.revision || !sameResourceScope(original.scope, source.asset.scope) || original.digest !== await hash(encoded(source))) throw Error("asset_scope_source_mismatch");
 const asset = assetIdentitySchema.parse({ scope: input.target_scope, asset_id: input.target_asset_id, revision: input.revision ?? 1 });
 const editing = asset.asset_id === original.asset_id;
 if (editing && (!sameResourceScope(asset.scope, original.scope) || asset.revision !== original.revision + 1)) throw Error("asset_scope_revision_conflict");
 if (!editing && asset.revision !== 1) throw Error("asset_scope_new_identity_required");
 const overrides = new Map<string, Uint8Array>();
 const entries = [];
 for (const entry of source.entries.filter(item => item.required)) {
  if (entry.role !== "definition") { entries.push(entry); continue; }
  const bytes = input.definition_bytes.get(entry.id);
  if (!bytes || bytes.byteLength !== entry.byte_count || await hash(bytes) !== entry.digest) throw Error("asset_scope_definition_changed");
  const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Reflect.get(raw, "asset_id") !== original.asset_id) throw Error("asset_scope_definition_identity_missing");
  const changed = new TextEncoder().encode(`${canonicalCreationValue({ ...raw, asset_id: asset.asset_id, scope: asset.scope, ...(editing && "revision" in raw ? {revision:asset.revision} : {}), ...(input.name ? {name:input.name} : {}) })}\n`);
  overrides.set(entry.id, changed);
  entries.push({ ...entry, digest: await hash(changed), byte_count: changed.byteLength });
 }
 const manifest = assetVersionManifestSchema.parse({ ...source, asset, ...(input.name ? {name:input.name} : {}), ...(input.metadata ? {metadata:assetLibraryMetadataSchema.parse(input.metadata)} : {}), derived_from: original, entries });
 return { manifest, definition_overrides: overrides };
}
