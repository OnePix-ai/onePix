import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isProxy as nodeIsProxy } from "node:util/types";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
} from "@onepix/domain";

import { intendedArtifactSchema, type IntendedArtifact } from "../contracts/media-job.js";
import { mediaLimits } from "../contracts/policy.js";
import { FfmpegProbeAdapter, type MediaProcessRunner } from "./probe-adapter.js";
import {
  MediaProcessSupervisor,
  type MediaProcessBinaryInput,
} from "./process-supervisor.js";
import { inspectPng } from "./png-inspection.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";
import {
  isTaskMediaCandidate,
  isTaskMediaWorkspaceForTask,
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";

export const MAX_DIRECT_MEDIA_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_DIRECT_MEDIA_VIDEO_BYTES = 128 * 1024 * 1024;
const decodeTimeoutMs = 15_000;
const processLogBytes = 256 * 1024;
const workspaceCleanupAttempts = 2;
const isProxy = nodeIsProxy;
const uint8ArrayFill = Uint8Array.prototype.fill;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")?.get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get;

/** Maximum verified duration accepted for direct provider video output. */
export const MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS = 2 * 60 * 60;

export interface VerifiedLocalMediaOutput {
  readonly artifact: ArtifactRef;
  readonly durationSeconds?: number;
  readonly height: number;
  readonly kind: "image" | "video";
  readonly mimeType: string;
  readonly width: number;
}

export interface VerifiedLocalMediaOutputMaterializerOptions {
  readonly artifactStore: Pick<ArtifactStore, "put">;
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly supervisorFactory?: (workspaceRoot: string, runtime: VerifiedFfmpegRuntime) => MediaProcessRunner;
  readonly utilityRoot: string;
  readonly workspaceFactory?: (utilityRoot: string, taskId: IntendedArtifact["task_id"]) => Promise<MediaWorkspace>;
}

export interface VerifiedLocalMediaOutputContext {
  readonly correlationId: string;
  readonly signal: AbortSignal;
}

export interface VerifiedLocalMediaOutputRequest {
  readonly bytes: Uint8Array;
  readonly expectedMime?: string;
  readonly output: IntendedArtifact;
}

export type VerifiedLocalMediaOutputFailureKind =
  | "cleanup-failed"
  | "content-invalid"
  | "decode-failed"
  | "input-invalid"
  | "integrity-failed"
  | "probe-failed"
  | "runtime-failed"
  | "storage-failed"
  | "workspace-invalid";

export class VerifiedLocalMediaOutputError extends TypeError {
  readonly kind: VerifiedLocalMediaOutputFailureKind;

  constructor(kind: VerifiedLocalMediaOutputFailureKind) {
    super("Direct media output materialization is invalid");
    this.kind = kind;
    Object.freeze(this);
  }
}

interface Dependencies {
  readonly artifactStore: Pick<ArtifactStore, "put">;
  readonly put: ArtifactStore["put"];
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly supervisorFactory: (workspaceRoot: string, runtime: VerifiedFfmpegRuntime) => MediaProcessRunner;
  readonly utilityRoot: string;
  readonly workspaceFactory: (utilityRoot: string, taskId: IntendedArtifact["task_id"]) => Promise<MediaWorkspace>;
}

interface OwnedRequest {
  readonly bytes: Uint8Array;
  readonly expectedMime: string | null;
  readonly output: IntendedArtifact;
}

interface IdentifiedMedia {
  readonly extension: string;
  readonly height?: number;
  readonly kind: "image" | "video";
  readonly mimeType: string;
  readonly width?: number;
}

interface CandidateFileIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly nlink: 1;
  readonly size: number;
}

interface CandidateEvidence {
  readonly digest: string;
  readonly identity: CandidateFileIdentity;
}

interface PersistedCandidate extends CandidateEvidence {
  readonly bytes: Uint8Array;
  readonly storage: Uint8Array;
}

interface CandidateByteCapture {
  readonly bytes: Uint8Array;
  readonly storage: Uint8Array;
}

export class VerifiedLocalMediaOutputMaterializer {
  readonly #dependencies: Dependencies;

