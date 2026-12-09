import { isProxy as nodeIsProxy } from "node:util/types";
import { happyWanLocalMedia, videoGenerationMediaUrlSchema } from "@onepix/domain";

import type {
  GenerationResourceRef,
  GenerationTaskId,
  StrictJsonRecord,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderSemaphoreClock } from "../core/semaphore.js";
import {
  MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
} from "../node/media-http-transport.js";
import { snapshotExactOwnDataRecord } from "../node/untrusted-snapshot.js";
import type {
  DirectMediaResolvedResource,
  DirectMediaResourceResolver,
  TemporaryVideoUpload,
} from "./materialization.js";

export interface DirectMediaDataUrlInput {
  readonly expected_kind: "audio" | "image" | "video";
  readonly resource: GenerationResourceRef;
}

export interface PrepareDirectMediaDataUrlsInput {
  readonly build_json: (dataUrls: readonly string[]) => StrictJsonRecord;
  readonly clock: ProviderSemaphoreClock;
  readonly deadline_at_ms: number;
  readonly inputs: readonly DirectMediaDataUrlInput[];
  readonly max_decoded_bytes?: number;
  readonly max_total_decoded_bytes?: number;
  readonly resources: DirectMediaResourceResolver;
  readonly uploadTemporaryVideo?: TemporaryVideoUpload;
  readonly signal: AbortSignal;
  readonly task_id: GenerationTaskId;
}

interface PreparedResolvedResource {
  readonly content_type: string;
  readonly filename: string;
  readonly open: DirectMediaResolvedResource["grant"]["open"];
  readonly size: number;
}

const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const isProxy = nodeIsProxy;
const reflectApply = Reflect.apply;
const uint8ArrayFill = Uint8Array.prototype.fill;

export class DirectMediaDataUrlStopError extends Error {
  readonly reason: "cancel" | "timeout";

  constructor(reason: "cancel" | "timeout") {
    super("Direct media data URL operation stopped");
    this.reason = reason;
  }
}

