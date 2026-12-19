import { createHash } from "node:crypto";
import { isProxy as nodeIsProxy } from "node:util/types";

import type { ArtifactStore } from "@onepix/application";
import {
  directMediaMaterializationRequestSchema,
  assertDirectMediaInputRoute,
  directMediaResourceResolutionRequestSchema,
  DirectMediaMaterializationError,
  DirectSpeechAudioRetrievalError,
  verifyDirectMediaMaterializedResult,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializationFailureKind,
  type DirectMediaResultMaterializer,
  type DirectMediaResourceKind,
  type DirectMediaResourceResolver,
  type DirectMediaResourceResolutionRequest,
  type DirectMediaResolvedResource,
  type DirectSpeechAudioRetrieverPort,
} from "@onepix/provider-adapters";
import {
  MAX_PROVIDER_MEDIA_AUDIO_BYTES,
  MAX_PROVIDER_MEDIA_IMAGE_BYTES,
  MAX_PROVIDER_MEDIA_VIDEO_BYTES,
} from "@onepix/provider-adapters/node";
import {
  createProviderMediaHttpBoundary,
  isAuthenticDirectMediaUploadGrantIssuer,
  type DirectMediaUploadGrantIssuer,
  type WaveSpeedUploadAuthority,
} from "@onepix/provider-adapters/node/utility-media-http-boundary";
import {
  generationResourceRefSchema,
  correlationIdSchema,
  type GenerationResourceRef,
} from "@onepix/model-ports";
import { intendedArtifactSchema } from "@onepix/media";
import {
  MAX_DIRECT_MEDIA_IMAGE_BYTES,
  MAX_DIRECT_MEDIA_VIDEO_BYTES,
  DownloadExecutionError,
  VerifiedLocalMediaOutputError,
  VerifiedLocalMediaOutputMaterializer,
  type MediaProcessRunner,
  type MediaWorkspace,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";

export type { WaveSpeedUploadAuthority };

const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const UPLOAD_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/x-wav": "wav",
  "image/jpeg": "jpg",
  "video/quicktime": "mov",
};
const GRANT_CHUNK_BYTES = 64 * 1024;
const AUDIO_MIME_TYPES = new Set(["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-wav"]);
const INPUT_IMAGE_MIME_TYPES = new Set(["image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const OUTPUT_IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const reflectApply = Reflect.apply;
const uint8ArrayFill = Uint8Array.prototype.fill;
const isProxy = nodeIsProxy;
const maxImageBytes = 20 * 1024 * 1024;
const maxVideoBytes = 128 * 1024 * 1024;

export function createUtilityProviderMediaHttpBoundary(): ReturnType<
  typeof createProviderMediaHttpBoundary
> {
  return createProviderMediaHttpBoundary();
}

export interface UtilityDirectMediaResultMaterializerOptions {
  readonly artifactStore: Pick<ArtifactStore, "put">;
  readonly ids: {
    nextArtifactId(): string;
    nextCorrelationId(): string;
  };
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly supervisorFactory?: (workspaceRoot: string, runtime: VerifiedFfmpegRuntime) => MediaProcessRunner;
  readonly utilityRoot: string;
  readonly urlRetriever?: UtilityDirectMediaOutputRetriever;
  readonly workspaceFactory?: (
    utilityRoot: string,
    taskId: ReturnType<typeof intendedArtifactSchema.parse>["task_id"],
  ) => Promise<MediaWorkspace>;
}

export function selectUtilityDirectMediaResultMaterializerIds(
  source: unknown,
): UtilityDirectMediaResultMaterializerOptions["ids"] {
  if (!isObject(source) || isProxy(source)) {
    throw new TypeError("Direct media result materializer ID authority is invalid");
  }
  const nextArtifactId = snapshotMethod(source, "nextArtifactId");
  const nextCorrelationId = snapshotMethod(source, "nextCorrelationId");
  if (typeof nextArtifactId !== "function" || typeof nextCorrelationId !== "function") {
    throw new TypeError("Direct media result materializer ID authority is invalid");
  }
  return Object.freeze({
    nextArtifactId: () => Reflect.apply(nextArtifactId, source, []),
    nextCorrelationId: () => Reflect.apply(nextCorrelationId, source, []),
  });
}

export interface UtilityDirectMediaOutputRetrievalRequest {
  readonly expected_kind: "audio" | "image" | "video";
  readonly source: string;
}

export interface UtilityDirectMediaOutputRetrievalContext {
  readonly correlation_id: string;
  readonly signal: AbortSignal;
  readonly task_id: DirectMediaMaterializationRequest["task_id"];
}

export interface UtilityDirectMediaOutputRetrieval {
  readonly bytes: Uint8Array;
  readonly mime_type:
    | "audio/mpeg"
    | "image/gif"
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "video/mp4"
    | "video/quicktime"
    | "video/webm";
}

export interface UtilityDirectMediaOutputRetriever {
  retrieve(
    request: UtilityDirectMediaOutputRetrievalRequest,
    context: UtilityDirectMediaOutputRetrievalContext,
  ): Promise<UtilityDirectMediaOutputRetrieval>;
}

export function createUtilityDirectSpeechAudioRetriever(
  source: UtilityDirectMediaOutputRetriever,
): DirectSpeechAudioRetrieverPort {
  if (!isObject(source) || isProxy(source)) {
    throw new TypeError("Direct Speech audio retriever is invalid");
  }
  const retrieve = snapshotMethod(source, "retrieve");
  if (retrieve === undefined) {
    throw new TypeError("Direct Speech audio retriever is invalid");
  }
  return Object.freeze({
    async retrieve(
      input: Parameters<DirectSpeechAudioRetrieverPort["retrieve"]>[0],
      signal: Parameters<DirectSpeechAudioRetrieverPort["retrieve"]>[1],
    ) {
      const request = snapshotExactDataRecord(input, [
        "correlation_id",
        "source",
        "task_id",
      ]);
      if (
        typeof request.correlation_id !== "string" ||
        typeof request.source !== "string" ||
        typeof request.task_id !== "string" ||
        !(signal instanceof AbortSignal)
      ) {
        throw new TypeError("Direct Speech audio retrieval is invalid");
      }
      let output: unknown;
      try {
        output = await Reflect.apply(retrieve as Function, source, [
          Object.freeze({ expected_kind: "audio" as const, source: request.source }),
          Object.freeze({
            correlation_id: request.correlation_id,
            signal,
            task_id: request.task_id,
          }),
        ]);
      } catch (error) {
        if (signal.aborted) throw abortReason(signal);
        throw new DirectSpeechAudioRetrievalError(
          error instanceof DownloadExecutionError
            ? speechRetrievalFailureKind(error.diagnostic.code)
            : "input-invalid",
          safeSpeechOutputHost(request.source),
        );
      }
      const verified = verifyOutputRetrieval(output, "audio");
      return Object.freeze({
        bytes: verified.bytes,
        mime_type: "audio/mpeg" as const,
      });
    },
  });
}

function speechRetrievalFailureKind(
  code: DownloadExecutionError["diagnostic"]["code"],
): "input-invalid" | "integrity" | "policy-denied" | "timeout" {
  switch (code) {
    case "DOWNLOAD_INTEGRITY_FAILED":
      return "integrity";
    case "DOWNLOAD_POLICY_DENIED":
      return "policy-denied";
    case "MEDIA_TIMEOUT":
      return "timeout";
    default:
      return "input-invalid";
  }
}

function safeSpeechOutputHost(source: string): string | undefined {
  try {
    const hostname = new URL(source).hostname.toLowerCase();
    return hostname.length <= 253 &&
        hostname.includes(".oss-") &&
        hostname.endsWith(".aliyuncs.com") &&
        /^[a-z0-9.-]+$/u.test(hostname)
      ? hostname
      : undefined;
  } catch {
    return undefined;
  }
}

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

export function createUtilityDirectMediaTaskResourceStoreAdapter(
  source: UtilityDirectMediaTaskResourceStore,
): UtilityDirectMediaTaskResourceStore {
  if (!isObject(source) || isProxy(source)) {
    throw new TypeError("Direct media task resource store is invalid");
  }
  const resolve = snapshotMethod(source, "resolve");
  if (typeof resolve !== "function") {
    throw new TypeError("Direct media task resource store is invalid");
  }
  return Object.freeze({
    resolve(reference: GenerationResourceRef, signal: AbortSignal) {
      return reflectApply(resolve, source, [reference, signal]);
    },
  });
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
        assertDirectMediaInputRoute({expected_kind:request.expected_kind,content_type:verified.contentType,size:verified.bytes.byteLength});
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

export function createUtilityDirectMediaResultMaterializer(
  options: UtilityDirectMediaResultMaterializerOptions,
): DirectMediaResultMaterializer {
  const dependencies = snapshotMaterializerOptions(options);
  const verifier = new VerifiedLocalMediaOutputMaterializer({
    artifactStore: dependencies.artifactStore,
    resolveRuntime: dependencies.resolveRuntime,
    ...(dependencies.supervisorFactory === undefined
      ? {}
      : { supervisorFactory: dependencies.supervisorFactory }),
    utilityRoot: dependencies.utilityRoot,
    ...(dependencies.workspaceFactory === undefined
      ? {}
      : { workspaceFactory: dependencies.workspaceFactory }),
  });
  return Object.freeze({
    async materialize(input: DirectMediaMaterializationRequest, signal: AbortSignal) {
      let bytes: Uint8Array | undefined;
      let failureKind: DirectMediaMaterializationFailureKind = "input-invalid";
      try {
        assertLiveSignal(signal);
        const request = snapshotMaterializationRequest(input);
        const output = intendedArtifactSchema.parse({
          id: reflectApply(dependencies.nextArtifactId, dependencies.ids, []),
          kind: request.expected_kind,
          schema_version: 1,
          task_id: request.task_id,
        });
        const correlationId = correlationIdSchema.parse(
          reflectApply(dependencies.nextCorrelationId, dependencies.ids, []),
        );
        let expectedMime: string | undefined;
        if (request.source.kind === "base64") {
          bytes = decodeStrictBase64(request.source.data, request.expected_kind);
        } else {
          failureKind = "download-unavailable";
          if (
            dependencies.urlRetriever === undefined ||
            dependencies.retrieveUrl === undefined
          ) {
            throw new TypeError("URL output retriever is unavailable");
          }
          const retrieved = await awaitUrlRetrieval(
            Reflect.apply(
              dependencies.retrieveUrl,
              dependencies.urlRetriever,
              [
                Object.freeze({
                  expected_kind: request.expected_kind,
                  source: request.source.url,
                }),
                Object.freeze({
                  correlation_id: correlationId,
                  signal,
                  task_id: request.task_id,
                }),
              ],
            ),
            signal,
          );
          failureKind = "output-invalid";
          const verifiedRetrieval = verifyOutputRetrieval(
            retrieved,
            request.expected_kind,
          );
          bytes = verifiedRetrieval.bytes;
          expectedMime = verifiedRetrieval.mimeType;
        }
        failureKind = "verification-failed";
        const verified = await verifier.materialize({
          bytes,
          ...(expectedMime === undefined ? {} : { expectedMime }),
          output,
        }, { correlationId, signal });
        const result = verified.kind === "image"
          ? {
              artifact: verified.artifact,
              height: verified.height,
              kind: "image" as const,
              mime_type: verified.mimeType,
              task_id: request.task_id,
              width: verified.width,
            }
          : {
              artifact: verified.artifact,
              duration_seconds: verified.durationSeconds,
              height: verified.height,
              kind: "video" as const,
              mime_type: verified.mimeType,
              task_id: request.task_id,
              width: verified.width,
            };
        return verifyDirectMediaMaterializedResult(request, result);
      } catch (error) {
        if (isAbortFailure(error, signal)) throw abortReason(signal);
        if (error instanceof DirectMediaMaterializationError) throw error;
        throw new DirectMediaMaterializationError(
          error instanceof DownloadExecutionError
            ? directMediaDownloadFailureKind(error.diagnostic.code)
            : error instanceof VerifiedLocalMediaOutputError
            ? `verification-${error.kind}`
            : failureKind,
        );
      } finally {
        if (bytes !== undefined) zeroOwnedBytes(bytes);
      }
    },
  });
}

function snapshotMaterializerOptions(
  value: UtilityDirectMediaResultMaterializerOptions,
): Readonly<{
  readonly artifactStore: Pick<ArtifactStore, "put">;
  readonly ids: UtilityDirectMediaResultMaterializerOptions["ids"];
  readonly nextArtifactId: () => string;
  readonly nextCorrelationId: () => string;
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly retrieveUrl?: UtilityDirectMediaOutputRetriever["retrieve"];
  readonly supervisorFactory?: UtilityDirectMediaResultMaterializerOptions["supervisorFactory"];
  readonly utilityRoot: string;
  readonly urlRetriever?: UtilityDirectMediaOutputRetriever;
  readonly workspaceFactory?: UtilityDirectMediaResultMaterializerOptions["workspaceFactory"];
}> {
  const record = snapshotExactDataRecord(value, [
    "artifactStore",
    "ids",
    "resolveRuntime",
    "supervisorFactory",
    "utilityRoot",
    "urlRetriever",
    "workspaceFactory",
  ], ["supervisorFactory", "urlRetriever", "workspaceFactory"]);
  const ids = snapshotExactDataRecord(record.ids, ["nextArtifactId", "nextCorrelationId"]);
  if (
    !isObject(record.artifactStore) ||
    isProxy(record.artifactStore) ||
    typeof record.resolveRuntime !== "function" ||
    (record.supervisorFactory !== undefined && typeof record.supervisorFactory !== "function") ||
    (record.urlRetriever !== undefined && (!isObject(record.urlRetriever) || isProxy(record.urlRetriever))) ||
    (record.workspaceFactory !== undefined && typeof record.workspaceFactory !== "function") ||
    typeof record.utilityRoot !== "string" ||
    typeof ids.nextArtifactId !== "function" ||
    typeof ids.nextCorrelationId !== "function"
  ) {
    throw new TypeError("Direct media result materializer dependencies are invalid");
  }
  const put = snapshotMethod(record.artifactStore, "put");
  const retrieveUrl = record.urlRetriever === undefined
    ? undefined
    : snapshotMethod(record.urlRetriever, "retrieve");
  if (put === undefined) {
    throw new TypeError("Direct media result materializer dependencies are invalid");
  }
  return Object.freeze({
    artifactStore: record.artifactStore as Pick<ArtifactStore, "put">,
    ids: record.ids as UtilityDirectMediaResultMaterializerOptions["ids"],
    nextArtifactId: ids.nextArtifactId as () => string,
    nextCorrelationId: ids.nextCorrelationId as () => string,
    resolveRuntime: record.resolveRuntime as () => Promise<VerifiedFfmpegRuntime>,
    ...(retrieveUrl === undefined
      ? {}
      : {
          retrieveUrl: retrieveUrl as UtilityDirectMediaOutputRetriever["retrieve"],
          urlRetriever: record.urlRetriever as UtilityDirectMediaOutputRetriever,
        }),
    supervisorFactory: record.supervisorFactory as UtilityDirectMediaResultMaterializerOptions["supervisorFactory"],
    utilityRoot: record.utilityRoot,
    workspaceFactory: record.workspaceFactory as UtilityDirectMediaResultMaterializerOptions["workspaceFactory"],
  });
}

function verifyOutputRetrieval(
  value: unknown,
  expectedKind: "audio" | "image" | "video",
): { readonly bytes: Uint8Array; readonly mimeType: string } {
  try {
    const record = snapshotExactDataRecord(value, ["bytes", "mime_type"]);
    const mimeType = strictMimeEssence(record.mime_type);
    const maxBytes = expectedKind === "audio"
      ? MAX_PROVIDER_MEDIA_AUDIO_BYTES
      : expectedKind === "image"
      ? MAX_DIRECT_MEDIA_IMAGE_BYTES
      : MAX_DIRECT_MEDIA_VIDEO_BYTES;
    if (
      !isOwnedUint8Array(record.bytes) ||
      record.bytes.byteLength <= 0 ||
      record.bytes.byteLength > maxBytes ||
      mimeType === undefined ||
      !outputMimeMatchesKind(mimeType, expectedKind)
    ) {
      throw new TypeError("Invalid direct media output retrieval");
    }
    return Object.freeze({ bytes: record.bytes, mimeType });
  } catch (error) {
    zeroLateOutputRetrieval(value);
    throw error;
  }
}

function awaitUrlRetrieval(
  promise: Promise<UtilityDirectMediaOutputRetrieval>,
  signal: AbortSignal,
): Promise<UtilityDirectMediaOutputRetrieval> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    void Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          zeroLateOutputRetrieval(value);
          return;
        }
        settled = true;
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
}

function zeroLateOutputRetrieval(value: unknown): void {
  try {
    if (!isObject(value) || isProxy(value)) return;
    const descriptor = Object.getOwnPropertyDescriptor(value, "bytes");
    if (descriptor !== undefined && "value" in descriptor && isOwnedUint8Array(descriptor.value)) {
      zeroOwnedBytes(descriptor.value);
    }
  } catch {
    // A late untrusted result cannot replace the cancellation outcome.
  }
}

function snapshotMaterializationRequest(value: unknown): DirectMediaMaterializationRequest {
  const record = snapshotExactDataRecord(value, ["expected_kind", "source", "task_id"]);
  const kind = snapshotOwnDataValue(record.source, "kind");
  const source = kind === "base64"
    ? snapshotExactDataRecord(record.source, ["data", "kind"])
    : snapshotExactDataRecord(record.source, ["kind", "url"]);
  return directMediaMaterializationRequestSchema.parse(Object.freeze({
    expected_kind: record.expected_kind,
    source: Object.freeze(kind === "base64"
      ? { data: source.data, kind: source.kind }
      : { kind: source.kind, url: source.url }),
    task_id: record.task_id,
  }));
}

function snapshotOwnDataValue(value: unknown, key: string): unknown {
  if (!isObject(value) || isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Expected a plain object");
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable ||
    descriptor.get !== undefined ||
    descriptor.set !== undefined
  ) {
    throw new TypeError("Expected own data property");
  }
  return descriptor.value;
}

function decodeStrictBase64(value: string, kind: "image" | "video"): Uint8Array {
  const maxBytes = kind === "image" ? maxImageBytes : maxVideoBytes;
  const decodedLength = decodedBase64Length(value);
  if (decodedLength <= 0 || decodedLength > maxBytes) throw new TypeError("Base64 size");
  const decoded = Buffer.from(value, "base64");
  try {
    if (decoded.byteLength !== decodedLength) throw new TypeError("Base64 encoding");
    return new Uint8Array(decoded);
  } finally {
    zeroOwnedBytes(decoded);
  }
}

export function decodedBase64Length(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedLength = (value.length / 4) * 3 - padding;
  if (!Number.isSafeInteger(decodedLength)) throw new TypeError("Base64 size");
  return decodedLength;
}

function snapshotMethod(value: object, name: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, name);
    if (descriptor !== undefined) {
      return "value" in descriptor && typeof descriptor.value === "function"
        ? descriptor.value
        : undefined;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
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
  const resource = generationResourceRefSchema.parse(snapshotReference(record.resource));
  if("kind" in resource&&resource.kind!==record.expected_kind)throw new TypeError("Artifact kind differs from expected media");
  return directMediaResourceResolutionRequestSchema.parse(Object.freeze({
    expected_kind: record.expected_kind,
    resource: Object.freeze(resource),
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
  const maxBytes = request.expected_kind === "audio"
    ? MAX_PROVIDER_MEDIA_AUDIO_BYTES
    : request.expected_kind === "image"
      ? MAX_PROVIDER_MEDIA_IMAGE_BYTES
      : MAX_PROVIDER_MEDIA_VIDEO_BYTES;
  if (
    returnedReference.id !== expectedReference.id ||
    returnedReference.digest !== expectedReference.digest ||
    returnedReference.schema_version !== expectedReference.schema_version ||
    returnedReference.task_id !== request.task_id ||
    ("kind" in returnedReference ? returnedReference.kind : undefined) !== ("kind" in expectedReference ? expectedReference.kind : undefined) ||
    ("kind" in returnedReference && returnedReference.kind !== request.expected_kind) ||
    !isOwnedUint8Array(record.bytes) ||
    !Number.isSafeInteger(record.size) ||
    (record.size as number) <= 0 ||
    (record.size as number) > maxBytes ||
    record.bytes.byteLength !== record.size ||
    typeof record.displayName !== "string" ||
    !record.displayName.trim() || Buffer.byteLength(record.displayName, "utf8") > 255 ||
    record.displayName === "." || record.displayName === ".." ||
    /[\\/\u0000-\u001f\u007f]/u.test(record.displayName) ||
    contentType === undefined ||
    !inputMimeMatchesKind(contentType, request.expected_kind)
  ) {
    throw new TypeError("invalid resource");
  }
  const extension = UPLOAD_EXTENSIONS[contentType] ?? contentType.slice(contentType.indexOf("/") + 1);
  const filename = SAFE_FILENAME.test(record.displayName)
    ? record.displayName
    : `${request.expected_kind}-${expectedReference.digest}.${extension}`;
  return Object.freeze({
    bytes: record.bytes,
    contentType,
    filename,
  });
}

function snapshotReference(value: unknown): Readonly<Record<string, unknown>> {
  const record = snapshotExactDataRecord(value, ["digest", "id", "schema_version", "task_id", "kind"], ["kind"]);
  return Object.freeze({
    digest: record.digest,
    id: record.id,
    schema_version: record.schema_version,
    task_id: record.task_id,
    ...(Object.hasOwn(record,"kind")?{kind:record.kind}:{}),
  });
}

function snapshotExactDataRecord(
  value: unknown,
  expectedKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (!isObject(value) || isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Expected a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (
    keys.length < expectedKeys.length - optionalKeys.length ||
    keys.length > expectedKeys.length ||
    keys.some(key=>typeof key!=="string"||!expectedKeys.includes(key))
  ) throw new TypeError("Unexpected properties");
  const result: Record<string, unknown> = {};
  for (const key of expectedKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined) {
      if (optionalKeys.includes(key)) continue;
      throw new TypeError("Expected own data properties");
    }
    if (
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

function inputMimeMatchesKind(contentType: string, kind: DirectMediaResourceKind): boolean {
  if (kind === "audio") return AUDIO_MIME_TYPES.has(contentType);
  return kind === "image" ? INPUT_IMAGE_MIME_TYPES.has(contentType) : VIDEO_MIME_TYPES.has(contentType);
}

function outputMimeMatchesKind(
  contentType: string,
  kind: "audio" | "image" | "video",
): boolean {
  if (kind === "audio") return contentType === "audio/mpeg";
  return kind === "image" ? OUTPUT_IMAGE_MIME_TYPES.has(contentType) : VIDEO_MIME_TYPES.has(contentType);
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

function isAbortFailure(error: unknown, signal: unknown): boolean {
  return signal instanceof AbortSignal && signal.aborted && (
    error === signal.reason ||
    error instanceof DOMException && error.name === "AbortError"
  );
}

function invalidResolution(): TypeError {
  return new TypeError("Direct media resource resolution is invalid");
}

function directMediaDownloadFailureKind(
  code: DownloadExecutionError["diagnostic"]["code"],
): DirectMediaMaterializationFailureKind {
  switch (code) {
    case "DOWNLOAD_INTEGRITY_FAILED":
      return "download-integrity";
    case "DOWNLOAD_POLICY_DENIED":
      return "download-policy-denied";
    case "MEDIA_TIMEOUT":
      return "download-timeout";
    case "DOWNLOAD_UNAVAILABLE":
    case "MEDIA_PROCESS_FAILED":
      return "download-unavailable";
    default:
      return "output-invalid";
  }
}
