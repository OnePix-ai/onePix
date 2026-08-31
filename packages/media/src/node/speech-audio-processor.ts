import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isProxy } from "node:util/types";

import type { TaskId } from "@onepix/domain";

import type { MediaDiagnostic, MediaDiagnosticCode } from "../contracts/diagnostic.js";
import type { NormalizedProbe } from "../contracts/probe.js";
import { MediaExecutionError } from "./media-executor.js";
import {
  FfmpegProbeAdapter,
  isMediaProbeExecutionError,
  type MediaProcessRunner,
} from "./probe-adapter.js";
import { MediaProcessSupervisor } from "./process-supervisor.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";
import {
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";

export const MAX_SPEECH_AUDIO_BYTES = 64 * 1024 * 1024;
export const MAX_SPEECH_AUDIO_DURATION_SECONDS = 3_600;
const PROCESS_TIMEOUT_MS = 120_000;
const PROCESS_LOG_BYTES = 256 * 1024;
const TERMINATION_FAILED_DETAIL = "Media process termination failed";
const FALLBACK_CORRELATION_ID = "correlation_00000000000000000000000000";
const correlationIdPattern = /^correlation_[a-z0-9]{26}$/u;
const taskIdPattern = /^task_[a-z0-9]{26}$/u;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "buffer",
)?.get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  "byteLength",
)?.get;
const uint8ArrayFill = Uint8Array.prototype.fill;

export interface SpeechAudioProcessRequest {
  readonly budget: {
    readonly max_bytes: number;
    readonly max_duration_seconds: number;
  };
  readonly bytes: Uint8Array;
  readonly correlation_id: string;
  readonly format: "mp3" | "wav";
  readonly input_format: "auto" | "pcm-s16le-24000-mono";
  readonly task_id: TaskId;
}

export interface VerifiedSpeechAudio {
  readonly bytes: Uint8Array;
  readonly channels: number;
  readonly duration_seconds: number;
  readonly format: "mp3" | "wav";
  readonly sample_rate: number;
}

export interface VerifiedSpeechAudioProcessorOptions {
  readonly resolveRuntime: () => Promise<VerifiedFfmpegRuntime>;
  readonly supervisorFactory?: (
    workspaceRoot: string,
    runtime: VerifiedFfmpegRuntime,
  ) => MediaProcessRunner;
  readonly utilityRoot: string;
  readonly workspaceFactory?: (
    utilityRoot: string,
    taskId: TaskId,
  ) => Promise<MediaWorkspace>;
}

interface OwnedSpeechAudioProcessRequest extends SpeechAudioProcessRequest {
  readonly budget: {
    readonly max_bytes: number;
    readonly max_duration_seconds: number;
  };
  readonly bytes: Uint8Array;
}

interface CandidateIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly nlink: 1;
  readonly size: number;
}

interface CandidateCapture {
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly identity: CandidateIdentity;
  readonly storage: Uint8Array;
}

type SpeechAudioOutputFailureClass =
  | "candidate"
  | "duration"
  | "integrity"
  | "probe-output"
  | "probe-process"
  | "spec";

export class VerifiedSpeechAudioProcessor {
  readonly #resolveRuntime: VerifiedSpeechAudioProcessorOptions["resolveRuntime"];
  readonly #supervisorFactory: NonNullable<
    VerifiedSpeechAudioProcessorOptions["supervisorFactory"]
  >;
  readonly #utilityRoot: string;
  readonly #workspaceFactory: NonNullable<
    VerifiedSpeechAudioProcessorOptions["workspaceFactory"]
  >;