export async function prepareDirectMediaDataUrls(
  input: PrepareDirectMediaDataUrlsInput,
): Promise<readonly string[]> {
  const maxDecodedBytes = maxDecodedBytesFor(input.max_decoded_bytes);
  const maxTotalDecodedBytes = input.max_total_decoded_bytes === undefined
    ? Infinity
    : maxDecodedBytesFor(input.max_total_decoded_bytes);
  const resolved: Array<{ media: PreparedResolvedResource; video?: DirectMediaResolvedResource; hosted: boolean }> = [];
  let totalDecodedBytes = 0;
  const baseBytes = Buffer.byteLength(canonicalProviderJson(input.build_json(input.inputs.map(() => ""))));
  let requiredInlineBytes = baseBytes;
  const inlineBytes = (media: PreparedResolvedResource) =>
    "data:;base64,".length + media.content_type.length + 4 * Math.ceil(media.size / 3);
  for (const item of input.inputs) {
    throwIfStopped(input);
    const hostable = item.expected_kind === "video" && input.uploadTemporaryVideo !== undefined;
    const resolve = hostable && input.resources.resolveVideoUpload ? input.resources.resolveVideoUpload : input.resources.resolve;
    const resource = await withStop(input, (signal) => resolve.call(input.resources, {
      expected_kind: item.expected_kind,
      resource: item.resource,
      task_id: input.task_id,
    }, signal));
    const prepared = snapshotResolvedResource(resource);
    if (!matchesResolvedResource(item.expected_kind, prepared, hostable ? happyWanLocalMedia.video.maxBytes : maxDecodedBytes)) {
      throw new TypeError();
    }
    totalDecodedBytes += prepared.size;
    if (totalDecodedBytes > maxTotalDecodedBytes) throw new TypeError();
    if (!hostable) {
      requiredInlineBytes += inlineBytes(prepared);
      if (requiredInlineBytes > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError("Media exceeds request size");
    }
    resolved.push({ media: prepared, ...(hostable && { video: resource }), hosted: prepared.size > maxDecodedBytes });
  }

  // Keep small videos inline. If several otherwise valid inputs exceed the JSON
  // budget, hosting the largest remaining videos minimizes public uploads.
  let estimatedBytes = baseBytes;
  const linkBudget = 256;
  for (const entry of resolved) estimatedBytes += entry.hosted ? linkBudget : inlineBytes(entry.media);
  for (const entry of resolved.filter(entry => entry.video && !entry.hosted).sort((a, b) => b.media.size - a.media.size)) {
    if (estimatedBytes <= MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) break;
    entry.hosted = true;
    estimatedBytes += linkBudget - inlineBytes(entry.media);
  }
  if (estimatedBytes > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError("Media exceeds request size");

  const dataUrls: string[] = [];
  const hostedInputs: DirectMediaResolvedResource[] = [];
  const hostedIndices: number[] = [];
  for (const { media: resource, video, hosted } of resolved) {
    if (hosted && video) {
      hostedIndices.push(dataUrls.length);
      hostedInputs.push(video);
      dataUrls.push("");
      continue;
    }
    const bytes = await readGrant(resource, input);
    try {
      const encoded = Buffer.from(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      ).toString("base64");
      dataUrls.push(`data:${resource.content_type};base64,${encoded}`);
    } finally {
      zeroOwnedBytes(bytes);
    }
  }
  if (hostedInputs.length > 0) {
    const upload = input.uploadTemporaryVideo;
    if (!upload) throw new TypeError("Missing temporary video uploader");
    const urls = await withStop(input, signal => upload(hostedInputs, signal));
    if (urls.length !== hostedInputs.length) throw new TypeError("Incomplete temporary video upload");
    for (const [i, index] of hostedIndices.entries()) {
      const url = urls[i];
      if (!url?.startsWith("https://") || !videoGenerationMediaUrlSchema.safeParse(url).success) {
        throw new TypeError("Invalid temporary video URL");
      }
      dataUrls[index] = url;
    }
  }
  assertFinalJsonBudget(input.build_json, dataUrls);
  return Object.freeze(dataUrls);
}

function matchesResolvedResource(
  kind: "audio" | "image" | "video",
  resource: PreparedResolvedResource,
  maxDecodedBytes: number,
): boolean {
  return Number.isSafeInteger(resource.size) &&
    resource.size > 0 &&
    resource.size <= maxDecodedBytes &&
    (kind === "audio"
      ? AUDIO_MIME_TYPES.has(resource.content_type)
      : kind === "image"
        ? IMAGE_MIME_TYPES.has(resource.content_type)
        : VIDEO_MIME_TYPES.has(resource.content_type));
}

function snapshotResolvedResource(
  value: DirectMediaResolvedResource,
): PreparedResolvedResource {
  const resource = snapshotExactOwnDataRecord(value, [
    "content_type",
    "filename",
    "grant",
    "size",
  ]);
  const contentType = resource.content_type;
  const filename = resource.filename;
  const grant = resource.grant;
  const size = resource.size;
  if (grant === null || typeof grant !== "object" || isProxy(grant)) throw new TypeError();
  const grantByteLength = ownDataValue(grant, "byte_length");
  const grantContentType = ownDataValue(grant, "content_type");
  const grantFilename = ownDataValue(grant, "filename");
  const grantOpen = ownDataValue(grant, "open");
  if (
    typeof contentType !== "string" ||
    typeof filename !== "string" ||
    !Number.isSafeInteger(size) ||
    size !== grantByteLength ||
    contentType !== grantContentType ||
    filename !== grantFilename ||
    typeof grantOpen !== "function"
  ) throw new TypeError();
  return Object.freeze({
    content_type: contentType,
    filename,
    open(signal: AbortSignal) {
      return reflectApply(grantOpen, grant, [signal]) as AsyncIterable<Uint8Array>;
    },
    size: size as number,
  });
}

function ownDataValue(value: object, name: string): unknown {
  const descriptor = getOwnPropertyDescriptor(value, name);
  if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
    throw new TypeError();
  }
  return descriptor.value;
}

function maxDecodedBytesFor(value: number | undefined): number {
  if (value === undefined) return MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES
  ) throw new TypeError();
  return value;
}

function assertFinalJsonBudget(
  buildJson: PrepareDirectMediaDataUrlsInput["build_json"],
  dataUrls: readonly string[],
): void {
  const encoded = new TextEncoder().encode(canonicalProviderJson(buildJson(dataUrls)));
  try {
    if (encoded.byteLength > MAX_PROVIDER_MEDIA_JSON_BODY_BYTES) throw new TypeError();
  } finally {
    zeroOwnedBytes(encoded);
  }
}

