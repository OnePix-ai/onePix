import { createHash } from "node:crypto";
import { assetVersionManifestSchema, assetPublicationSchema, type ResourceScope } from "@onepix/domain";
import { canonicalCreationValue } from "../src/creation/canonical-value.js";
export const assetFixtureHash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export const assetFixtureByteHash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
export function assetAdoptionFixture(scope: ResourceScope = { kind: "global" }) {
 const bytes = { front: new Uint8Array([1,2,3]), definition: new TextEncoder().encode('{"asset_id":"cup","front":{"kind":"asset-entry","entry_id":"front"}}\n') };
 const manifest = assetVersionManifestSchema.parse({ schema_version: 1, asset: { scope, asset_id: "cup", revision: 1 }, name: "Cup", content: { kind: "subject", definition_entry_id: "definition", view_entry_ids: ["front"], variant_entry_ids: [] }, entries: [{ id: "front", path: "front.png", digest: assetFixtureByteHash(bytes.front), byte_count: bytes.front.length, media_type: "image/png", role: "view", required: true, metadata: { kind: "image", width: 1, height: 1 } }, { id: "definition", path: "definition.json", digest: assetFixtureByteHash(bytes.definition), byte_count: bytes.definition.length, media_type: "application/json", role: "definition", required: true, metadata: { kind: "json" } }], evidence: [] });
 const version = { ...manifest.asset, digest: assetFixtureHash(manifest) };
 const publication = assetPublicationSchema.parse({ schema_version: 1, version, operation_id: "publication", publication_task_id: `task_${"p".repeat(26)}`, source_task_id: `task_${"s".repeat(26)}`, source_work: { id: "source_work", revision: 0, digest: "a".repeat(64) }, root_binding: { scope, root_id: "source_root", identity: `nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`, revision: 0 }, payload_digest: "b".repeat(64), receipt: { native_manifest_digest: "b".repeat(64), outcome: "committed", retained_evidence: { record_id: "native", digest: "c".repeat(64) } } });
 const request = { schema_version: 1 as const, id: "adopt_cup", version, target_task_id: `task_${"t".repeat(26)}`, target_work: { id: "target_work", revision: 0, digest: "d".repeat(64) }, target_scope: { kind: "project" as const, project_id: `project_${"b".repeat(26)}` } };
 return { bytes, manifest, publication, request };
}