  constructor(options: VerifiedLocalMediaOutputMaterializerOptions) {
    this.#dependencies = snapshotDependencies(options);
  }

  async materialize(
    input: VerifiedLocalMediaOutputRequest,
    context: VerifiedLocalMediaOutputContext,
  ): Promise<VerifiedLocalMediaOutput> {
    let ownedContext: VerifiedLocalMediaOutputContext;
    let request: OwnedRequest;
    try {
      ownedContext = snapshotContext(context);
      request = snapshotRequest(input);
    } catch {
      throw new VerifiedLocalMediaOutputError("input-invalid");
    }
    let workspace: MediaWorkspace | undefined;
    let persisted: PersistedCandidate | undefined;
    let result: VerifiedLocalMediaOutput | undefined;
    let failed = false;
    let failure: unknown;
    let commitStarted = false;
    let failureKind: VerifiedLocalMediaOutputFailureKind = "content-invalid";
    try {
      assertLive(ownedContext.signal);
      const identified = identifyMedia(request.bytes);
      if (
        identified.kind !== request.output.kind ||
        (request.expectedMime !== null && identified.mimeType !== request.expectedMime)
      ) throw new TypeError("media mismatch");
      const maxBytes = identified.kind === "image"
        ? MAX_DIRECT_MEDIA_IMAGE_BYTES
        : MAX_DIRECT_MEDIA_VIDEO_BYTES;
      const path = relativeArtifactPathSchema.parse(
        `media/${request.output.id}.${identified.extension}`,
      );
      failureKind = "workspace-invalid";
      const candidateWorkspace = await awaitAbortable(
        Reflect.apply(this.#dependencies.workspaceFactory, undefined, [
          this.#dependencies.utilityRoot,
          request.output.task_id,
        ]),
        ownedContext.signal,
        (lateWorkspace) => cleanupLateWorkspace(lateWorkspace, request.output.task_id),
      );
      if (!isTaskMediaWorkspaceForTask(candidateWorkspace, request.output.task_id)) {
        throw new TypeError("workspace task");
      }
      workspace = candidateWorkspace;
      await validateWorkspace(workspace, this.#dependencies.utilityRoot, request.output.task_id);
      assertLive(ownedContext.signal);
      const candidate = await workspace.createCandidate(identified.extension);
      await validateCandidate(candidate, workspace, identified.extension);
      const written = await writeCandidate(candidate, request.bytes, maxBytes);
      persisted = await readCandidate(candidate, request.bytes, written, maxBytes);
      const persistedMedia = identifyMedia(persisted.bytes);
      if (
        persistedMedia.extension !== identified.extension ||
        persistedMedia.kind !== identified.kind ||
        persistedMedia.mimeType !== identified.mimeType
      ) throw new TypeError("persisted media mismatch");
      failureKind = "runtime-failed";
      const runtime = await awaitAbortable(
        Reflect.apply(this.#dependencies.resolveRuntime, undefined, []),
        ownedContext.signal,
      );
      const runner = this.#dependencies.supervisorFactory(workspace.root, runtime);
      failureKind = persistedMedia.kind === "image" ? "decode-failed" : "probe-failed";
      const evidence = persistedMedia.kind === "image"
        ? await verifyImage(
          candidate,
          workspace,
          runner,
          persisted,
          maxBytes,
          persistedMedia,
          ownedContext,
        )
        : await verifyVideo(
          candidate,
          workspace,
          runner,
          persisted,
          maxBytes,
          persistedMedia,
          ownedContext,
        );
      failureKind = "integrity-failed";
      assertLive(ownedContext.signal);
      await verifyCandidateForPublication(candidate, persisted, maxBytes);
      assertLive(ownedContext.signal);
      // Publication is the non-cancellable commit point.
      commitStarted = true;
      failureKind = "storage-failed";
      const recordValue = await Reflect.apply(this.#dependencies.put, this.#dependencies.artifactStore, [{
        bytes: persisted.bytes,
        kind: request.output.kind,
        path,
        task_id: request.output.task_id,
      }]);
      const record = artifactRecordSchema.safeParse(recordValue);
      if (
        !record.success ||
        record.data.kind !== request.output.kind ||
        record.data.path !== path ||
        record.data.sha256 !== persisted.digest ||
        record.data.size !== persisted.bytes.byteLength ||
        record.data.task_id !== request.output.task_id
      ) {
        throw new TypeError("artifact publication");
      }
      const artifact = artifactRefSchema.parse({ ...request.output, digest: persisted.digest });
      result = Object.freeze({ artifact, ...evidence });
    } catch (error) {
      failed = true;
      failure = !commitStarted && ownedContext.signal.aborted
        ? abortReason(ownedContext.signal)
        : error instanceof VerifiedLocalMediaOutputError
        ? error
        : new VerifiedLocalMediaOutputError(failureKind);
    } finally {
      zero(request.bytes);
      if (persisted !== undefined) zero(persisted.storage);
      if (workspace !== undefined) {
        const cleaned = await cleanupWorkspace(workspace);
        if (!cleaned && !failed) {
          failed = true;
          failure = new VerifiedLocalMediaOutputError("cleanup-failed");
        }
      }
    }
    if (failed) throw failure;
    if (result === undefined) throw new VerifiedLocalMediaOutputError("content-invalid");
    return result;
  }
}