async function readGrant(
  resource: PreparedResolvedResource,
  input: PrepareDirectMediaDataUrlsInput,
): Promise<Uint8Array> {
  const scope = createStopScope(input);
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let completed = false;
  let handedOff = false;
  const chunks: Uint8Array[] = [];
  let bytes: Uint8Array | undefined;
  let total = 0;
  try {
    const iterable = await raceWithStop(scope, () => resource.open(scope.signal));
    iterator = await raceWithStop(scope, () => iterable[Symbol.asyncIterator]());
    if (iterator === null || typeof iterator !== "object" || typeof iterator.next !== "function") throw new TypeError();
    for (;;) {
      const next = await raceWithStop(scope, () => iterator!.next());
      if (next === null || typeof next !== "object" || typeof next.done !== "boolean") throw new TypeError();
      if (next.done) {
        completed = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) throw new TypeError();
      total += next.value.byteLength;
      if (total > resource.size) throw new TypeError();
      chunks.push(new Uint8Array(next.value));
    }
    if (total !== resource.size) throw new TypeError();
    bytes = new Uint8Array(resource.size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    handedOff = true;
    return bytes;
  } finally {
    if (!completed && iterator !== undefined) {
      try {
        const iteratorReturn = iterator.return;
        if (typeof iteratorReturn === "function") {
          void Promise.resolve().then(() => iteratorReturn.call(iterator)).catch(() => undefined);
        }
      } catch {
        // Cleanup is best effort and cannot alter the primary failure.
      }
    }
    for (let index = 0; index < chunks.length; index += 1) {
      zeroOwnedBytes(chunks[index]!);
    }
    if (!handedOff && bytes !== undefined) zeroOwnedBytes(bytes);
    scope.cleanup();
  }
}

function zeroOwnedBytes(bytes: Uint8Array): void {
  reflectApply(uint8ArrayFill, bytes, [0]);
}

async function withStop<T>(
  input: PrepareDirectMediaDataUrlsInput,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const scope = createStopScope(input);
  try {
    return await raceWithStop(scope, () => operation(scope.signal));
  } finally {
    scope.cleanup();
  }
}

function throwIfStopped(input: PrepareDirectMediaDataUrlsInput): void {
  if (input.signal.aborted) throw new DirectMediaDataUrlStopError("cancel");
  if (input.clock.now() >= input.deadline_at_ms) throw new DirectMediaDataUrlStopError("timeout");
}

function createStopScope(input: PrepareDirectMediaDataUrlsInput): {
  cleanup(): void;
  readonly signal: AbortSignal;
  readonly stop: Promise<never>;
  stopError(): DirectMediaDataUrlStopError | undefined;
} {
  const controller = new AbortController();
  let rejectStop!: (reason: DirectMediaDataUrlStopError) => void;
  const stop = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  void stop.catch(() => undefined);
  let reason: "cancel" | "timeout" | undefined;
  let stopError: DirectMediaDataUrlStopError | undefined;
  let timer: unknown;
  const finish = (next: "cancel" | "timeout") => {
    if (reason !== undefined) return;
    reason = next;
    stopError = new DirectMediaDataUrlStopError(next);
    rejectStop(stopError);
    controller.abort();
  };
  const abort = () => finish("cancel");
  input.signal.addEventListener("abort", abort, { once: true });
  const remainingMs = input.deadline_at_ms - input.clock.now();
  if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) finish("timeout");
  else {
    try {
      timer = input.clock.setTimeout(() => finish("timeout"), remainingMs);
    } catch {
      finish("timeout");
    }
  }
  if (input.signal.aborted) abort();
  return {
    signal: controller.signal,
    stop,
    stopError: () => stopError,
    cleanup() {
      input.signal.removeEventListener("abort", abort);
      if (timer !== undefined) input.clock.clearTimeout(timer);
    },
  };
}

function raceWithStop<T>(
  scope: ReturnType<typeof createStopScope>,
  operation: () => T | Promise<T>,
): Promise<T> {
  return Promise.race([
    scope.stop,
    Promise.resolve().then(() => {
      const error = scope.stopError();
      if (error !== undefined) throw error;
      return operation();
    }),
  ]);
}

const AUDIO_MIME_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/webm",
  "audio/x-wav",
]);
const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