  constructor(options: VerifiedSpeechAudioProcessorOptions) {
    if (
      options === null ||
      typeof options !== "object" ||
      typeof options.resolveRuntime !== "function" ||
      typeof options.utilityRoot !== "string" ||
      !isAbsolute(options.utilityRoot) ||
      (options.supervisorFactory !== undefined &&
        typeof options.supervisorFactory !== "function") ||
      (options.workspaceFactory !== undefined &&
        typeof options.workspaceFactory !== "function")
    ) {
      throw new TypeError("Speech audio processor options are invalid");
    }
    this.#resolveRuntime = options.resolveRuntime;
    this.#supervisorFactory = options.supervisorFactory ?? ((workspaceRoot, runtime) =>
      new MediaProcessSupervisor({ runtime, workspaceRoot }));
    this.#utilityRoot = options.utilityRoot;
    this.#workspaceFactory = options.workspaceFactory ?? TaskMediaWorkspace.create;
  }

  async process(
    untrustedRequest: SpeechAudioProcessRequest,
    signal: AbortSignal,
  ): Promise<VerifiedSpeechAudio> {
    const correlationId = correlationIdFrom(untrustedRequest);
    let request: OwnedSpeechAudioProcessRequest;
    try {
      request = ownRequest(untrustedRequest);
      if (!(signal instanceof AbortSignal)) throw new TypeError("signal");
    } catch {
      throw processingError(
        correlationId,
        "MEDIA_INPUT_INVALID",
        "Speech audio input is invalid",
      );
    }
    if (signal.aborted) {
      zero(request.bytes);
      throw cancelledError(request.correlation_id);
    }

    let workspace: MediaWorkspace | undefined;
    let deferRecovery = false;
    let failure: MediaExecutionError | undefined;
    let result: VerifiedSpeechAudio | undefined;
    try {
      const workspacePromise = Reflect.apply(this.#workspaceFactory, undefined, [
        this.#utilityRoot,
        request.task_id,
      ]);
      workspace = await abortable(
        workspacePromise,
        signal,
        async (lateWorkspace) => {
          await lateWorkspace.cleanup().catch(() => undefined);
        },
      );
      await validateWorkspace(workspace, this.#utilityRoot);
      assertLive(signal, request.correlation_id);

      const candidate = await workspace.createCandidate(request.format);
      await validateCandidate(candidate, workspace, request.format);
      const runtime = await abortable(
        Reflect.apply(this.#resolveRuntime, undefined, []),
        signal,
      );
      assertLive(signal, request.correlation_id);
      const runner = this.#supervisorFactory(workspace.root, runtime);
      const processResult = await runner.run({
        argv: ffmpegArgv(request.input_format, request.format, candidate.path),
        binaryInput: {
          bytes: request.bytes,
          maxBytes: request.budget.max_bytes,
        },
        candidatePaths: [candidate.path],
        candidateRoot: candidate.root,
        correlationId: request.correlation_id,
        cwd: workspace.work,
        executable: "ffmpeg",
        logBudgetBytes: PROCESS_LOG_BYTES,
        signal,
        timeoutMs: PROCESS_TIMEOUT_MS,
      });
      if (!processResult.ok) {
        if (processResult.diagnostic.detail === TERMINATION_FAILED_DETAIL) {
          deferRecovery = true;
        }
        if (
          signal.aborted ||
          processResult.diagnostic.code === "MEDIA_CANCELLED"
        ) {
          throw cancelledError(request.correlation_id);
        }
        if (processResult.diagnostic.code === "MEDIA_TIMEOUT") {
          throw processingError(
            request.correlation_id,
            "MEDIA_TIMEOUT",
            "Speech audio processing timed out",
          );
        }
        throw processingError(
          request.correlation_id,
          "MEDIA_PROCESS_FAILED",
          "Speech audio process failed",
        );
      }
      assertLive(signal, request.correlation_id);

      result = await verifyCandidate(
        candidate,
        workspace,
        runner,
        request,
        signal,
      );
    } catch (error) {
      failure = normalizeFailure(error, request.correlation_id, signal);
    } finally {
      zero(request.bytes);
      if (workspace !== undefined) {
        if (deferRecovery) {
          await workspace.preserveForDeferredRecovery().catch(() => undefined);
        } else {
          try {
            await workspace.cleanup();
          } catch {
            if (failure === undefined) {
              failure = processingError(
                request.correlation_id,
                "MEDIA_PROCESS_FAILED",
                "Speech audio workspace cleanup failed",
              );
              result = undefined;
            }
          }
        }
      }
    }
    if (failure !== undefined) throw failure;
    if (result === undefined) {
      throw processingError(
        request.correlation_id,
        "MEDIA_OUTPUT_INVALID",
        "Speech audio output is invalid",
      );
    }
    return result;
  }
}

