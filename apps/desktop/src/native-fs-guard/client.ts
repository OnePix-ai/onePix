import {
  spawn as nodeSpawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";

import {
  NATIVE_FS_GUARD_PROTOCOL_VERSION,
  type NativeFsGuardRuntimeTarget,
} from "./manifest.js";
import {
  NATIVE_FS_GUARD_MAX_CHUNK_BYTES,
  NATIVE_FS_GUARD_MAX_LINE_BYTES,
  NATIVE_FS_GUARD_MAX_OUTPUT_BYTES,
  NATIVE_FS_GUARD_MAX_WIRE_BYTES,
  canonicalNativeManifestSha256,
  parseNativeFsGuardOutputFrame,
  validateNativeArtifactSpecifications,
  type NativeArtifactSpecification,
  type NativeFsGuardCode,
  type NativeFsGuardOutputFrame,
} from "./protocol.js";
import {
  NativeFsGuardResolver,
  type NativeFsGuardLaunchRequest,
} from "./resolver.js";

const DEFAULT_PERMIT_LIMIT = 4;
const DEFAULT_IDLE_TIMEOUT_MS = 2_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 10 * 60 * 1_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 1_000;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1_024;
const TEST_SETTINGS_TOKEN = Object.freeze({});
let activeNativeHelpers = 0;

export type NativeFsGuardClientErrorCode =
  | "NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED"
  | "NATIVE_FS_GUARD_AUTHORITY_INVALID"
  | "NATIVE_FS_GUARD_BUSY"
  | "NATIVE_FS_GUARD_FAILED"
  | "NATIVE_FS_GUARD_RETAINED";

export class NativeFsGuardClientError extends Error {
  readonly code: NativeFsGuardClientErrorCode;

  constructor(code: NativeFsGuardClientErrorCode) {
    super(messageForCode(code));
    this.name = "NativeFsGuardClientError";
    this.code = code;
  }
}

export interface NativeFsGuardArtifact {
  readonly byteCount: number;
  readonly index: number;
  readonly read: () => Promise<Uint8Array>;
  readonly relativePath: string;
  readonly sha256: string;
}

export interface NativeFsGuardPublishRequest {
  readonly afterLeaseAcquired?: () => Promise<void> | void;
  readonly attemptId: string;
  readonly expectedRevision: number;
  readonly manifestSha256: string;
  readonly operation: "probe" | "publish";
  readonly projectId: string;
  readonly projectRoot: string;
  readonly slot: number;
  readonly taskId: string;
}

export type NativeFsGuardOutcome =
  | Readonly<{
    attemptId: string;
    manifestSha256: string;
    status: "already-committed-exact" | "committed";
  }>
  | Readonly<{
    code: NativeFsGuardCode;
    status: "failed" | "retained";
  }>;

export type NativeFsGuardAcknowledgeOutcome = (
  outcome: NativeFsGuardOutcome,
) => Promise<void> | void;

export interface NativeFsGuardAcquireLeaseRequest {
  readonly projectId: string;
}

export interface ProjectMutationLease {
  release(): Promise<void>;
}

export interface NativeFsGuardSpawnOptions {
  readonly detached: false;
  readonly env: Readonly<Record<string, string>>;
  readonly shell: false;
  readonly stdio: readonly ["pipe", "pipe", "pipe"];
  readonly windowsHide: true;
}

export interface NativeFsGuardSpawnInvocation {
  readonly argv: readonly string[];
  readonly options: NativeFsGuardSpawnOptions;
}

export interface NativeFsGuardChild {
  readonly input: Writable;
  readonly output: Readable;
  readonly stderr: Readable;
  kill(signal: NodeJS.Signals): boolean;
  waitForExit(): Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>;
}

export interface WindowsNativeFsGuardSpawnResult {
  readonly argv: readonly string[];
  readonly child: NativeFsGuardChild;
  readonly controlInputHandle: number;
  readonly controlOutputHandle: number;
}

export type WindowsNativeFsGuardSpawn = (
  invocation: NativeFsGuardSpawnInvocation,
) => Promise<WindowsNativeFsGuardSpawnResult>;

interface ProductionOptions {
  readonly leaseRoot: string;
  readonly resourcesRoot: string;
  readonly target: NativeFsGuardRuntimeTarget;
}

interface TestOptions {
  readonly executablePath: string;
  readonly idleTimeoutMs: number;
  readonly invocation?: (value: NativeFsGuardSpawnInvocation) => void;
  readonly leaseRoot: string;
  readonly maxInputBytes: number;
  readonly maxInputLineBytes: number;
  readonly maxLineBytes: number;
  readonly maxOutputBytes: number;
  readonly maxStderrBytes: number;
  readonly modeArgv?: readonly string[];
  readonly permitLimit: number;
  readonly platform: NodeJS.Platform;
  readonly shutdownGraceMs: number;
  readonly target: NativeFsGuardRuntimeTarget;
  readonly totalTimeoutMs: number;
  readonly windowsSpawn?: WindowsNativeFsGuardSpawn;
}

interface ClientSettings {
  readonly executablePath?: string;
  readonly idleTimeoutMs: number;
  readonly invocation?: (value: NativeFsGuardSpawnInvocation) => void;
  readonly leaseRoot: string;
  readonly maxInputBytes: number;
  readonly maxInputLineBytes: number;
  readonly maxLineBytes: number;
  readonly maxOutputBytes: number;
  readonly maxStderrBytes: number;
  readonly modeArgv?: readonly string[];
  readonly permitLimit: number;
  readonly platform: NodeJS.Platform;
  readonly posixSpawn?: (invocation: NativeFsGuardSpawnInvocation) => NativeFsGuardChild;
  readonly resolver?: NativeFsGuardResolver;
  readonly shutdownGraceMs: number;
  readonly target: NativeFsGuardRuntimeTarget;
  readonly totalTimeoutMs: number;
  readonly windowsSpawn?: WindowsNativeFsGuardSpawn;
}

interface LeaseRecord {
  consumed: boolean;
  readonly owner: NativeFsGuardClient;
  readonly process: RunningNativeProcess;
  readonly releasePermit: () => void;
}

const leaseRecords = new WeakMap<object, LeaseRecord>();

export class NativeFsGuardClient {
  readonly #identity = Object.freeze({});
  readonly #settings: ClientSettings;

  constructor(
    options: ProductionOptions,
    testSettings?: ClientSettings,
    testSettingsToken?: object,
  ) {
    if (testSettings !== undefined) {
      if (testSettingsToken !== TEST_SETTINGS_TOKEN) throw unavailable();
      this.#settings = testSettings;
      return;
    }
    if (!hasExactKeys(options, ["leaseRoot", "resourcesRoot", "target"])) throw unavailable();
    if (!isAbsolute(options.leaseRoot) || !isAbsolute(options.resourcesRoot)) throw unavailable();
    this.#settings = productionSettings(options);
  }

  static createForTests(options: TestOptions): NativeFsGuardClient {
    return new NativeFsGuardClient(
      { leaseRoot: options.leaseRoot, resourcesRoot: options.leaseRoot, target: options.target },
      Object.freeze({
        ...options,
        modeArgv: Object.freeze([...(options.modeArgv ?? [])]),
        posixSpawn: (invocation: NativeFsGuardSpawnInvocation) => wrapNodeChild(nodeSpawn(
          process.execPath,
          [options.executablePath, ...invocation.argv],
          invocation.options as unknown as SpawnOptions,
        ) as ChildProcessWithoutNullStreams),
      }),
      TEST_SETTINGS_TOKEN,
    );
  }

  async publish(
    request: NativeFsGuardPublishRequest,
    artifacts: readonly NativeFsGuardArtifact[],
    acknowledgeOutcome: NativeFsGuardAcknowledgeOutcome,
  ): Promise<NativeFsGuardOutcome> {
    if (typeof acknowledgeOutcome !== "function") throw failed();
    const releasePermit = reservePermit(this.#configuration().permitLimit);
    let process: RunningNativeProcess | undefined;
    let slotMightExist = false;
    try {
      const settings = this.#configuration();
      const specifications = validateNativeArtifactSpecifications(artifacts.map((artifact) => ({
        byte_count: artifact.byteCount,
        index: artifact.index,
        relative_path: artifact.relativePath,
        sha256: artifact.sha256,
      })));
      if (canonicalNativeManifestSha256(specifications) !== request.manifestSha256) throw failed();
      validatePublishRequest(request);
      process = await this.#startProcess([
        "publish",
        "--lease-root",
        settings.leaseRoot,
        "--project-root",
        request.projectRoot,
      ]);
      await process.send({
        frame_sequence: 0,
        protocol_version: NATIVE_FS_GUARD_PROTOCOL_VERSION,
        type: "hello",
      });
      assertReady(await process.nextFrame(), 0);
      await process.send({
        attempt_id: request.attemptId,
        expected_revision: request.expectedRevision,
        frame_sequence: 1,
        manifest_sha256: request.manifestSha256,
        project_id: request.projectId,
        slot: request.slot,
        task_id: request.taskId,
        type: "publish",
      });
      const lease = await process.nextFrame();
      assertFrameType(lease, "lease-acquired", 1);
      slotMightExist = request.operation === "publish";
      await process.boundHook(request.afterLeaseAcquired);
      await process.send({
        artifacts: specifications,
        frame_sequence: 2,
        type: request.operation === "probe" ? "probe" : "manifest",
      });
      const outcome = request.operation === "probe"
        ? await receiveProbeOutcome(process, request)
        : await streamPublication(process, request, artifacts, specifications);
      await process.waitForCleanExit(outcome.status === "committed" || outcome.status === "already-committed-exact");
      process = undefined;
      try {
        await acknowledgeOutcome(outcome);
      } catch {
        throw new NativeFsGuardClientError("NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED");
      }
      return outcome;
    } catch (error) {
      if (process !== undefined) await process.abortAndWait();
      if (
        error instanceof NativeFsGuardClientError &&
        error.code === "NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED"
      ) throw error;
      if (slotMightExist) throw retained();
      if (error instanceof NativeFsGuardClientError) throw error;
      throw failed();
    } finally {
      releasePermit();
    }
  }

  async acquireLease(request: NativeFsGuardAcquireLeaseRequest): Promise<ProjectMutationLease> {
    const releasePermit = reservePermit(this.#configuration().permitLimit);
    let process: RunningNativeProcess | undefined;
    try {
      if (!isIdentifier(request.projectId)) throw failed();
      const settings = this.#configuration();
      process = await this.#startProcess(["lease", "--lease-root", settings.leaseRoot]);
      await process.send({
        frame_sequence: 0,
        protocol_version: NATIVE_FS_GUARD_PROTOCOL_VERSION,
        type: "hello",
      });
      assertReady(await process.nextFrame(), 0);
      await process.send({ frame_sequence: 1, project_id: request.projectId, type: "lease" });
      assertFrameType(await process.nextFrame(), "lease-acquired", 1);
      const lease = Object.create(null) as ProjectMutationLease;
      Object.defineProperty(lease, "release", {
        enumerable: false,
        value: () => this.releaseLease(lease),
      });
      Object.freeze(lease);
      leaseRecords.set(lease, { consumed: false, owner: this, process, releasePermit });
      process = undefined;
      return lease;
    } catch (error) {
      if (process !== undefined) await process.abortAndWait();
      releasePermit();
      if (error instanceof NativeFsGuardClientError) throw error;
      throw failed();
    }
  }

  async releaseLease(lease: ProjectMutationLease): Promise<void> {
    const record = leaseRecords.get(lease as object);
    if (record === undefined || record.owner !== this || record.consumed) {
      throw new NativeFsGuardClientError("NATIVE_FS_GUARD_AUTHORITY_INVALID");
    }
    record.consumed = true;
    try {
      await record.process.send({ frame_sequence: 2, type: "release" });
      assertFrameType(await record.process.nextFrame(), "released", 2);
      await record.process.waitForCleanExit(true);
    } catch {
      await record.process.abortAndWait();
      throw failed();
    } finally {
      record.releasePermit();
    }
  }

  #configuration(): ClientSettings {
    return this.#settings;
  }

  async #startProcess(argv: readonly string[]): Promise<RunningNativeProcess> {
    const settings = this.#configuration();
    if (settings.executablePath !== undefined) {
      return RunningNativeProcess.start({ argv, settings });
    }
    const resolver = settings.resolver;
    if (resolver === undefined) throw unavailable();
    const authority = await resolver.resolveForClient(this.#identity);
    return RunningNativeProcess.start({
      argv,
      launch: (request) => resolver.launchForClient(authority, this.#identity, request),
      settings,
    });
  }
}

async function streamPublication(
  process: RunningNativeProcess,
  request: NativeFsGuardPublishRequest,
  artifacts: readonly NativeFsGuardArtifact[],
  specifications: readonly NativeArtifactSpecification[],
): Promise<NativeFsGuardOutcome> {
  let inputSequence = 3;
  let outputSequence = 2;
  for (let index = 0; index < artifacts.length; index += 1) {
    const artifact = artifacts[index]!;
    const specification = specifications[index]!;
    const ready = await process.nextFrame();
    assertIndexedFrame(ready, "artifact-ready", outputSequence++, specification.index);
    const bytes = await process.boundHook(artifact.read);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== specification.byte_count) throw failed();
    for (let offset = 0, chunkSequence = 0; offset < bytes.byteLength; chunkSequence += 1) {
      const chunk = bytes.subarray(offset, offset + NATIVE_FS_GUARD_MAX_CHUNK_BYTES);
      offset += chunk.byteLength;
      await process.send({
        base64: Buffer.from(chunk).toString("base64"),
        chunk_sequence: chunkSequence,
        frame_sequence: inputSequence++,
        index: specification.index,
        type: "chunk",
      });
    }
    const verified = await process.nextFrame();
    assertIndexedFrame(verified, "artifact-verified", outputSequence++, specification.index);
  }
  await process.send({ frame_sequence: inputSequence, type: "commit" });
  const terminal = await process.nextFrame();
  return parsePublishTerminal(terminal, outputSequence, request);
}