function snapshotDependencies(value: unknown): Dependencies {
  const record = exactDataRecord(value, [
    "artifactStore",
    "resolveRuntime",
    "supervisorFactory",
    "utilityRoot",
    "workspaceFactory",
  ], ["supervisorFactory", "workspaceFactory"]);
  if (
    !isObject(record.artifactStore) ||
    typeof record.resolveRuntime !== "function" ||
    typeof record.utilityRoot !== "string" ||
    !isAbsolute(record.utilityRoot)
  ) {
    throw new TypeError("Local media materializer dependencies are invalid");
  }
  const put = snapshotMethod(record.artifactStore, "put");
  const supervisorFactory: Dependencies["supervisorFactory"] =
    typeof record.supervisorFactory === "function"
      ? record.supervisorFactory as Dependencies["supervisorFactory"]
      : (workspaceRoot, runtime) => new MediaProcessSupervisor({ runtime, workspaceRoot });
  const workspaceFactory = record.workspaceFactory ?? TaskMediaWorkspace.create;
  if (typeof supervisorFactory !== "function" || typeof workspaceFactory !== "function") {
    throw new TypeError("Local media materializer dependencies are invalid");
  }
  return Object.freeze({
    artifactStore: record.artifactStore as Pick<ArtifactStore, "put">,
    put: put as ArtifactStore["put"],
    resolveRuntime: record.resolveRuntime as Dependencies["resolveRuntime"],
    supervisorFactory: supervisorFactory as Dependencies["supervisorFactory"],
    utilityRoot: record.utilityRoot,
    workspaceFactory: workspaceFactory as Dependencies["workspaceFactory"],
  });
}

function snapshotRequest(value: unknown): OwnedRequest {
  const record = exactDataRecord(value, ["bytes", "expectedMime", "output"], ["expectedMime"]);
  const output = intendedArtifactSchema.parse(snapshotArtifact(record.output));
  const expectedMime = record.expectedMime === undefined
    ? null
    : snapshotExpectedMime(record.expectedMime, output.kind);
  if (
    !ownedBytes(record.bytes) ||
    typedArrayBuffer === undefined ||
    typedArrayByteLength === undefined
  ) throw new TypeError("request bytes");
  const buffer = Reflect.apply(typedArrayBuffer, record.bytes, []) as ArrayBufferLike;
  const byteLength = Reflect.apply(typedArrayByteLength, record.bytes, []) as unknown;
  const maxBytes = output.kind === "image"
    ? MAX_DIRECT_MEDIA_IMAGE_BYTES
    : MAX_DIRECT_MEDIA_VIDEO_BYTES;
  if (
    buffer instanceof SharedArrayBuffer ||
    !Number.isSafeInteger(byteLength) ||
    (byteLength as number) <= 0 ||
    (byteLength as number) > maxBytes
  ) throw new TypeError("request bytes");
  const bytes = new Uint8Array(record.bytes);
  if (bytes.byteLength !== byteLength) {
    zero(bytes);
    throw new TypeError("request bytes");
  }
  return Object.freeze({ bytes, expectedMime, output });
}