async function verifyCandidate(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  runner: MediaProcessRunner,
  request: OwnedSpeechAudioProcessRequest,
  signal: AbortSignal,
): Promise<VerifiedSpeechAudio> {
  let first: CandidateCapture | undefined;
  let second: CandidateCapture | undefined;
  let durationBytes: Uint8Array | undefined;
  let failureClass: SpeechAudioOutputFailureClass = "candidate";
  try {
    first = await readCandidate(candidate, request.budget.max_bytes);
    if (!matchesMagic(first.bytes, request.format)) {
      throw outputError(request.correlation_id, "candidate");
    }
    failureClass = "duration";
    durationBytes = new Uint8Array(first.bytes);
    const duration = await measureSpeechDuration(
      runner,
      durationBytes,
      workspace,
      request,
      signal,
    );
    failureClass = "probe-output";
    const probeCandidate = await workspace.createCandidate("probe");
    await validateCandidate(probeCandidate, workspace, "probe");
    let probe: NormalizedProbe;
    try {
      probe = await new FfmpegProbeAdapter(runner).probe(candidate.path, {
        candidatePath: probeCandidate.path,
        candidateRoot: probeCandidate.root,
        correlationId: request.correlation_id,
        cwd: workspace.work,
        durationFallbackSeconds: duration,
        signal,
      });
    } catch (error) {
      assertLive(signal, request.correlation_id);
      throw outputError(
        request.correlation_id,
        isMediaProbeExecutionError(error) && error.probeFailureKind === "process"
          ? "probe-process"
          : "probe-output",
      );
    }
    assertLive(signal, request.correlation_id);
    const stream = probe.streams[0];
    const codec = request.format === "wav" ? "pcm_s16le" : "mp3";
    if (
      probe.format.format_name !== request.format ||
      probe.streams.length !== 1 ||
      stream?.codec_type !== "audio" ||
      stream.codec_name !== codec ||
      stream.channels !== 1 ||
      stream.sample_rate !== 24_000
    ) {
      throw outputError(request.correlation_id, "spec");
    }
    if (
      !Number.isFinite(probe.format.duration) ||
      probe.format.duration <= 0 ||
      probe.format.duration > request.budget.max_duration_seconds
    ) {
      throw outputError(request.correlation_id, "duration");
    }
    failureClass = "integrity";
    second = await readCandidate(candidate, request.budget.max_bytes);
    if (
      !sameIdentity(first.identity, second.identity) ||
      first.digest !== second.digest
    ) {
      throw outputError(request.correlation_id, "integrity");
    }
    return Object.freeze({
      bytes: new Uint8Array(second.bytes),
      channels: 1,
      duration_seconds: probe.format.duration,
      format: request.format,
      sample_rate: 24_000,
    });
  } catch (error) {
    if (error instanceof MediaExecutionError) throw error;
    throw outputError(request.correlation_id, failureClass);
  } finally {
    if (durationBytes !== undefined) zero(durationBytes);
    if (first !== undefined) zero(first.storage);
    if (second !== undefined) zero(second.storage);
  }
}

async function measureSpeechDuration(
  runner: MediaProcessRunner,
  bytes: Uint8Array,
  workspace: MediaWorkspace,
  request: OwnedSpeechAudioProcessRequest,
  signal: AbortSignal,
): Promise<number> {
  const result = await runner.run({
    argv: [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      "-i", "pipe:0", "-map", "0:a:0", "-f", "null", "-",
      "-progress", "pipe:1", "-nostats",
    ],
    binaryInput: {
      bytes,
      maxBytes: request.budget.max_bytes,
    },
    correlationId: request.correlation_id,
    cwd: workspace.work,
    executable: "ffmpeg",
    logBudgetBytes: PROCESS_LOG_BYTES,
    signal,
    timeoutMs: PROCESS_TIMEOUT_MS,
  });
  if (!result.ok) throw outputError(request.correlation_id, "duration");
  const duration = parseSpeechDurationProgress(result.stdout);
  if (duration > request.budget.max_duration_seconds) {
    throw outputError(request.correlation_id, "duration");
  }
  return duration;
}

