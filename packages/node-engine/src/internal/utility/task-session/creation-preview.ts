import { createHash, randomBytes } from "node:crypto";
import type { ArtifactStore } from "@onepix/application";
import { previewMediaExtensions, previewRefSchema, videoTypeFromSignature, type ArtifactRef } from "@onepix/domain";
type PreviewMediaType = keyof typeof previewMediaExtensions;
export function creationPreviewMediaType(kind: ArtifactRef["kind"], bytes: Buffer): PreviewMediaType | undefined {
  const riff = bytes.toString("ascii", 0, 4) === "RIFF";
  const ftyp = bytes.toString("ascii", 4, 8) === "ftyp";
  if (kind === "image") {
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
    if (bytes[0] === 255 && bytes[1] === 216) return "image/jpeg";
    if (riff && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    return undefined;
  }
  if (kind === "video") return videoTypeFromSignature(bytes);
  if (riff && bytes.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (ftyp) return "audio/mp4";
  if (bytes.toString("ascii", 0, 3) === "ID3" || bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224) return "audio/mpeg";
  return undefined;
}

/** A copy of verified immutable bytes; never a renderer-supplied path or URL. */
export async function materializeCreationPreview(dependencies: {
  artifacts: ArtifactStore;
  clock: {
    now(): Date;
  };
  verifyOwner(ref: ArtifactRef): Promise<void>;
}, ref: ArtifactRef) {
  await dependencies.verifyOwner(ref);
  const records = await dependencies.artifacts.list(ref.task_id);
  const record = records.find(item => item.task_id === ref.task_id && item.kind === ref.kind && item.sha256 === ref.digest);
  if (!record || record.size > 128 * 1024 * 1024) throw Error("creation_preview_unavailable");
  const bytes = await dependencies.artifacts.get(ref.task_id, record.path);
  if (!bytes || bytes.byteLength !== record.size || createHash("sha256").update(bytes).digest("hex") !== ref.digest) {
    throw Error("creation_preview_digest_mismatch");
  }
  const type = creationPreviewMediaType(ref.kind, Buffer.from(bytes));
  if (!type) throw Error("creation_preview_format_unavailable");
  await dependencies.artifacts.put({
    task_id: ref.task_id,
    kind: "preview",
    path: `previews/${ref.digest}.${previewMediaExtensions[type]}`,
    bytes
  });
  return previewRefSchema.parse({
    schema_version: 1,
    task_id: ref.task_id,
    digest: ref.digest,
    id: `preview_${randomBytes(13).toString("hex")}`,
    media_type: type,
    expires_at: new Date(dependencies.clock.now().getTime() + 300_000).toISOString()
  });
}