function snapshotExpectedMime(value: unknown, kind: IntendedArtifact["kind"]): string {
  const imageMimes = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);
  const videoMimes = new Set(["video/mp4", "video/quicktime", "video/webm"]);
  if (
    typeof value !== "string" ||
    !(kind === "image" ? imageMimes : videoMimes).has(value)
  ) {
    throw new TypeError("expected MIME");
  }
  return value;
}

function snapshotArtifact(value: unknown): Readonly<Record<string, unknown>> {
  const record = exactDataRecord(value, ["id", "kind", "schema_version", "task_id"]);
  return Object.freeze({
    id: record.id,
    kind: record.kind,
    schema_version: record.schema_version,
    task_id: record.task_id,
  });
}

function snapshotContext(value: unknown): VerifiedLocalMediaOutputContext {
  const record = exactDataRecord(value, ["correlationId", "signal"]);
  if (
    typeof record.correlationId !== "string" ||
    !/^correlation_[a-z0-9]{26}$/u.test(record.correlationId) ||
    !(record.signal instanceof AbortSignal)
  ) {
    throw new TypeError("context");
  }
  return Object.freeze({ correlationId: record.correlationId, signal: record.signal });
}

function identifyMedia(bytes: Uint8Array): IdentifiedMedia {
  if (isPng(bytes)) {
    const width = readUint32(bytes, 16);
    const height = readUint32(bytes, 20);
    if (
      width === undefined ||
      height === undefined ||
      width <= 0 ||
      height <= 0 ||
      exceedsCanvasPixelLimit(width, height)
    ) throw new TypeError("PNG header");
    const decoded = inspectPng(bytes, {
      height,
      maxBytes: MAX_DIRECT_MEDIA_IMAGE_BYTES,
      width,
    });
    return Object.freeze({
      extension: "png",
      height: decoded.height,
      kind: "image",
      mimeType: "image/png",
      width: decoded.width,
    });
  }
  if (isJpeg(bytes)) return Object.freeze({ extension: "jpg", kind: "image", mimeType: "image/jpeg" });
  if (isWebp(bytes)) return Object.freeze({ extension: "webp", kind: "image", mimeType: "image/webp" });
  if (isGif(bytes)) return Object.freeze({ extension: "gif", kind: "image", mimeType: "image/gif" });
  if (isMp4(bytes) && text(bytes, 8, 4) === "qt  ") {
    return Object.freeze({ extension: "mov", kind: "video", mimeType: "video/quicktime" });
  }
  if (isMp4(bytes)) return Object.freeze({ extension: "mp4", kind: "video", mimeType: "video/mp4" });
  if (isWebm(bytes)) return Object.freeze({ extension: "webm", kind: "video", mimeType: "video/webm" });
  throw new TypeError("media header");
}

async function verifyImage(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
  persisted: PersistedCandidate,
  maxBytes: number,
  media: IdentifiedMedia,
  context: VerifiedLocalMediaOutputContext,
): Promise<Omit<VerifiedLocalMediaOutput, "artifact">> {
  const result = await runner.run({
    argv: ["-v", "error", "-i", candidate.path, "-f", "null", "-"],
    candidatePaths: [candidate.path],
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    executable: "ffmpeg",
    logBudgetBytes: processLogBytes,
    signal: context.signal,
    timeoutMs: decodeTimeoutMs,
  });
  if (!result.ok) throw new TypeError("image decode");
  if (media.width === undefined || media.height === undefined) {
    // JPEG, WebP, and GIF dimensions are derived by ffprobe after complete decode.
    const inspection = await inspect(
      candidate,
      workspace,
      runner,
      persisted,
      maxBytes,
      context,
    );
    const stream = oneVideoStream(inspection.probe.streams);
    return Object.freeze({ height: stream.height, kind: "image", mimeType: media.mimeType, width: stream.width });
  }
  return Object.freeze({ height: media.height, kind: "image", mimeType: media.mimeType, width: media.width });
}