function parseSpeechDurationProgress(value: string): number {
  let currentMicroseconds: number | undefined;
  let finalMicroseconds: number | undefined;
  let completed = 0;
  for (const line of value.split(/\r?\n/u)) {
    const duration = /^out_time_us=([0-9]+)$/u.exec(line);
    if (duration !== null) {
      currentMicroseconds = Number(duration[1]);
      continue;
    }
    if (line === "progress=continue") {
      currentMicroseconds = undefined;
      continue;
    }
    if (line === "progress=end") {
      completed += 1;
      finalMicroseconds = currentMicroseconds;
    }
  }
  if (
    completed !== 1 ||
    finalMicroseconds === undefined ||
    !Number.isSafeInteger(finalMicroseconds) ||
    finalMicroseconds <= 0
  ) {
    throw new TypeError("Speech audio duration measurement is invalid");
  }
  return finalMicroseconds / 1_000_000;
}

function ffmpegArgv(
  inputFormat: SpeechAudioProcessRequest["input_format"],
  format: "mp3" | "wav",
  candidatePath: string,
): readonly string[] {
  const input = inputFormat === "pcm-s16le-24000-mono"
    ? ["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:0"]
    : ["-i", "pipe:0"];
  const codec = format === "wav"
    ? ["-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le"]
    : [
        "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame",
        "-b:a", "96k",
      ];
  return Object.freeze([
    "-nostdin", "-hide_banner", "-loglevel", "error",
    ...input, "-map_metadata", "-1", "-vn", "-sn", "-dn",
    ...codec,
    candidatePath,
  ]);
}

function ownRequest(value: unknown): OwnedSpeechAudioProcessRequest {
  const record = exactRecord(value, [
    "budget",
    "bytes",
    "correlation_id",
    "format",
    "input_format",
    "task_id",
  ]);
  const budget = exactRecord(record.budget, [
    "max_bytes",
    "max_duration_seconds",
  ]);
  const maxBytes = budget.max_bytes;
  const maxDuration = budget.max_duration_seconds;
  const correlationId = record.correlation_id;
  const format = record.format;
  const inputFormat = record.input_format;
  const taskId = record.task_id;
  if (
    typeof maxBytes !== "number" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > MAX_SPEECH_AUDIO_BYTES ||
    typeof maxDuration !== "number" ||
    !Number.isFinite(maxDuration) ||
    maxDuration <= 0 ||
    maxDuration > MAX_SPEECH_AUDIO_DURATION_SECONDS ||
    typeof correlationId !== "string" ||
    !correlationIdPattern.test(correlationId) ||
    (format !== "mp3" && format !== "wav") ||
    (inputFormat !== "auto" && inputFormat !== "pcm-s16le-24000-mono") ||
    typeof taskId !== "string" ||
    !taskIdPattern.test(taskId)
  ) {
    throw new TypeError("request");
  }
  const bytes = copyBytes(record.bytes, maxBytes);
  return Object.freeze({
    budget: Object.freeze({
      max_bytes: maxBytes,
      max_duration_seconds: maxDuration,
    }),
    bytes,
    correlation_id: correlationId,
    format,
    input_format: inputFormat,
    task_id: taskId as TaskId,
  });
}

