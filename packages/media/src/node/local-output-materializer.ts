import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { isProxy as nodeIsProxy } from "node:util/types";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRef,
} from "@onepix/domain";

import { intendedArtifactSchema, type IntendedArtifact } from "../contracts/media-job.js";
import { FfmpegProbeAdapter, type MediaProcessRunner } from "./probe-adapter.js";
import { MediaProcessSupervisor } from "./process-supervisor.js";
import { inspectPng } from "./png-inspection.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";
import {
  isTaskMediaCandidate,
  isTaskMediaWorkspace,
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";

const maxImageBytes = 20 * 1024 * 1024;
const maxVideoBytes = 128 * 1024 * 1024;
const decodeTimeoutMs = 15_000;
const processLogBytes = 256 * 1024;
const isProxy = nodeIsProxy;
const uint8ArrayFill = Uint8Array.prototype.fill;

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
  readonly output: IntendedArtifact;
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
  readonly output: IntendedArtifact;
}

interface IdentifiedMedia {
  readonly extension: string;
  readonly height?: number;
  readonly kind: "image" | "video";
  readonly mimeType: string;
  readonly width?: number;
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
    const request = snapshotRequest(input);
    const ownedContext = snapshotContext(context);
    let workspace: MediaWorkspace | undefined;
    let persisted: Uint8Array | undefined;
    let commitStarted = false;
    let committed = false;
    try {
      assertLive(ownedContext.signal);
      const identified = identifyMedia(request.bytes);
      if (identified.kind !== request.output.kind) throw new TypeError("kind mismatch");
      const maxBytes = identified.kind === "image" ? maxImageBytes : maxVideoBytes;
      if (request.bytes.byteLength === 0 || request.bytes.byteLength > maxBytes) {
        throw new TypeError("byte limit");
      }
      workspace = await awaitAbortable(
        Reflect.apply(this.#dependencies.workspaceFactory, undefined, [
          this.#dependencies.utilityRoot,
          request.output.task_id,
        ]),
        ownedContext.signal,
        async (lateWorkspace) => lateWorkspace.cleanup().catch(() => undefined),
      );
      await validateWorkspace(workspace, this.#dependencies.utilityRoot);
      assertLive(ownedContext.signal);
      const candidate = await workspace.createCandidate(identified.extension);
      await validateCandidate(candidate, workspace, identified.extension);
      await writeCandidate(candidate, request.bytes);
      persisted = await readCandidate(candidate, request.bytes);
      const runtime = await awaitAbortable(
        Reflect.apply(this.#dependencies.resolveRuntime, undefined, []),
        ownedContext.signal,
      );
      const runner = this.#dependencies.supervisorFactory(workspace.root, runtime);
      const evidence = identified.kind === "image"
        ? await verifyImage(candidate, workspace, runner, identified, ownedContext)
        : await verifyVideo(candidate, workspace, runner, identified, ownedContext);
      assertLive(ownedContext.signal);
      const digest = hash(persisted);
      const path = relativeArtifactPathSchema.parse(
        `media/${request.output.id}.${identified.extension}`,
      );
      // Publication is the non-cancellable commit point.
      commitStarted = true;
      const recordValue = await Reflect.apply(this.#dependencies.put, this.#dependencies.artifactStore, [{
        bytes: persisted,
        kind: request.output.kind,
        path,
        task_id: request.output.task_id,
      }]);
      const record = artifactRecordSchema.safeParse(recordValue);
      if (
        !record.success ||
        record.data.kind !== request.output.kind ||
        record.data.path !== path ||
        record.data.sha256 !== digest ||
        record.data.size !== persisted.byteLength ||
        record.data.task_id !== request.output.task_id
      ) {
        throw new TypeError("artifact publication");
      }
      const artifact = artifactRefSchema.parse({ ...request.output, digest });
      committed = true;
      return Object.freeze({ artifact, ...evidence });
    } catch (error) {
      if (!commitStarted && ownedContext.signal.aborted) throw abortReason(ownedContext.signal);
      throw new TypeError("Direct media output materialization is invalid");
    } finally {
      zero(request.bytes);
      if (!committed && persisted !== undefined) zero(persisted);
      await workspace?.cleanup().catch(() => undefined);
    }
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
  const record = exactDataRecord(value, ["bytes", "output"]);
  if (!ownedBytes(record.bytes)) throw new TypeError("request bytes");
  const output = intendedArtifactSchema.parse(snapshotArtifact(record.output));
  const bytes = new Uint8Array(record.bytes);
  return Object.freeze({ bytes, output });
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
    if (width === undefined || height === undefined || width <= 0 || height <= 0) throw new TypeError("PNG header");
    const decoded = inspectPng(bytes, { height, maxBytes: maxImageBytes, width });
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
  if (isMp4(bytes)) return Object.freeze({ extension: "mp4", kind: "video", mimeType: "video/mp4" });
  if (isWebm(bytes)) return Object.freeze({ extension: "webm", kind: "video", mimeType: "video/webm" });
  throw new TypeError("media header");
}

