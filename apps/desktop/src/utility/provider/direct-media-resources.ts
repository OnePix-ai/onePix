import { createHash } from "node:crypto";
import { isProxy as nodeIsProxy } from "node:util/types";

import {
  directMediaResourceResolutionRequestSchema,
  type DirectMediaResourceResolver,
  type DirectMediaResourceResolutionRequest,
  type DirectMediaResolvedResource,
} from "@onepix/provider-adapters";
import {
  MAX_PROVIDER_MEDIA_IMAGE_BYTES,
  MAX_PROVIDER_MEDIA_VIDEO_BYTES,
} from "@onepix/provider-adapters/node";
import {
  isAuthenticDirectMediaUploadGrantIssuer,
  type DirectMediaUploadGrantIssuer,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";
import {
  generationResourceRefSchema,
  type GenerationResourceRef,
} from "@onepix/model-ports";

const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const GRANT_CHUNK_BYTES = 64 * 1024;
const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const reflectApply = Reflect.apply;
const uint8ArrayFill = Uint8Array.prototype.fill;
const isProxy = nodeIsProxy;

export interface UtilityDirectMediaTaskResourceResolution {
  readonly bytes: Uint8Array;
  readonly displayName: string;
  readonly mediaType: string;
  readonly reference: GenerationResourceRef;
  readonly size: number;
}

export interface UtilityDirectMediaTaskResourceStore {
  resolve(
    reference: GenerationResourceRef,
    signal: AbortSignal,
  ): Promise<UtilityDirectMediaTaskResourceResolution>;
}

export interface UtilityDirectMediaResourceResolverOptions {
  readonly grantIssuer: DirectMediaUploadGrantIssuer;
  readonly store: UtilityDirectMediaTaskResourceStore;
}

export function createUtilityDirectMediaResourceResolver(
  options: UtilityDirectMediaResourceResolverOptions,
): DirectMediaResourceResolver {
  const dependencies = snapshotOptions(options);
  return Object.freeze({
    async resolve(
      input: DirectMediaResourceResolutionRequest,
      signal: AbortSignal,
    ): Promise<DirectMediaResolvedResource> {
      try {
        assertLiveSignal(signal);
        const request = snapshotRequest(input);
        const resolution = await awaitAbortable(
          reflectApply(dependencies.resolve, dependencies.store, [request.resource, signal]),
          signal,
        );
        assertLiveSignal(signal);
        const verified = verifyResolution(resolution, request);
        const bytes = new Uint8Array(verified.bytes);
        let grantOwnsBytes = false;
        try {
          if (digest(bytes) !== request.resource.digest) throw new TypeError("digest mismatch");
          assertLiveSignal(signal);
          const grant = reflectApply(dependencies.issue, dependencies.grantIssuer, [{
            byte_length: bytes.byteLength,
            content_type: verified.contentType,
            filename: verified.filename,
            kind: request.expected_kind,
            // The private source is retained as the repeatable grant's non-temporary owner.
            open: (openSignal: AbortSignal) => openVerifiedBytes(bytes, openSignal),
          }]);
          grantOwnsBytes = true;
          return Object.freeze({
            content_type: verified.contentType,
            filename: verified.filename,
            grant,
            size: bytes.byteLength,
          });
        } finally {
          if (!grantOwnsBytes) zeroOwnedBytes(bytes);
        }
      } catch (error) {
        if (signal instanceof AbortSignal && signal.aborted) throw abortReason(signal);
        throw invalidResolution();
      }
    },
  });
}

function snapshotOptions(
  value: UtilityDirectMediaResourceResolverOptions,
): Readonly<{
  readonly grantIssuer: DirectMediaUploadGrantIssuer;
  readonly issue: DirectMediaUploadGrantIssuer["issue"];
  readonly resolve: UtilityDirectMediaTaskResourceStore["resolve"];
  readonly store: UtilityDirectMediaTaskResourceStore;
}> {
  const record = snapshotExactDataRecord(value, ["grantIssuer", "store"]);
  const store = record.store;
  const grantIssuer = record.grantIssuer;
  const storeRecord = isObject(store)
    ? snapshotExactDataRecord(store, ["resolve"])
    : undefined;
  const issue = isAuthenticDirectMediaUploadGrantIssuer(grantIssuer)
    ? grantIssuer.issue
    : undefined;
  if (
    storeRecord === undefined ||
    typeof storeRecord.resolve !== "function" ||
    issue === undefined
  ) {
    throw new TypeError("Direct media resource resolver dependencies are invalid");
  }
  return Object.freeze({
    grantIssuer: grantIssuer as DirectMediaUploadGrantIssuer,
    issue,
    resolve: storeRecord.resolve as UtilityDirectMediaTaskResourceStore["resolve"],
    store: store as UtilityDirectMediaTaskResourceStore,
  });
}

function snapshotRequest(value: unknown): DirectMediaResourceResolutionRequest {
  const record = snapshotExactDataRecord(value, ["expected_kind", "resource", "task_id"]);
  const resource = snapshotExactDataRecord(record.resource, ["digest", "id", "schema_version", "task_id"]);
  return directMediaResourceResolutionRequestSchema.parse(Object.freeze({
    expected_kind: record.expected_kind,
    resource: Object.freeze({
      digest: resource.digest,
      id: resource.id,
      schema_version: resource.schema_version,
      task_id: resource.task_id,
    }),
    task_id: record.task_id,
  }));
}

function verifyResolution(
  value: unknown,
  request: DirectMediaResourceResolutionRequest,
): {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly filename: string;
} {
  const record = snapshotExactDataRecord(value, [
    "bytes",
    "displayName",
    "mediaType",
    "reference",
    "size",
  ]);
  const returnedReference = generationResourceRefSchema.parse(snapshotReference(record.reference));
  const expectedReference = generationResourceRefSchema.parse(request.resource);
  const contentType = strictMimeEssence(record.mediaType);
  const maxBytes = request.expected_kind === "image"
    ? MAX_PROVIDER_MEDIA_IMAGE_BYTES
    : MAX_PROVIDER_MEDIA_VIDEO_BYTES;
  if (
    returnedReference.id !== expectedReference.id ||
    returnedReference.digest !== expectedReference.digest ||
    returnedReference.schema_version !== expectedReference.schema_version ||
    returnedReference.task_id !== request.task_id ||
    !isOwnedUint8Array(record.bytes) ||
    !Number.isSafeInteger(record.size) ||
    (record.size as number) <= 0 ||
    (record.size as number) > maxBytes ||
    record.bytes.byteLength !== record.size ||
    typeof record.displayName !== "string" ||
    !SAFE_FILENAME.test(record.displayName) ||
    contentType === undefined ||
    !mimeMatchesKind(contentType, request.expected_kind)
  ) {
    throw new TypeError("invalid resource");
  }
  return Object.freeze({
    bytes: record.bytes,
    contentType,
    filename: record.displayName,
  });
}

function snapshotReference(value: unknown): Readonly<Record<string, unknown>> {
  const record = snapshotExactDataRecord(value, ["digest", "id", "schema_version", "task_id"]);
  return Object.freeze({
    digest: record.digest,
    id: record.id,
    schema_version: record.schema_version,
    task_id: record.task_id,
  });
}

function snapshotExactDataRecord(
  value: unknown,
  expectedKeys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (!isObject(value) || isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Expected a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== expectedKeys.length) throw new TypeError("Unexpected properties");
  const result: Record<string, unknown> = {};
  for (const key of expectedKeys) {
    const descriptor = descriptors[key];
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      typeof descriptor.get === "function" ||
      typeof descriptor.set === "function"
    ) {
      throw new TypeError("Expected own data properties");
    }
    result[key] = descriptor.value;
  }
  return Object.freeze(result);
}

