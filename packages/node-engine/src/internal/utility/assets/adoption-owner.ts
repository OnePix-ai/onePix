import { createHash } from "node:crypto";
import { artifactRefSchema, type AssetVersionEntryV1, type AssetVersionRefV1, type AssetAdoptionReceiptV1, type AssetPublicationV1 } from "@onepix/domain";
import { canonicalCreationValue, assetAdoptionAdmissionSchema, type AssetAdoptionAdmissionV1, type AssetAdoptionRequestV1, type ArtifactStore } from "@onepix/application";
import type { TaskResourceStore } from "@onepix/persistence";
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export class DualScopeAssetAdoptionAuthority {
 constructor(private readonly ports: {
  source: { authorize(version: AssetVersionRefV1, signal: AbortSignal): Promise<{ version: AssetVersionRefV1; root_binding: AssetPublicationV1["root_binding"]; authorization_digest: string }> };
  target: { authorize(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<{ target_task_id: string; target_work: AssetAdoptionRequestV1["target_work"]; target_scope: AssetAdoptionRequestV1["target_scope"]; admission_digest: string }> };
 }) {}
 async admit(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetAdoptionAdmissionV1> {
  signal.throwIfAborted(); const source = await this.ports.source.authorize(request.version, signal), target = await this.ports.target.authorize(request, signal); signal.throwIfAborted();
  if (hash(source.version) !== hash(request.version) || target.target_task_id !== request.target_task_id || hash(target.target_work) !== hash(request.target_work) || hash(target.target_scope) !== hash(request.target_scope)) throw Error("asset_adoption_scope_denied");
  return assetAdoptionAdmissionSchema.parse({ schema_version: 1, request, request_digest: hash(request), source_authorization_digest: source.authorization_digest, target_admission_digest: target.admission_digest, source_root: source.root_binding });
 }
 async revalidate(admission: AssetAdoptionAdmissionV1, signal: AbortSignal): Promise<void> {
  if (hash(await this.admit(admission.request, signal)) !== hash(admission)) throw Error("asset_adoption_authority_changed");
 }
}
export class NativeAssetAdoptionMaterializer {
 constructor(private readonly options: { resources: Pick<TaskResourceStore, "putJson" | "resolve">; artifacts: ArtifactStore; revalidate(admission: AssetAdoptionAdmissionV1, signal: AbortSignal): Promise<void> }) {}
 preflight(_admission: AssetAdoptionAdmissionV1, entries: readonly AssetVersionEntryV1[]): void {
  if (entries.some(entry => entry.metadata.kind === "document")) throw Error("asset_media_route_unavailable");
 }
 async write(admission: AssetAdoptionAdmissionV1, entry: AssetVersionEntryV1, bytes: Uint8Array, signal: AbortSignal) {
  const admit = async () => { signal.throwIfAborted(); await this.options.revalidate(admission, signal); signal.throwIfAborted(); };
  await admit(); const taskId = admission.request.target_task_id;
  if (entry.metadata.kind === "json") return this.options.resources.putJson(taskId, JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), signal, admit);
  if (entry.metadata.kind === "document") throw Error("asset_media_route_unavailable");
  const extension = entry.media_type === "image/jpeg" ? "jpg" : entry.media_type === "audio/mpeg" ? "mp3" : entry.media_type === "audio/mp4" ? "m4a" : entry.media_type.split("/")[1]!;
  const path = `asset-adoptions/${admission.request.id}/${entry.id}.${extension}`;
  const record = await this.options.artifacts.put({ task_id: taskId, path, kind: entry.metadata.kind, bytes, admit });
  return artifactRefSchema.parse({ schema_version: 1, task_id: taskId, kind: entry.metadata.kind, digest: record.sha256, id: `art_${hash({ adoption: admission.request.id, entry: entry.id, taskId }).slice(0,26)}` });
 }
 async verify(admission: AssetAdoptionAdmissionV1, entry: AssetAdoptionReceiptV1["entries"][number], signal: AbortSignal): Promise<void> {
  signal.throwIfAborted(); if (entry.target.task_id !== admission.request.target_task_id) throw Error("asset_adoption_target_mismatch");
  const target = entry.target;
  if (!("kind" in target)) { await this.options.resources.resolve(target, signal); return; }
  if (target.id !== `art_${hash({ adoption: admission.request.id, entry: entry.entry_id, taskId: admission.request.target_task_id }).slice(0,26)}`) throw Error("asset_adoption_target_mismatch");
  const record = (await this.options.artifacts.list(target.task_id)).find(item => item.path.startsWith(`asset-adoptions/${admission.request.id}/${entry.entry_id}.`) && item.sha256 === target.digest && item.kind === target.kind);
  if (!record) throw Error("asset_adoption_target_missing");
  const bytes = await this.options.artifacts.get(entry.target.task_id, record.path);
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== entry.target.digest) throw Error("asset_adoption_target_changed");
 }
}