async function verifyVideo(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
  persisted: PersistedCandidate,
  maxBytes: number,
  media: IdentifiedMedia,
  context: VerifiedLocalMediaOutputContext,
): Promise<Omit<VerifiedLocalMediaOutput, "artifact">> {
  const inspection = await inspect(
    candidate,
    workspace,
    runner,
    persisted,
    maxBytes,
    context,
  );
  const formats = inspection.probe.format.format_name.split(",");
  const requiredFormat = media.mimeType === "video/quicktime" ? "mov" : media.mimeType === "video/mp4" ? "mp4" : "webm";
  if (
    !formats.includes(requiredFormat) ||
    inspection.probe.format.duration <= 0 ||
    inspection.probe.format.duration > MAX_DIRECT_MEDIA_VIDEO_DURATION_SECONDS
  ) {
    throw new TypeError("video format");
  }
  const stream = oneVideoStream(inspection.probe.streams);
  return Object.freeze({
    durationSeconds: inspection.probe.format.duration,
    height: stream.height,
    kind: "video",
    mimeType: media.mimeType,
    width: stream.width,
  });
}

async function inspect(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
  persisted: PersistedCandidate,
  maxBytes: number,
  context: VerifiedLocalMediaOutputContext,
) {
  return new FfmpegProbeAdapter(runner).inspect(candidate.path, {
    binaryInput: processBinaryInput(persisted, maxBytes),
    candidatePath: candidate.path,
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    signal: context.signal,
  });
}

function processBinaryInput(
  persisted: PersistedCandidate,
  maxBytes: number,
): MediaProcessBinaryInput {
  return Object.freeze({ bytes: persisted.bytes, maxBytes });
}

function oneVideoStream(streams: readonly { readonly codec_type: string }[]) {
  const video = streams.filter((stream) => stream.codec_type === "video");
  if (video.length !== 1) throw new TypeError("video stream");
  const stream = video[0] as { readonly height?: unknown; readonly width?: unknown };
  if (!Number.isInteger(stream.width) || !Number.isInteger(stream.height)) throw new TypeError("dimensions");
  return { height: stream.height as number, width: stream.width as number };
}

async function validateWorkspace(
  workspace: MediaWorkspace,
  utilityRoot: string,
  taskId: IntendedArtifact["task_id"],
): Promise<void> {
  if (
    !isTaskMediaWorkspaceForTask(workspace, taskId) ||
    !isAbsolute(workspace.root) ||
    !isAbsolute(workspace.work)
  ) {
    throw new TypeError("workspace");
  }
  const [canonicalUtilityRoot, canonicalRoot, metadata] = await Promise.all([
    realpath(utilityRoot), realpath(workspace.root), lstat(workspace.root),
  ]);
  if (
    dirname(canonicalRoot) !== canonicalUtilityRoot ||
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o700)
  ) throw new TypeError("workspace");
}

async function validateCandidate(candidate: MediaCandidate, workspace: MediaWorkspace, extension: string): Promise<void> {
  if (
    !isTaskMediaCandidate(candidate) ||
    !isAbsolute(candidate.root) ||
    !isAbsolute(candidate.path) ||
    resolve(dirname(candidate.path)) !== resolve(candidate.root)
  ) throw new TypeError("candidate");
  const [workspaceRoot, candidateRoot, metadata] = await Promise.all([
    realpath(workspace.root), realpath(candidate.root), lstat(candidate.root),
  ]);
  if (
    dirname(candidateRoot) !== workspaceRoot ||
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (process.platform !== "win32" && (metadata.mode & 0o777) !== 0o700) ||
    candidate.path !== buildCandidateOutputPath(candidate.root, extension)
  ) throw new TypeError("candidate");
}

export function buildCandidateOutputPath(
  candidateRoot: string,
  extension: string,
  pathJoin: (...paths: string[]) => string = join,
): string {
  return pathJoin(candidateRoot, `output.${extension}`);
}