async function receiveProbeOutcome(
  process: RunningNativeProcess,
  request: NativeFsGuardPublishRequest,
): Promise<NativeFsGuardOutcome> {
  return parsePublishTerminal(await process.nextFrame(), 2, request);
}

function parsePublishTerminal(
  frame: NativeFsGuardOutputFrame,
  sequence: number,
  request: NativeFsGuardPublishRequest,
): NativeFsGuardOutcome {
  if (frame.frame_sequence !== sequence) throw failed();
  if (frame.type === "committed" || frame.type === "already-committed-exact") {
    if (frame.attempt_id !== request.attemptId || frame.manifest_sha256 !== request.manifestSha256) {
      throw failed();
    }
    return Object.freeze({
      attemptId: frame.attempt_id,
      manifestSha256: frame.manifest_sha256,
      status: frame.type,
    });
  }
  if (frame.type === "failed" || frame.type === "retained") {
    return Object.freeze({ code: frame.code, status: frame.type });
  }
  throw failed();
}

class RunningNativeProcess {
  readonly #child: NativeFsGuardChild;
  readonly #frames: FrameChannel;
  readonly #settings: ClientSettings;
  #inputSequenceClosed = false;
  #inputBytes = 0;
  #nextInputSequence = 0;
  #settled = false;
  readonly #startedAt = Date.now();