async function verifyImage(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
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
    const inspection = await inspect(candidate, workspace, runner, context);
    const stream = oneVideoStream(inspection.probe.streams);
    return Object.freeze({ height: stream.height, kind: "image", mimeType: media.mimeType, width: stream.width });
  }
  return Object.freeze({ height: media.height, kind: "image", mimeType: media.mimeType, width: media.width });
}

async function verifyVideo(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
  media: IdentifiedMedia,
  context: VerifiedLocalMediaOutputContext,
): Promise<Omit<VerifiedLocalMediaOutput, "artifact">> {
  const inspection = await inspect(candidate, workspace, runner, context);
  const formats = inspection.probe.format.format_name.split(",");
  const requiredFormat = media.mimeType === "video/mp4" ? "mp4" : "webm";
  if (!formats.includes(requiredFormat) || inspection.probe.format.duration <= 0) {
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
  context: VerifiedLocalMediaOutputContext,
) {
  return new FfmpegProbeAdapter(runner).inspect(candidate.path, {
    candidatePath: candidate.path,
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    signal: context.signal,
  });
}

function oneVideoStream(streams: readonly { readonly codec_type: string }[]) {
  const video = streams.filter((stream) => stream.codec_type === "video");
  if (video.length !== 1) throw new TypeError("video stream");
  const stream = video[0] as { readonly height?: unknown; readonly width?: unknown };
  if (!Number.isInteger(stream.width) || !Number.isInteger(stream.height)) throw new TypeError("dimensions");
  return { height: stream.height as number, width: stream.width as number };
}

async function validateWorkspace(workspace: MediaWorkspace, utilityRoot: string): Promise<void> {
  if (!isTaskMediaWorkspace(workspace) || !isAbsolute(workspace.root) || !isAbsolute(workspace.work)) {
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
    candidate.path !== `${candidate.root}/output.${extension}`
  ) throw new TypeError("candidate");
}

async function writeCandidate(candidate: MediaCandidate, bytes: Uint8Array): Promise<void> {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await open(candidate.path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1) throw new TypeError("candidate");
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset, null);
      if (bytesWritten <= 0) throw new TypeError("candidate write");
      offset += bytesWritten;
    }
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readCandidate(candidate: MediaCandidate, expected: Uint8Array): Promise<Uint8Array> {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await open(candidate.path, constants.O_RDONLY | noFollow);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1) throw new TypeError("candidate");
    const bytes = new Uint8Array(await handle.readFile());
    if (bytes.byteLength !== expected.byteLength || hash(bytes) !== hash(expected)) {
      zero(bytes);
      throw new TypeError("candidate mutation");
    }
    return bytes;
  } finally {
    await handle?.close().catch(() => undefined);
  }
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
    void promise.then(
      (value) => {
        if (settled) {
          void Promise.resolve(onLateValue?.(value)).catch(() => undefined);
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
  });
}