function copyBytes(value: unknown, maxBytes: number): Uint8Array {
  if (
    isProxy(value) ||
    !(value instanceof Uint8Array) ||
    Object.getPrototypeOf(value) !== Uint8Array.prototype ||
    typedArrayBuffer === undefined ||
    typedArrayByteLength === undefined
  ) {
    throw new TypeError("bytes");
  }
  const buffer = Reflect.apply(typedArrayBuffer, value, []) as ArrayBufferLike;
  const byteLength = Reflect.apply(typedArrayByteLength, value, []) as unknown;
  if (
    (typeof SharedArrayBuffer === "function" && buffer instanceof SharedArrayBuffer) ||
    typeof byteLength !== "number" ||
    !Number.isSafeInteger(byteLength) ||
    byteLength <= 0 ||
    byteLength > maxBytes
  ) {
    throw new TypeError("bytes");
  }
  const copy = new Uint8Array(value);
  if (copy.byteLength !== byteLength) {
    zero(copy);
    throw new TypeError("bytes");
  }
  return copy;
}

async function validateWorkspace(
  workspace: MediaWorkspace,
  utilityRoot: string,
): Promise<void> {
  if (
    workspace === null ||
    typeof workspace !== "object" ||
    !isAbsolute(workspace.root) ||
    !isAbsolute(workspace.work) ||
    typeof workspace.createCandidate !== "function" ||
    typeof workspace.cleanup !== "function" ||
    typeof workspace.preserveForDeferredRecovery !== "function"
  ) {
    throw new TypeError("workspace");
  }
  const [canonicalUtility, canonicalRoot, canonicalWork, rootMetadata, workMetadata] =
    await Promise.all([
      realpath(utilityRoot),
      realpath(workspace.root),
      realpath(workspace.work),
      lstat(workspace.root),
      lstat(workspace.work),
    ]);
  if (
    dirname(canonicalRoot) !== canonicalUtility ||
    dirname(canonicalWork) !== canonicalRoot ||
    !rootMetadata.isDirectory() ||
    rootMetadata.isSymbolicLink() ||
    !workMetadata.isDirectory() ||
    workMetadata.isSymbolicLink()
  ) {
    throw new TypeError("workspace");
  }
}

async function validateCandidate(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  extension: "mp3" | "probe" | "wav",
): Promise<void> {
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    !isAbsolute(candidate.root) ||
    !isAbsolute(candidate.path) ||
    resolve(dirname(candidate.path)) !== resolve(candidate.root) ||
    candidate.path !== join(candidate.root, `output.${extension}`)
  ) {
    throw new TypeError("candidate");
  }
  const [workspaceRoot, candidateRoot, metadata] = await Promise.all([
    realpath(workspace.root),
    realpath(candidate.root),
    lstat(candidate.root),
  ]);
  if (
    dirname(candidateRoot) !== workspaceRoot ||
    !metadata.isDirectory() ||
    metadata.isSymbolicLink()
  ) {
    throw new TypeError("candidate");
  }
}