async function writeCandidate(
  candidate: MediaCandidate,
  bytes: Uint8Array,
  maxBytes: number,
): Promise<CandidateEvidence> {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await open(candidate.path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
    const initialIdentity = candidateIdentity(await handle.stat(), 0, maxBytes, true);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset, null);
      if (bytesWritten <= 0) throw new TypeError("candidate write");
      offset += bytesWritten;
    }
    await handle.sync();
    const identity = candidateIdentity(await handle.stat(), bytes.byteLength, maxBytes);
    if (!sameCandidateFile(initialIdentity, identity)) throw new TypeError("candidate mutation");
    return Object.freeze({ digest: hash(bytes), identity });
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readCandidate(
  candidate: MediaCandidate,
  expected: Uint8Array,
  written: CandidateEvidence,
  maxBytes: number,
): Promise<PersistedCandidate> {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle;
  let capture: CandidateByteCapture | undefined;
  try {
    handle = await open(candidate.path, constants.O_RDONLY | noFollow);
    const beforeRead = candidateIdentity(
      await handle.stat(),
      expected.byteLength,
      maxBytes,
    );
    if (!sameCandidateIdentity(beforeRead, written.identity)) {
      throw new TypeError("candidate mutation");
    }
    capture = await readBoundedCandidate(
      handle,
      expected.byteLength,
      maxBytes,
    );
    const afterRead = candidateIdentity(
      await handle.stat(),
      expected.byteLength,
      maxBytes,
    );
    const digest = hash(capture.bytes);
    if (
      !sameCandidateIdentity(beforeRead, afterRead) ||
      digest !== written.digest ||
      digest !== hash(expected)
    ) throw new TypeError("candidate mutation");
    return Object.freeze({
      bytes: capture.bytes,
      digest,
      identity: afterRead,
      storage: capture.storage,
    });
  } catch (error) {
    if (capture !== undefined) zero(capture.storage);
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function verifyCandidateForPublication(
  candidate: MediaCandidate,
  persisted: PersistedCandidate,
  maxBytes: number,
): Promise<void> {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle;
  let capture: CandidateByteCapture | undefined;
  try {
    handle = await open(candidate.path, constants.O_RDONLY | noFollow);
    const beforeRead = candidateIdentity(
      await handle.stat(),
      persisted.bytes.byteLength,
      maxBytes,
    );
    if (!sameCandidateIdentity(beforeRead, persisted.identity)) {
      throw new TypeError("candidate mutation");
    }
    capture = await readBoundedCandidate(
      handle,
      persisted.bytes.byteLength,
      maxBytes,
    );
    const afterRead = candidateIdentity(
      await handle.stat(),
      persisted.bytes.byteLength,
      maxBytes,
    );
    const persistedDigest = hash(persisted.bytes);
    if (
      !sameCandidateIdentity(beforeRead, afterRead) ||
      hash(capture.bytes) !== persistedDigest ||
      persistedDigest !== persisted.digest
    ) throw new TypeError("candidate mutation");
  } finally {
    if (capture !== undefined) zero(capture.storage);
    await handle?.close().catch(() => undefined);
  }
}

async function readBoundedCandidate(
  handle: FileHandle,
  expectedSize: number,
  maxBytes: number,
): Promise<CandidateByteCapture> {
  if (
    !Number.isSafeInteger(expectedSize) ||
    expectedSize <= 0 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    expectedSize > maxBytes
  ) {
    throw new TypeError("candidate mutation");
  }
  const storage = new Uint8Array(expectedSize + 1);
  let offset = 0;
  try {
    while (offset < storage.byteLength) {
      const remaining = storage.byteLength - offset;
      const result = await handle.read(storage, offset, remaining, offset);
      if (
        !Number.isSafeInteger(result.bytesRead) ||
        result.bytesRead < 0 ||
        result.bytesRead > remaining
      ) {
        throw new TypeError("candidate mutation");
      }
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset !== expectedSize) throw new TypeError("candidate mutation");
    return Object.freeze({
      bytes: storage.subarray(0, expectedSize),
      storage,
    });
  } catch (error) {
    zero(storage);
    throw error;
  }
}

function candidateIdentity(
  metadata: Stats,
  expectedSize: number,
  maxBytes: number,
  allowEmpty = false,
): CandidateFileIdentity {
  if (
    !metadata.isFile() ||
    !Number.isSafeInteger(metadata.dev) ||
    metadata.dev < 0 ||
    !Number.isSafeInteger(metadata.ino) ||
    metadata.ino < 0 ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size !== expectedSize ||
    metadata.size < 0 ||
    metadata.size > maxBytes ||
    (!allowEmpty && metadata.size === 0)
  ) throw new TypeError("candidate");
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: 1,
    size: metadata.size,
  });
}