function isOwnedUint8Array(value: unknown): value is Uint8Array {
  return !isProxy(value) && value instanceof Uint8Array && Object.getPrototypeOf(value) === Uint8Array.prototype;
}

function zeroOwnedBytes(bytes: Uint8Array): void {
  reflectApply(uint8ArrayFill, bytes, [0]);
}

function strictMimeEssence(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length < 3 || value.length > 127) return undefined;
  if (value !== value.toLowerCase() || /[\u0000-\u001f\u007f\s;]/u.test(value)) return undefined;
  const slash = value.indexOf("/");
  if (slash < 1 || slash !== value.lastIndexOf("/") || slash === value.length - 1) return undefined;
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(value) ? value : undefined;
}

function mimeMatchesKind(contentType: string, kind: "image" | "video"): boolean {
  return kind === "image" ? IMAGE_MIME_TYPES.has(contentType) : VIDEO_MIME_TYPES.has(contentType);
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function openVerifiedBytes(bytes: Uint8Array, signal: AbortSignal): AsyncIterable<Uint8Array> {
  return (async function* () {
    assertLiveSignal(signal);
    for (let offset = 0; offset < bytes.byteLength; offset += GRANT_CHUNK_BYTES) {
      assertLiveSignal(signal);
      yield new Uint8Array(bytes.subarray(offset, Math.min(offset + GRANT_CHUNK_BYTES, bytes.byteLength)));
    }
  })();
}

function awaitAbortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  assertLiveSignal(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => undefined);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(abortReason(signal));
        else resolve(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? abortReason(signal) : invalidResolution());
      },
    );
  });
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function assertLiveSignal(signal: AbortSignal): void {
  if (!(signal instanceof AbortSignal) || signal.aborted) throw abortReason(signal);
}

function abortReason(signal: unknown): unknown {
  return signal instanceof AbortSignal && signal.reason !== undefined
    ? signal.reason
    : new DOMException("The operation was aborted", "AbortError");
}

function invalidResolution(): TypeError {
  return new TypeError("Direct media resource resolution is invalid");
}