  private constructor(child: NativeFsGuardChild, settings: ClientSettings) {
    this.#child = child;
    this.#settings = settings;
    this.#frames = new FrameChannel(child.output, child.stderr, settings);
  }

  static async start(input: {
    readonly argv: readonly string[];
    readonly launch?: (request: NativeFsGuardLaunchRequest) => Promise<NativeFsGuardChild>;
    readonly settings: ClientSettings;
  }): Promise<RunningNativeProcess> {
    const baseInvocation: NativeFsGuardSpawnInvocation = Object.freeze({
      argv: Object.freeze([...input.argv, ...(input.settings.modeArgv ?? [])]),
      options: Object.freeze({
        detached: false,
        env: Object.freeze({ LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }),
        shell: false,
        stdio: Object.freeze(["pipe", "pipe", "pipe"] as const),
        windowsHide: true,
      }),
    });
    input.settings.invocation?.(baseInvocation);
    if (input.settings.platform === "win32") {
      if (input.settings.windowsSpawn === undefined) throw failed();
      const result = await input.settings.windowsSpawn(baseInvocation);
      if (!validControlHandle(result.controlInputHandle) || !validControlHandle(result.controlOutputHandle)) {
        throw failed();
      }
      const suffix = [
        "--control-input-handle",
        String(result.controlInputHandle),
        "--control-output-handle",
        String(result.controlOutputHandle),
      ];
      if (!sameStrings(result.argv, [...baseInvocation.argv, ...suffix]) || result.child === undefined) throw failed();
      return new RunningNativeProcess(result.child, input.settings);
    }
    if (input.settings.posixSpawn !== undefined) {
      return new RunningNativeProcess(input.settings.posixSpawn(baseInvocation), input.settings);
    }
    if (input.launch === undefined) throw failed();
    return new RunningNativeProcess(await input.launch(baseInvocation), input.settings);
  }