async function readCandidate(
  candidate: MediaCandidate,
  maxBytes: number,
): Promise<CandidateCapture> {
  const noFollow = typeof constants.O_NOFOLLOW === "number"
    ? constants.O_NOFOLLOW
    : 0;
  let handle: FileHandle | undefined;
  let storage: Uint8Array | undefined;
  try {
    const pathMetadata = await lstat(candidate.path);
    if (pathMetadata.isSymbolicLink()) throw new TypeError("candidate");
    handle = await open(candidate.path, constants.O_RDONLY | noFollow);
    const before = candidateIdentity(await handle.stat(), maxBytes);
    storage = await readBounded(handle, before.size);
    const after = candidateIdentity(await handle.stat(), maxBytes);
    if (!sameIdentity(before, after)) throw new TypeError("candidate");
    return Object.freeze({
      bytes: storage.subarray(0, before.size),
      digest: createHash("sha256").update(storage.subarray(0, before.size)).digest("hex"),
      identity: after,
      storage,
    });
  } catch (error) {
    if (storage !== undefined) zero(storage);
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readBounded(
  handle: FileHandle,
  expectedSize: number,
): Promise<Uint8Array> {
  const storage = new Uint8Array(expectedSize + 1);
  let offset = 0;
  try {
    while (offset < storage.byteLength) {
      const read = await handle.read(
        storage,
        offset,
        storage.byteLength - offset,
        offset,
      );
      if (read.bytesRead === 0) break;
      offset += read.bytesRead;
    }
    if (offset !== expectedSize) throw new TypeError("candidate");
    return storage;
  } catch (error) {
    zero(storage);
    throw error;
  }
}

function candidateIdentity(metadata: Stats, maxBytes: number): CandidateIdentity {
  if (
    !metadata.isFile() ||
    !Number.isSafeInteger(metadata.dev) ||
    metadata.dev < 0 ||
    !Number.isSafeInteger(metadata.ino) ||
    metadata.ino < 0 ||
    metadata.nlink !== 1 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0 ||
    metadata.size > maxBytes
  ) {
    throw new TypeError("candidate");
  }
  return Object.freeze({
    dev: metadata.dev,
    ino: metadata.ino,
    nlink: 1,
    size: metadata.size,
  });
}

function sameIdentity(left: CandidateIdentity, right: CandidateIdentity): boolean {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size;
}

function matchesMagic(bytes: Uint8Array, format: "mp3" | "wav"): boolean {
  if (format === "wav") {
    return bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 &&
      bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x41 &&
      bytes[10] === 0x56 && bytes[11] === 0x45;
  }
  return bytes.byteLength >= 3 && (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
  );
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
): Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError("plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(descriptors).length !== keys.length ||
    keys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable;
    })
  ) {
    throw new TypeError("properties");
  }
  return Object.freeze(Object.fromEntries(keys.map((key) => [
    key,
    (descriptors[key] as PropertyDescriptor & { readonly value: unknown }).value,
  ])));
}

async function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  onLateValue?: (value: T) => Promise<void>,
): Promise<T> {
  if (signal.aborted) throw signal.reason;
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      rejectPromise(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        if (settled) {
          void onLateValue?.(value);
          return;
        }
        settled = true;
        signal.removeEventListener("abort", abort);
        resolvePromise(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        rejectPromise(error);
      },
    );
  });
}

function assertLive(signal: AbortSignal, correlationId: string): void {
  if (signal.aborted) throw cancelledError(correlationId);
}

function normalizeFailure(
  error: unknown,
  correlationId: string,
  signal: AbortSignal,
): MediaExecutionError {
  if (signal.aborted) return cancelledError(correlationId);
  if (error instanceof MediaExecutionError) return error;
  return processingError(
    correlationId,
    "MEDIA_PROCESS_FAILED",
    "Speech audio processing failed",
  );
}

function outputError(
  correlationId: string,
  failureClass: SpeechAudioOutputFailureClass,
): MediaExecutionError {
  return processingError(
    correlationId,
    "MEDIA_OUTPUT_INVALID",
    `Speech audio output is invalid:${failureClass}`,
  );
}

function cancelledError(correlationId: string): MediaExecutionError {
  return processingError(
    correlationId,
    "MEDIA_CANCELLED",
    "Speech audio processing cancelled",
  );
}

function processingError(
  correlationId: string,
  code: MediaDiagnosticCode,
  detail: string,
): MediaExecutionError {
  const diagnostic: MediaDiagnostic = Object.freeze({
    code,
    correlation_id: correlationIdPattern.test(correlationId)
      ? correlationId
      : FALLBACK_CORRELATION_ID,
    detail,
    retryable: false,
    stage: "speech",
  });
  return new MediaExecutionError(diagnostic);
}

function correlationIdFrom(value: unknown): string {
  if (value === null || typeof value !== "object" || isProxy(value)) {
    return FALLBACK_CORRELATION_ID;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, "correlation_id");
  return descriptor !== undefined && "value" in descriptor &&
    typeof descriptor.value === "string" &&
    correlationIdPattern.test(descriptor.value)
    ? descriptor.value
    : FALLBACK_CORRELATION_ID;
}

function zero(bytes: Uint8Array): void {
  Reflect.apply(uint8ArrayFill, bytes, [0]);
}
