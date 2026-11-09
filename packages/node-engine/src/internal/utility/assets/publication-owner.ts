import { createHash } from "node:crypto";
import { assetVersionManifestSchema, taskWorkspaceRecordSchema, type AssetPublicationV1, type AssetVersionEntryV1, type AssetVersionManifestV1 } from "@onepix/domain";
import { canonicalCreationValue, type AssetPublicationIntentV1, type ArtifactStore, type Clock } from "@onepix/application";
import type { FileAssetPublicationStore, ProjectOutputIntentStore, TaskWorkspaceStore } from "@onepix/persistence";
import { canonicalNativeManifestSha256, NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES } from "../../native-fs-guard/protocol.js";
import type { WorkspacePublicationOwner } from "../task-session/workspace-publication-owner.js";
import type { ProjectOutputPublisher } from "../project-output-publisher.js";

/** The native publication owner remains the sole filesystem publisher. */
export class NativeAssetPublicationOutput {
 constructor(private readonly options: {
  store: FileAssetPublicationStore;
  publisher: Pick<ProjectOutputPublisher, "complete">;
  intents: Pick<ProjectOutputIntentStore, "load">;
  /** Original command lifetime guard. The workspace owner verifies the full
   * stored intent and fresh main-host action on both native owner lookups. */
  revalidateCommandCaller?: () => Promise<void>;
 }) {}
 async publish(intent: AssetPublicationIntentV1, signal: AbortSignal, revalidate: () => Promise<void>): Promise<AssetPublicationV1["receipt"]> {
  signal.throwIfAborted();
  const checkCaller = this.options.revalidateCommandCaller;
  const check = checkCaller ? async () => {
   signal.throwIfAborted();
   const indexed = await this.options.store.loadByTask(intent.publication_task_id);
   if (!intent.operation_id.startsWith("asset_command_") || !indexed || canonicalCreationValue(indexed.intent) !== canonicalCreationValue(intent)) throw Error("asset_publication_original_intent");
   await checkCaller();
   signal.throwIfAborted();
  } : revalidate;
  await this.options.publisher.complete(intent.publication_task_id, check);
  const proof = await this.options.intents.load(intent.publication_task_id);
  if (!proof || proof.state !== "committed") throw Error("asset_publication_native_receipt_missing");
  // Preserve a genuine committed outcome even if cancellation arrives after the native effect.
  const retained_evidence = await this.options.store.retainNativeEvidence(intent.operation_id, proof);
  return { native_manifest_digest: proof.manifest_sha256, outcome: "committed", retained_evidence };
 }
}