  async send(frame: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.#inputSequenceClosed) throw failed();
    const sequence = frame.frame_sequence;
    if (!Number.isSafeInteger(sequence) || sequence !== this.#nextInputSequence) throw failed();
    const wire = this.#accountInput(frame);
    this.#nextInputSequence += 1;
    await this.#bounded(new Promise<void>((resolve, reject) => {
      this.#child.input.write(wire, (error) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      });
    }));
  }

  async nextFrame(): Promise<NativeFsGuardOutputFrame> {
    const line = await this.#bounded(this.#frames.next(this.#settings.idleTimeoutMs));
    return parseNativeFsGuardOutputFrame(line);
  }

  boundHook<Value>(hook: (() => Promise<Value> | Value) | undefined): Promise<Value | undefined> {
    if (hook === undefined) return Promise.resolve(undefined);
    return this.#bounded(Promise.resolve().then(hook));
  }

  async waitForCleanExit(expectSuccess: boolean): Promise<void> {
    this.#inputSequenceClosed = true;
    this.#child.input.end();
    const exit = await this.#bounded(this.#child.waitForExit());
    this.#settled = true;
    await this.#bounded(this.#frames.finished());
    if (this.#frames.hasTrailingData() || (expectSuccess && exit.code !== 0)) throw failed();
  }

  async abortAndWait(): Promise<void> {
    if (this.#settled) return;
    if (!this.#inputSequenceClosed) {
      this.#inputSequenceClosed = true;
      try {
        const wire = this.#accountInput({
          frame_sequence: this.#nextInputSequence,
          type: "abort",
        });
        await writeBestEffort(this.#child.input, wire);
      } catch {
        // The input budget is already exhausted; force termination remains bounded.
      }
    }
    const exited = this.#child.waitForExit();
    const graceful = await settlesWithin(exited, this.#settings.shutdownGraceMs);
    if (!graceful) {
      this.#child.kill("SIGKILL");
      await exited.catch(() => undefined);
    }
    this.#settled = true;
  }

  async #bounded<Value>(operation: Promise<Value>): Promise<Value> {
    const totalRemaining = this.#settings.totalTimeoutMs - (Date.now() - this.#startedAt);
    if (totalRemaining <= 0) throw failed();
    return withDeadline(operation, totalRemaining);
  }

  #accountInput(frame: Readonly<Record<string, unknown>>): string {
    const estimatedBytes = inputFrameUpperBound(frame);
    if (
      !Number.isSafeInteger(this.#settings.maxInputLineBytes) ||
      !Number.isSafeInteger(this.#settings.maxInputBytes) ||
      estimatedBytes - 1 > this.#settings.maxInputLineBytes ||
      estimatedBytes > this.#settings.maxInputBytes - this.#inputBytes
    ) throw failed();
    const wire = `${JSON.stringify(frame)}\n`;
    const bytes = Buffer.byteLength(wire);
    const nextInputBytes = this.#inputBytes + bytes;
    if (
      !Number.isSafeInteger(nextInputBytes) ||
      bytes - 1 > this.#settings.maxInputLineBytes ||
      nextInputBytes > this.#settings.maxInputBytes
    ) throw failed();
    this.#inputBytes = nextInputBytes;
    return wire;
  }
}

function inputFrameUpperBound(frame: Readonly<Record<string, unknown>>): number {
  if (frame.type === "chunk" && typeof frame.base64 === "string") {
    return Buffer.byteLength(frame.base64) + 256;
  }
  if (frame.type === "manifest" && Array.isArray(frame.artifacts)) {
    let upperBound = 129;
    for (const artifact of frame.artifacts) {
      if (
        typeof artifact !== "object" || artifact === null ||
        typeof (artifact as { relative_path?: unknown }).relative_path !== "string"
      ) throw failed();
      upperBound += Buffer.byteLength(
        (artifact as { relative_path: string }).relative_path,
        "utf8",
      ) + 180;
      if (!Number.isSafeInteger(upperBound)) throw failed();
    }
    return upperBound;
  }
  // All non-payload protocol frames together fit Rust's 16 KiB fixed allowance.
  return 4 * 1_024;
}

class FrameChannel {
  #buffer = Buffer.alloc(0);
  #error: Error | undefined;
  #finished = false;
  #outputBytes = 0;
  readonly #lines: string[] = [];
  readonly #waiters: Array<{ reject(error: Error): void; resolve(line: string): void }> = [];
  #stderrBytes = 0;
  readonly #finishedPromise: Promise<void>;
  #finish!: () => void;
  readonly #settings: ClientSettings;

  constructor(output: Readable, stderr: Readable, settings: ClientSettings) {
    this.#settings = settings;
    this.#finishedPromise = new Promise((resolve) => { this.#finish = resolve; });
    output.on("data", (raw: Buffer | string) => this.#receive(Buffer.from(raw)));
    stderr.on("data", (raw: Buffer | string) => {
      this.#stderrBytes += Buffer.byteLength(raw);
      if (this.#stderrBytes > settings.maxStderrBytes) this.#fail();
    });
    output.once("end", () => {
      this.#finished = true;
      if (this.#buffer.byteLength !== 0) this.#fail();
      this.#rejectWaiters();
      this.#finish();
    });
    output.once("error", () => this.#fail());
    stderr.once("error", () => this.#fail());
  }

  next(idleTimeoutMs: number): Promise<string> {
    const line = this.#lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.#error !== undefined || this.#finished) return Promise.reject(failed());
    return withDeadline(new Promise<string>((resolve, reject) => {
      this.#waiters.push({ reject, resolve });
    }), idleTimeoutMs);
  }

  finished(): Promise<void> {
    return this.#finishedPromise;
  }

  hasTrailingData(): boolean {
    return this.#error !== undefined || this.#lines.length !== 0 || this.#buffer.byteLength !== 0;
  }

  #receive(chunk: Buffer): void {
    if (this.#error !== undefined) return;
    this.#outputBytes += chunk.byteLength;
    if (this.#outputBytes > this.#settings.maxOutputBytes) {
      this.#fail();
      return;
    }
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const newline = this.#buffer.indexOf(0x0a);
      if (newline < 0) break;
      if (newline > this.#settings.maxLineBytes) {
        this.#fail();
        return;
      }
      const raw = this.#buffer.subarray(0, newline);
      this.#buffer = this.#buffer.subarray(newline + 1);
      let line: string;
      try {
        line = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch {
        this.#fail();
        return;
      }
      const waiter = this.#waiters.shift();
      if (waiter === undefined) this.#lines.push(line);
      else waiter.resolve(line);
    }
    if (this.#buffer.byteLength > this.#settings.maxLineBytes) this.#fail();
  }

  #fail(): void {
    if (this.#error !== undefined) return;
    this.#error = failed();
    this.#rejectWaiters();
  }

  #rejectWaiters(): void {
    const error = this.#error ?? failed();
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }
}

function wrapNodeChild(child: ChildProcessWithoutNullStreams): NativeFsGuardChild {
  const exit = new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(Object.freeze({ code, signal })));
    },
  );
  child.stdin.on("error", () => undefined);
  return {
    input: child.stdin,
    kill: (signal) => child.kill(signal),
    output: child.stdout,
    stderr: child.stderr,
    waitForExit: () => exit,
  };
}

function assertReady(frame: NativeFsGuardOutputFrame, sequence: number): void {
  assertFrameType(frame, "ready", sequence);
  if (frame.protocol_version !== NATIVE_FS_GUARD_PROTOCOL_VERSION) throw failed();
}

function assertFrameType<Type extends NativeFsGuardOutputFrame["type"]>(
  frame: NativeFsGuardOutputFrame,
  type: Type,
  sequence: number,
): asserts frame is Extract<NativeFsGuardOutputFrame, { type: Type }> {
  if (frame.type !== type || frame.frame_sequence !== sequence) throw failed();
}

function assertIndexedFrame(
  frame: NativeFsGuardOutputFrame,
  type: "artifact-ready" | "artifact-verified",
  sequence: number,
  index: number,
): void {
  if (frame.type !== type || frame.frame_sequence !== sequence || frame.index !== index) throw failed();
}

function validatePublishRequest(request: NativeFsGuardPublishRequest): void {
  if (
    !isIdentifier(request.projectId) || !isIdentifier(request.taskId) ||
    !isIdentifier(request.attemptId) || !isAbsolute(request.projectRoot) ||
    !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0 ||
    !Number.isInteger(request.slot) || request.slot < 0 || request.slot >= 32 ||
    !/^[a-f0-9]{64}$/u.test(request.manifestSha256) ||
    (request.operation !== "publish" && request.operation !== "probe")
  ) throw failed();
}

function isIdentifier(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,255}$/u.test(value);
}

function reservePermit(limit: number): () => void {
  if (!Number.isInteger(limit) || limit <= 0 || activeNativeHelpers >= limit) {
    throw new NativeFsGuardClientError("NATIVE_FS_GUARD_BUSY");
  }
  activeNativeHelpers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeNativeHelpers -= 1;
  };
}

function validControlHandle(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function hasExactKeys(value: object, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return sameStrings(actual, expected);
}

function productionSettings(options: ProductionOptions): ClientSettings {
  return Object.freeze({
    idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    leaseRoot: options.leaseRoot,
    maxInputBytes: NATIVE_FS_GUARD_MAX_WIRE_BYTES,
    maxInputLineBytes: NATIVE_FS_GUARD_MAX_LINE_BYTES,
    maxLineBytes: NATIVE_FS_GUARD_MAX_LINE_BYTES,
    maxOutputBytes: NATIVE_FS_GUARD_MAX_OUTPUT_BYTES,
    maxStderrBytes: DEFAULT_MAX_STDERR_BYTES,
    permitLimit: DEFAULT_PERMIT_LIMIT,
    platform: process.platform,
    resolver: new NativeFsGuardResolver({
      platform: process.platform,
      resourcesRoot: options.resourcesRoot,
      target: options.target,
    }),
    shutdownGraceMs: DEFAULT_SHUTDOWN_GRACE_MS,
    target: options.target,
    totalTimeoutMs: DEFAULT_TOTAL_TIMEOUT_MS,
  });
}

function writeBestEffort(stream: Writable, value: string): Promise<void> {
  return Promise.race([
    new Promise<void>((resolve) => {
      stream.once("error", () => resolve());
      stream.write(value, () => resolve());
    }),
    new Promise<void>((resolve) => {
      const handle = setTimeout(resolve, 50);
      handle.unref();
    }),
  ]);
}

async function settlesWithin<Value>(promise: Promise<Value>, timeoutMs: number): Promise<boolean> {
  const marker = Symbol("timeout");
  return await Promise.race([
    promise.then(() => true, () => true),
    new Promise<typeof marker>((resolve) => {
      const handle = setTimeout(() => resolve(marker), timeoutMs);
      handle.unref();
    }),
  ]) !== marker;
}

function withDeadline<Value>(promise: Promise<Value>, timeoutMs: number): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    const handle = setTimeout(() => reject(failed()), timeoutMs);
    handle.unref();
    promise.then(
      (value) => { clearTimeout(handle); resolve(value); },
      (error: unknown) => { clearTimeout(handle); reject(error); },
    );
  });
}

function messageForCode(code: NativeFsGuardClientErrorCode): string {
  if (code === "NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED") {
    return "Native filesystem guard outcome acknowledgment failed";
  }
  if (code === "NATIVE_FS_GUARD_AUTHORITY_INVALID") {
    return "Native filesystem guard authority invalid";
  }
  if (code === "NATIVE_FS_GUARD_BUSY") return "Native filesystem guard busy";
  if (code === "NATIVE_FS_GUARD_RETAINED") return "Native filesystem guard retained";
  return "Native filesystem guard failed";
}

function failed(): NativeFsGuardClientError {
  return new NativeFsGuardClientError("NATIVE_FS_GUARD_FAILED");
}

function retained(): NativeFsGuardClientError {
  return new NativeFsGuardClientError("NATIVE_FS_GUARD_RETAINED");
}

function unavailable(): Error {
  return new Error("Native filesystem guard unavailable");
}
