import { extname } from "node:path";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { happyWanLocalMedia, type ArtifactRecord } from "@onepix/domain";
import type { GenerationResourceRef } from "@onepix/model-ports";
import type { FsArtifactStore, TaskResourceStore } from "@onepix/persistence";
import { directMediaResourceResolutionRequestSchema, type DirectMediaResourceResolver } from "@onepix/provider-adapters";
import { generationArtifactMediaType } from "../asset-based/generation-media-store.js";
import type { StandardArtifactManifestRegistry } from "../standard/media-service.js";
import type { UtilityDirectMediaResourceResolverOptions } from "./direct-media-resources.js";

type Snapshot = Awaited<ReturnType<TaskResourceStore["snapshotStream"]>>;
type Capture = (ref: GenerationResourceRef, signal: AbortSignal) => Promise<Snapshot>;
const extensions: Readonly<Record<string, string>> = {
  "video/quicktime": "mov",
  "image/jpeg": "jpg",
  "audio/mpeg": "mp3",
  "audio/x-wav": "wav",
};

export function createVerifiedMediaUploadResolver(
  capture: Capture,
  issuer: UtilityDirectMediaResourceResolverOptions["grantIssuer"],
  purpose: "happywan" | "video-upload" = "happywan",
): NonNullable<DirectMediaResourceResolver["resolveHappyWan"]> {
  return async (input, signal) => {
    const { resource, expected_kind: kind } = directMediaResourceResolutionRequestSchema.parse(input);
    if (purpose === "video-upload" && kind !== "video") throw new TypeError("Expected a video upload");
    signal.throwIfAborted();
    const source = await capture(resource, signal);
    const { maxBytes, mediaTypes } = happyWanLocalMedia[kind];
    if (("kind" in resource && resource.kind !== kind) || source.sha256 !== resource.digest ||
        !Number.isSafeInteger(source.size) || source.size <= 0 || source.size > maxBytes ||
        (!(mediaTypes as readonly string[]).includes(source.mediaType) &&
          !(purpose === "video-upload" && source.mediaType === "video/webm"))) throw new TypeError("Invalid source media");
    const ext = extensions[source.mediaType] ?? source.mediaType.split("/")[1];
    const filename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(source.displayName)
      ? source.displayName : `${kind}-${source.sha256}.${ext}`;
    const grant = issuer.issue({
      kind,
      filename,
      byte_length: source.size,
      content_type: source.mediaType,
      async *open(openSignal) {
        openSignal.throwIfAborted();
        const current = await capture(resource, openSignal);
        if (current.sha256 !== source.sha256 || current.size !== source.size || current.mediaType !== source.mediaType) {
          throw new TypeError("HappyWan input changed");
        }
        yield* current.chunks;
      },
    });
    return { grant, filename, size: source.size, content_type: source.mediaType };
  };
}

export async function captureTaskUploadMedia(
  ref: GenerationResourceRef,
  signal: AbortSignal,
  resources: Pick<TaskResourceStore, "snapshotStream">,
  artifacts: Pick<FsArtifactStore, "withVerifiedSource">,
  manifest: Pick<StandardArtifactManifestRegistry, "resolve">,
): Promise<Snapshot> {
  if (!("kind" in ref)) return resources.snapshotStream(ref, signal);
  const record = manifest.resolve(ref);
  if (!record || record.kind !== ref.kind || record.sha256 !== ref.digest || record.task_id !== ref.task_id) throw new TypeError("Unknown task artifact");
  const extension = extname(record.path).toLowerCase();
  return {
    size: record.size,
    sha256: record.sha256,
    displayName: ref.id + extension,
    mediaType: generationArtifactMediaType(extension, ref.kind),
    chunks: artifactChunks(record, artifacts, signal),
  };
}

async function* artifactChunks(
  record: ArtifactRecord,
  store: Pick<FsArtifactStore, "withVerifiedSource">,
  signal: AbortSignal,
) {
  const channel = new PassThrough();
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const producer = store.withVerifiedSource(record, async reader => {
    async function* chunks() {
      for (let offset = 0; offset < record.size;) {
        active.throwIfAborted();
        const bytes = new Uint8Array(Math.min(64 * 1024, record.size - offset));
        const { bytesRead } = await reader.read(bytes, 0, bytes.byteLength, offset);
        if (bytesRead < 1 || bytesRead > bytes.length) throw new TypeError("Invalid artifact read");
        offset += bytesRead;
        yield bytes.subarray(0, bytesRead);
      }
    }
    await pipeline(chunks(), channel, { signal: active, end: false });
  }, active).then(
    () => { channel.end(); },
    (error: Error) => { channel.destroy(error); },
  );
  try {
    for await (const chunk of channel) yield new Uint8Array(chunk as Buffer);
  } finally {
    stop.abort();
    channel.destroy();
    await producer;
  }
}