function sameCandidateFile(
  left: CandidateFileIdentity,
  right: CandidateFileIdentity,
): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.nlink === right.nlink;
}

function sameCandidateIdentity(
  left: CandidateFileIdentity,
  right: CandidateFileIdentity,
): boolean {
  return sameCandidateFile(left, right) && left.size === right.size;
}

function exactDataRecord(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (!isObject(value) || isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const own = Reflect.ownKeys(descriptors);
  if (own.length < keys.length - optional.length || own.length > keys.length) throw new TypeError("keys");
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined) {
      if (optional.includes(key)) continue;
      throw new TypeError("missing key");
    }
    if (!("value" in descriptor) || !descriptor.enumerable || descriptor.get !== undefined || descriptor.set !== undefined) {
      throw new TypeError("data property");
    }
    result[key] = descriptor.value;
  }
  return Object.freeze(result);
}

function snapshotMethod(value: object, name: string): unknown {
  if (isProxy(value)) throw new TypeError("proxy");
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, name);
    if (descriptor !== undefined) {
      if (!("value" in descriptor) || typeof descriptor.value !== "function") throw new TypeError("method");
      return descriptor.value;
    }
    current = Object.getPrototypeOf(current);
  }
  throw new TypeError("method");
}

function ownedBytes(value: unknown): value is Uint8Array {
  return !isProxy(value) && value instanceof Uint8Array && Object.getPrototypeOf(value) === Uint8Array.prototype;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isWebp(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12 && text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 4) === "WEBP";
}

function isGif(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 10 && (text(bytes, 0, 6) === "GIF87a" || text(bytes, 0, 6) === "GIF89a");
}

function isMp4(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12 && text(bytes, 4, 4) === "ftyp";
}

function isWebm(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

function text(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function readUint32(bytes: Uint8Array, offset: number): number | undefined {
  if (bytes.byteLength < offset + 4) return undefined;
  return ((bytes[offset]! << 24) >>> 0) + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!;
}

function exceedsCanvasPixelLimit(width: number, height: number): boolean {
  return (
    height > mediaLimits.maxCanvasPixels ||
    width > Math.floor(mediaLimits.maxCanvasPixels / height)
  );
}

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function zero(bytes: Uint8Array): void {
  Reflect.apply(uint8ArrayFill, bytes, [0]);
}

function assertLive(signal: AbortSignal): void {
  if (!(signal instanceof AbortSignal) || signal.aborted) throw abortReason(signal);
}

function abortReason(signal: unknown): unknown {
  return signal instanceof AbortSignal && signal.reason !== undefined
    ? signal.reason
    : new DOMException("The operation was aborted", "AbortError");
}

async function cleanupLateWorkspace(
  workspace: MediaWorkspace,
  taskId: IntendedArtifact["task_id"],
): Promise<void> {
  if (!isTaskMediaWorkspaceForTask(workspace, taskId)) return;
  await cleanupWorkspace(workspace);
}

async function cleanupWorkspace(workspace: MediaWorkspace): Promise<boolean> {
  for (let attempt = 0; attempt < workspaceCleanupAttempts; attempt += 1) {
    try {
      await Promise.resolve().then(() => workspace.cleanup());
      return true;
    } catch {
      // A second bounded attempt handles transient filesystem cleanup failures.
    }
  }
  return false;
}

function awaitAbortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  onLateValue?: (value: T) => void | Promise<void>,
): Promise<T> {
  assertLive(signal);
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      rejectPromise(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const continuation = promise.then(
      (value) => {
        if (settled) {
          void Promise.resolve()
            .then(() => onLateValue?.(value))
            .catch(() => undefined);
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rejectPromise(abortReason(signal));
      },
    );
    void continuation.catch(() => undefined);
  });
}