const manifestBytes = (manifest: AssetVersionManifestV1) => new TextEncoder().encode(`${canonicalCreationValue(manifest)}\n`);
const byteDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function nativeAssetPayloadSpecifications(raw: AssetVersionManifestV1) {
 const manifest = assetVersionManifestSchema.parse(raw), bytes = manifestBytes(manifest);
 return [...manifest.entries.map(entry => ({ relative_path: entry.path, sha256: entry.digest, byte_count: entry.byte_count })), { relative_path: "asset-manifest.v1.json", sha256: byteDigest(bytes), byte_count: bytes.byteLength }]
  .sort((left, right) => left.relative_path < right.relative_path ? -1 : left.relative_path > right.relative_path ? 1 : 0).map((entry, index) => ({ ...entry, index }));
}
export function nativeAssetPayloadDigest(manifest: AssetVersionManifestV1): string {
 return canonicalNativeManifestSha256(nativeAssetPayloadSpecifications(manifest));
}
/** Prepare a new native output identity from admitted original bytes, never append to the source. */
export class NativeAssetPublicationPayload {
 constructor(private readonly options: {
  artifacts: ArtifactStore; workspaces: Pick<TaskWorkspaceStore, "load" | "create">; clock: Pick<Clock, "now">;
  source: { withStream?<T>(intent:AssetPublicationIntentV1,entry:AssetVersionEntryV1,operation:(reader:import("@onepix/application").ProductionMediaReaderV1&{size:number;sha256:string})=>Promise<T>,signal:AbortSignal):Promise<T>; read(intent: AssetPublicationIntentV1, entry: AssetVersionEntryV1, signal: AbortSignal): Promise<Uint8Array> };
  revalidate(intent: AssetPublicationIntentV1, signal: AbortSignal): Promise<void>;
 }) {}
 async prepare(intent: AssetPublicationIntentV1, signal: AbortSignal) {
  const specs = nativeAssetPayloadSpecifications(intent.manifest);
  if (specs.reduce((sum, item) => sum + item.byte_count, 0) > NATIVE_FS_GUARD_MAX_PUBLICATION_BYTES || nativeAssetPayloadDigest(intent.manifest) !== intent.payload_digest) throw Error("asset_publication_payload_changed");
  const admit = async () => { signal.throwIfAborted(); await this.options.revalidate(intent, signal); signal.throwIfAborted(); };
  await admit();
  const scope = intent.root_binding.scope;
  const prior = await this.options.workspaces.load(intent.publication_task_id);
  if (prior && (prior.output_policy !== scope.kind || prior.project_id !== (scope.kind === "project" ? scope.project_id : undefined))) throw Error("asset_publication_workspace_mismatch");
  if (!prior) { const at = this.options.clock.now().toISOString(); await this.options.workspaces.create(taskWorkspaceRecordSchema.parse({ schema_version: 1, task_id: intent.publication_task_id, output_policy: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}), display_title: intent.manifest.name.replace(/[\u0000-\u001f\u007f]/gu, " ").trim() || "Asset", created_at: at, updated_at: at })); }
  const observations = [];
  for (const entry of intent.manifest.entries) {
   await admit();
   // Bounded media already has an authenticated byte-reader path. Avoid
   // repeating the full host action admission for every 64 KiB of a small image.
   // Larger media keeps the bounded streaming path and its per-chunk admission.
   if(entry.byte_count>16*1024*1024&&entry.metadata.kind!=="json"&&this.options.source.withStream&&this.options.artifacts.putStream){
    await this.options.source.withStream(intent,entry,async reader=>{
     if(reader.size!==entry.byte_count||reader.sha256!==entry.digest)throw Error("asset_publication_source_changed");
     async function* chunks(){let position=0;while(position<entry.byte_count){signal.throwIfAborted();const bytes=new Uint8Array(Math.min(65536,entry.byte_count-position));const {bytesRead}=await reader.read(bytes,0,bytes.length,position);if(!bytesRead)throw Error("asset_source_truncated");position+=bytesRead;yield bytes.subarray(0,bytesRead);}await reader.verify();}
     return this.options.artifacts.putStream!({task_id:intent.publication_task_id,path:entry.path,kind:entry.metadata.kind,size:entry.byte_count,sha256:entry.digest,chunks:chunks(),admit});
    },signal);
   }else{
    if(entry.byte_count>16*1024*1024)throw Error("asset_stream_required");
    const bytes=await this.options.source.read(intent,entry,signal);
    if(bytes.byteLength!==entry.byte_count||byteDigest(bytes)!==entry.digest)throw Error("asset_publication_source_changed");
    await this.options.artifacts.put({task_id:intent.publication_task_id,path:entry.path,kind:entry.metadata.kind,bytes,admit});
   }
   observations.push({ id: entry.id, path: entry.path, digest: entry.digest, byte_count: entry.byte_count, media_type: entry.media_type });
  }
  await this.options.artifacts.put({ task_id: intent.publication_task_id, path: "asset-manifest.v1.json", kind: "manifest", bytes: manifestBytes(intent.manifest), admit });
  const actual = (await this.options.artifacts.list(intent.publication_task_id)).map(record => ({ relative_path: record.path, sha256: record.sha256, byte_count: record.size })).sort((a, b) => a.relative_path < b.relative_path ? -1 : a.relative_path > b.relative_path ? 1 : 0).map((entry, index) => ({ ...entry, index }));
  if (canonicalCreationValue(actual) !== canonicalCreationValue(specs)) throw Error("asset_publication_payload_changed");
  await admit(); return { digest: canonicalNativeManifestSha256(actual), entries: observations };
 }
}

/** New publication tasks are owned by their immutable asset intent plus current host admission. */
export class AssetPublicationWorkspaceOwner {
 constructor(private readonly options: { store: FileAssetPublicationStore; workspaces: Pick<TaskWorkspaceStore, "load">; verify(intent: AssetPublicationIntentV1): Promise<void> }) {}
 async resolve(taskId: string): Promise<WorkspacePublicationOwner | undefined> {
  const state = await this.options.store.loadByTask(taskId); if (!state) return undefined;
  await this.options.verify(state.intent);
  const workspace = taskWorkspaceRecordSchema.parse(await this.options.workspaces.load(taskId)), binding = state.intent.root_binding;
  if (workspace.task_id !== taskId || workspace.output_policy !== binding.scope.kind || workspace.project_id !== (binding.scope.kind === "project" ? binding.scope.project_id : undefined)) throw Error("asset_publication_workspace_mismatch");
  return { output_owner_task_id: taskId, workspace, expected_root_identity: binding.identity, expected_root_revision: binding.revision };
 }
}
