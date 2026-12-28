import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { nativeFileIdentitySchema } from "@onepix/domain";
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
  type NativeFsGuardExecutionMode,
  type NativeFsGuardLaunchRequest,
  type ResolvedNativeFsGuardChild,
} from "./resolver.js";

const DEFAULT_PERMIT_LIMIT = 4;
// Execution owners live across provider waits. Their bounded pool must not
// consume the short mutation permits required to save accepted job receipts.
const DEFAULT_EXECUTION_PERMIT_LIMIT = 64;
const DEFAULT_IDLE_TIMEOUT_MS = 2_000;
// Terminal publication replies follow full-tree verification and may also require fsync.
const PUBLICATION_TERMINAL_TIMEOUT_MS = 30_000;
const PUBLICATION_LEASE_WAIT_MS = 30_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 500;
// Matches the native EXECUTION_HEARTBEAT_TIMEOUT for an already held lock.
// Handshake, release and file mutation frames retain their shorter bounds.
const EXECUTION_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 10 * 60 * 1_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 1_000;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1_024;
let activeNativeHelpers = 0;
let activeExecutionHelpers = 0;

export type NativeFsGuardClientErrorCode =
  | "NATIVE_FS_GUARD_ACKNOWLEDGMENT_FAILED"
  | "NATIVE_FS_GUARD_AUTHORITY_INVALID"
  | "NATIVE_FS_GUARD_BUSY"
  | "NATIVE_FS_GUARD_EXECUTION_LOST"
  | "NATIVE_FS_GUARD_FAILED"
  | "NATIVE_FS_GUARD_RETAINED";

export class NativeFsGuardClientError extends Error {
  readonly code: NativeFsGuardClientErrorCode;
  readonly loss: NativeExecutionLeaseLoss | undefined;

  constructor(code: NativeFsGuardClientErrorCode, loss?: NativeExecutionLeaseLoss) {
    super(messageForCode(code));
    this.name = "NativeFsGuardClientError";
    this.code = code;
    this.loss = loss === undefined ? undefined : Object.freeze({...loss});
  }
}

/** Fixed protocol facts only; never native output text, paths or error messages. */
export interface NativeExecutionLeaseLoss {
  readonly reason: "keepalive" | "unexpected_output" | "helper_exit" | "release";
  readonly heartbeat_gap_ms: number;
  readonly next_input_sequence: number;
  readonly next_output_sequence: number;
  readonly received_type?: "failed" | "retained";
  readonly received_sequence?: number;
  readonly native_code?: NativeFsGuardCode;
  readonly occurred_at_ms?: number;
  readonly keepalive_started_gap_ms?: number;
  readonly keepalive_phase?: "idle" | "send" | "ack";
  readonly transport_code?: "EPIPE" | "ECONNRESET" | "ERR_STREAM_DESTROYED";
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
  readonly expectedRootIdentity?: string;
  readonly outputOwnerTaskId?: string;
  readonly manifestSha256: string;
  readonly operation: "probe" | "publish" | "reconcile";
  readonly projectId: string;
  readonly projectRoot: string;
  readonly slot: number;
  readonly taskId: string;
}

export type NativeFsGuardOutcome =
  | Readonly<{
    attemptId: string;
    manifestSha256: string;
    status: "exact-publication-proof" | "committed";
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
  readonly signal: AbortSignal;
  release(): Promise<void>;
  verifyActive(): Promise<void>;
}

interface ProductionOptions {
  readonly executionMode: NativeFsGuardExecutionMode;
  readonly leaseRoot: string;
  readonly resourcesRoot: string;
  readonly target: NativeFsGuardRuntimeTarget;
}

interface ClientSettings {
  readonly idleTimeoutMs: number;
  readonly leaseRoot: string;
  readonly maxInputBytes: number;
  readonly maxInputLineBytes: number;
  readonly maxLineBytes: number;
  readonly maxOutputBytes: number;
  readonly maxStderrBytes: number;
  readonly permitLimit: number;
  readonly resolver: NativeFsGuardResolver;
  readonly shutdownGraceMs: number;
  readonly totalTimeoutMs: number;
}

type NativeFsGuardChild = ResolvedNativeFsGuardChild;

interface LeaseRecord {
  readonly authority: object;
  readonly execution: boolean;
  consumed: boolean;
  readonly controller: AbortController;
  disposed: boolean;
  lane: Promise<void>;
  lastAcknowledgmentAt: number;
  keepalivePhase: "idle" | "send" | "ack";
  keepaliveStartedGap: number;
  loss: Promise<void> | undefined;
  nextInputSequence: number;
  nextOutputSequence: number;
  readonly owner: NativeFsGuardClient;
  permitReleased: boolean;
  phase: "active" | "lost" | "released" | "releasing";
  readonly process: RunningNativeProcess;
  readonly releasePermit: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const leaseRecords = new WeakMap<object, LeaseRecord>();

export class NativeFsGuardClient {
  readonly #identity = Object.freeze({});
  readonly #settings: ClientSettings;

  constructor(options: ProductionOptions) {
    if (
      !hasExactKeys(options, ["executionMode", "leaseRoot", "resourcesRoot", "target"]) ||
      (options.executionMode !== "development" && options.executionMode !== "packaged")
    ) throw unavailable();
    if (!isAbsolute(options.leaseRoot) || !isAbsolute(options.resourcesRoot)) throw unavailable();
    this.#settings = productionSettings(options);
  }

  async publish(
    request: NativeFsGuardPublishRequest,
    artifacts: readonly NativeFsGuardArtifact[],
    acknowledgeOutcome: NativeFsGuardAcknowledgeOutcome,
  ): Promise<NativeFsGuardOutcome> {
    const deadline = performance.now() + PUBLICATION_LEASE_WAIT_MS;
    for (let backoff = 100; ; backoff = Math.min(backoff * 2, 1_000)) {
      const outcome = await this.#tryPublish(request, artifacts, acknowledgeOutcome);
      if (outcome !== undefined) return outcome;
      if (performance.now() + backoff >= deadline) throw new NativeFsGuardClientError("NATIVE_FS_GUARD_BUSY");
      await delay(backoff);
    }
  }

  async #tryPublish(
    request: NativeFsGuardPublishRequest,
    artifacts: readonly NativeFsGuardArtifact[],
    acknowledgeOutcome: NativeFsGuardAcknowledgeOutcome,
  ): Promise<NativeFsGuardOutcome | undefined> {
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
        output_owner_task_id: request.outputOwnerTaskId ?? request.taskId,
        type: "publish",
      });
      const lease = await process.nextFrame();
      // Separate CLI processes can finish in the same project together. Only
      // this explicit rejection proves no slot was reserved and no bytes sent.
      if (lease.frame_sequence === 1 && lease.type === "failed" && lease.code === "LEASE_BUSY") {
        await process.waitForCleanExit(false);
        return undefined;
      }
      assertFrameType(lease, "lease-acquired", 1);
      if (request.expectedRootIdentity !== undefined && lease.root_identity !== request.expectedRootIdentity) throw failed();
      slotMightExist = request.operation === "publish";
      await process.boundHook(request.afterLeaseAcquired);
      await process.send({
        artifacts: specifications,
        frame_sequence: 2,
        type: request.operation === "publish" ? "manifest" : request.operation,
      });
      const outcome = request.operation !== "publish"
        ? await receiveProbeOutcome(process, request)
        : await streamPublication(process, request, artifacts, specifications);
      await process.waitForCleanExit(outcome.status === "committed" || outcome.status === "exact-publication-proof");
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

  async acquireExecutionLease(key: string): Promise<ProjectMutationLease> {
    if(!/^(?:task|task_session)_[a-z0-9]{26}$/u.test(key))throw failed();
    return this.#acquireLease({projectId:key}, "execution");
  }
  async acquireLease(request: NativeFsGuardAcquireLeaseRequest): Promise<ProjectMutationLease> { return this.#acquireLease(request,"lease"); }
  async #acquireLease(request: NativeFsGuardAcquireLeaseRequest, command:"lease"|"execution"): Promise<ProjectMutationLease> {
    const releasePermit = command === "execution"
      ? reservePermit(DEFAULT_EXECUTION_PERMIT_LIMIT, "execution")
      : reservePermit(this.#configuration().permitLimit);
    let process: RunningNativeProcess | undefined;
    try {
      if (!isIdentifier(request.projectId)) throw failed();
      const settings = this.#configuration();
      process = await this.#startProcess([command, "--lease-root", settings.leaseRoot]);
      await process.send({
        frame_sequence: 0,
        protocol_version: NATIVE_FS_GUARD_PROTOCOL_VERSION,
        type: "hello",
      });
      assertReady(await process.nextFrame(), 0);
      await process.send({ frame_sequence: 1, project_id: request.projectId, type: "lease" });
      const acquired=await process.nextFrame();
      if(acquired.type==="failed"&&acquired.code==="LEASE_BUSY")throw new NativeFsGuardClientError("NATIVE_FS_GUARD_BUSY");
      assertFrameType(acquired, "lease-acquired", 1);
      if (process.hasUnexpectedOutput()) throw failed();
      const controller = new AbortController();
      const lease = Object.create(null) as ProjectMutationLease;
      Object.defineProperties(lease, {
        release: {
          enumerable: false,
          value: () => this.releaseLease(lease),
        },
        signal: {
          enumerable: false,
          value: controller.signal,
        },
        verifyActive: {
          enumerable: false,
          value: () => this.#verifyLease(lease),
        },
      });
      Object.freeze(lease);
      const record: LeaseRecord = {
        authority: lease as object,
        execution: command === "execution",
        consumed: false,
        controller,
        disposed: false,
        lane: Promise.resolve(),
        lastAcknowledgmentAt: performance.now(),
        keepalivePhase: "idle",
        keepaliveStartedGap: 0,
        loss: undefined,
        nextInputSequence: 2,
        nextOutputSequence: 2,
        owner: this,
        permitReleased: false,
        phase: "active",
        process,
        releasePermit,
        timer: undefined,
      };
      leaseRecords.set(lease, record);
      process.watchUnexpectedOutput(() => {
        if (record.phase === "active") void markLeaseLost(record,"unexpected_output");
      });
      scheduleLeaseKeepalive(record);
      observeLeaseExit(record);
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
    stopLeaseScheduling(record);
    if (record.phase === "lost") {
      await record.loss;
      throw failed();
    }
    record.phase = "releasing";
    try {
      await record.lane;
      if (leaseIsLost(record)) throw failed();
      const inputSequence = record.nextInputSequence++;
      const acknowledgment = record.process.nextFrame();
      void acknowledgment.catch(() => undefined);
      await record.process.send({ frame_sequence: inputSequence, type: "release" });
      const outputSequence = record.nextOutputSequence++;
      assertFrameType(await acknowledgment, "released", outputSequence);
      await record.process.waitForCleanExit(true);
      record.phase = "released";
      finalizeLease(record);
    } catch {
      await markLeaseLost(record,"release");
      throw failed();
    }
  }

  async #verifyLease(lease: ProjectMutationLease): Promise<void> {
    const record = leaseRecords.get(lease as object);
    if (record === undefined || record.owner !== this) {
      throw new NativeFsGuardClientError("NATIVE_FS_GUARD_AUTHORITY_INVALID");
    }
    if (record.phase !== "active") {
      await record.loss;
      throw failed();
    }
    clearLeaseTimer(record);
    const verification = enqueueLeaseKeepalive(record);
    void verification.then(
      () => scheduleLeaseKeepalive(record),
      () => undefined,
    );
    return await verification;
  }

  #configuration(): ClientSettings {
    return this.#settings;
  }

  async #startProcess(argv: readonly string[]): Promise<RunningNativeProcess> {
    const settings = this.#configuration();
    const resolver = settings.resolver;
    const authority = await resolver.resolveForClient(this.#identity);
    return RunningNativeProcess.start({
      argv,
      launch: (request) => resolver.launchForClient(authority, this.#identity, request),
      settings,
    });
  }
}

function scheduleLeaseKeepalive(record: LeaseRecord): void {
  if (record.phase !== "active" || record.timer !== undefined) return;
  record.timer = setTimeout(() => {
    record.timer = undefined;
    if (record.phase !== "active") return;
    void enqueueLeaseKeepalive(record).then(
      () => scheduleLeaseKeepalive(record),
      () => undefined,
    );
  }, DEFAULT_KEEPALIVE_INTERVAL_MS);
  record.timer.unref();
}

function enqueueLeaseKeepalive(record: LeaseRecord): Promise<void> {
  const command = record.lane.then(async () => {
    if (record.phase !== "active" && record.phase !== "releasing") throw failed();
    record.keepaliveStartedGap=boundedGap(record.lastAcknowledgmentAt);
    record.keepalivePhase="send";
    const inputSequence = record.nextInputSequence++;
    const sentAt = performance.now();
    const acknowledgment = record.process.nextFrame(record.execution ? EXECUTION_HEARTBEAT_TIMEOUT_MS : undefined);
    void acknowledgment.catch(() => undefined);
    await record.process.send({ frame_sequence: inputSequence, type: "keepalive" });
    record.keepalivePhase="ack";
    const outputSequence = record.nextOutputSequence++;
    assertFrameType(await acknowledgment, "lease-alive", outputSequence);
    // A stalled event loop can deliver a buffered reply before its overdue timer.
    const receivedAt = performance.now();
    if (record.execution && receivedAt - sentAt >= EXECUTION_HEARTBEAT_TIMEOUT_MS) throw failed();
    record.lastAcknowledgmentAt = receivedAt;
    if (leaseIsLost(record) || record.process.hasUnexpectedOutput()) throw failed();
    record.keepalivePhase="idle";
  });
  const observed = command.catch(async error => {
    await markLeaseLost(record,"keepalive",error);
    throw failed();
  });
  record.lane = observed.catch(() => undefined);
  return observed;
}

function observeLeaseExit(record: LeaseRecord): void {
  void record.process.observeExit().then(
    () => {
      if (record.phase === "active") void markLeaseLost(record,"helper_exit");
    },
    () => {
      if (record.phase === "active") void markLeaseLost(record,"helper_exit");
    },
  );
}

function stopLeaseScheduling(record: LeaseRecord): void {
  clearLeaseTimer(record);
}

function clearLeaseTimer(record: LeaseRecord): void {
  if (record.timer === undefined) return;
  clearTimeout(record.timer);
  record.timer = undefined;
}

function markLeaseLost(record: LeaseRecord, reason: NativeExecutionLeaseLoss["reason"], error?:unknown): Promise<void> {
  if (record.loss !== undefined) return record.loss;
  if (record.phase === "released") return Promise.resolve();
  record.phase = "lost";
  stopLeaseScheduling(record);
  const loss = Promise.resolve().then(async () => {
    try {
      await record.process.abortAndWait();
    } catch {
      // Loss cleanup is deliberately non-rejecting; callers receive one fixed error.
    } finally {
      finalizeLease(record);
    }
  });
  record.loss = loss;
  record.controller.abort(record.execution ? new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST",{
    reason,
    heartbeat_gap_ms:boundedGap(record.lastAcknowledgmentAt),
    occurred_at_ms:Date.now(),keepalive_started_gap_ms:record.keepaliveStartedGap,keepalive_phase:record.keepalivePhase,
    next_input_sequence:record.nextInputSequence,
    next_output_sequence:record.nextOutputSequence,
    ...record.process.terminalEvidence(),
    ...transportEvidence(error),
  }) : undefined);
  return loss;
}

function boundedGap(start:number):number {return Math.min(86_400_000,Math.max(0,Math.round(performance.now()-start)));}
function transportEvidence(error:unknown):Pick<NativeExecutionLeaseLoss,"transport_code"> {
  try {
    const code=error instanceof Error?Reflect.get(error,"code"):undefined;
    return code==="EPIPE"||code==="ECONNRESET"||code==="ERR_STREAM_DESTROYED"?{transport_code:code}:{};
  } catch {return {};}
}

function finalizeLease(record: LeaseRecord): void {
  if (record.disposed) return;
  record.disposed = true;
  stopLeaseScheduling(record);
  record.process.dispose();
  leaseRecords.delete(record.authority);
  finalizeLeasePermit(record);
}

function finalizeLeasePermit(record: LeaseRecord): void {
  if (record.permitReleased) return;
  record.permitReleased = true;
  record.releasePermit();
}

function leaseIsLost(record: LeaseRecord): boolean {
  return record.phase === "lost";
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
  const terminal = await process.nextFrame(PUBLICATION_TERMINAL_TIMEOUT_MS);
  return parsePublishTerminal(terminal, outputSequence, request);
}

async function receiveProbeOutcome(
  process: RunningNativeProcess,
  request: NativeFsGuardPublishRequest,
): Promise<NativeFsGuardOutcome> {
  return parsePublishTerminal(await process.nextFrame(PUBLICATION_TERMINAL_TIMEOUT_MS), 2, request);
}

function parsePublishTerminal(
  frame: NativeFsGuardOutputFrame,
  sequence: number,
  request: NativeFsGuardPublishRequest,
): NativeFsGuardOutcome {
  if (frame.frame_sequence !== sequence) throw failed();
  if (frame.type === "committed" || frame.type === "exact-publication-proof") {
    if (
      (request.operation !== "probe" && frame.type !== "committed") ||
      (request.operation === "probe" && frame.type !== "exact-publication-proof")
    ) throw failed();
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
  readonly #executionLease: boolean;
  #inputSequenceClosed = false;
  #inputBytes = 0;
  #nextInputSequence = 0;
  #settled = false;
  #abortCompletion: Promise<void> | undefined;
  readonly #startedAt = Date.now();

  private constructor(child: NativeFsGuardChild, settings: ClientSettings, executionLease: boolean) {
    this.#child = child;
    this.#settings = settings;
    this.#executionLease = executionLease;
    this.#frames = new FrameChannel(child.output, child.stderr, settings);
  }

  static async start(input: {
    readonly argv: readonly string[];
    readonly launch: (request: NativeFsGuardLaunchRequest) => Promise<NativeFsGuardChild>;
    readonly settings: ClientSettings;
  }): Promise<RunningNativeProcess> {
    const baseInvocation: NativeFsGuardLaunchRequest = Object.freeze({
      argv: Object.freeze([...input.argv]),
      options: Object.freeze({
        detached: false,
        env: Object.freeze({ LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }),
        shell: false,
        stdio: Object.freeze(["pipe", "pipe", "pipe"] as const),
        windowsHide: true,
      }),
    });
    return new RunningNativeProcess(await input.launch(baseInvocation), input.settings, input.argv[0] === "execution");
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
    }), frame.type === "keepalive" ? EXECUTION_HEARTBEAT_TIMEOUT_MS : undefined);
  }

  async nextFrame(timeoutMs = this.#settings.idleTimeoutMs): Promise<NativeFsGuardOutputFrame> {
    const line = await this.#bounded(this.#frames.next(timeoutMs), timeoutMs);
    const frame = parseNativeFsGuardOutputFrame(line);
    if (this.#executionLease && frame.type === "lease-alive") {
      // An execution owner has no whole-process lifetime. Bound each acknowledged
      // exchange; healthy keepalives must not exhaust a publication payload quota.
      this.#frames.resetAcknowledgedBudget();
      this.#inputBytes = 0;
    }
    return frame;
  }

  hasUnexpectedOutput(): boolean {
    return this.#frames.hasUnexpectedData();
  }

  terminalEvidence(): Pick<NativeExecutionLeaseLoss,"received_type"|"received_sequence"|"native_code"> {
    return this.#frames.terminalEvidence();
  }

  observeExit(): Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>> {
    return this.#child.waitForExit();
  }

  watchUnexpectedOutput(observer: () => void): void {
    this.#frames.watchUnexpectedData(observer);
  }

  dispose(): void {
    this.#frames.dispose();
  }

  boundHook<Value>(hook: (() => Promise<Value> | Value) | undefined): Promise<Value | undefined> {
    if (hook === undefined) return Promise.resolve(undefined);
    return this.#bounded(Promise.resolve().then(hook));
  }

  async waitForCleanExit(expectSuccess: boolean): Promise<void> {
    this.#inputSequenceClosed = true;
    this.#child.input.end();
    const exit = await this.#bounded(this.#child.waitForExit());
    await this.#bounded(this.#frames.finished());
    await this.#bounded(this.#child.waitForClose());
    this.#settled = true;
    if (this.#frames.hasTrailingData() || (expectSuccess && exit.code !== 0)) throw failed();
  }

  abortAndWait(): Promise<void> {
    if (this.#abortCompletion !== undefined) return this.#abortCompletion;
    this.#abortCompletion = this.#abortAndJoin();
    return this.#abortCompletion;
  }

  async #abortAndJoin(): Promise<void> {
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
    const closed = this.#child.waitForClose();
    const graceful = await settlesWithin(closed, this.#settings.shutdownGraceMs);
    if (!graceful) {
      this.#child.kill("SIGKILL");
    }
    await closed;
    this.#settled = true;
  }

  async #bounded<Value>(operation: Promise<Value>, executionTimeoutMs = this.#settings.idleTimeoutMs): Promise<Value> {
    // Execution owns one original lock and bounds each wire exchange.
    // Payload commands retain their original whole-process deadline.
    const totalRemaining = this.#executionLease
      ? executionTimeoutMs
      : this.#settings.totalTimeoutMs - (Date.now() - this.#startedAt);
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
  #lastLine: string | undefined;
  #buffer = Buffer.alloc(0);
  #error: Error | undefined;
  #finished = false;
  #outputBytes = 0;
  readonly #lines: string[] = [];
  readonly #waiters: Array<{ reject(error: Error): void; resolve(line: string): void }> = [];
  #stderrBytes = 0;
  readonly #finishedPromise: Promise<void>;
  #finish!: () => void;
  readonly #onOutputData: (raw: Buffer | string) => void;
  readonly #onOutputEnd: () => void;
  readonly #onOutputError: () => void;
  readonly #onStderrData: (raw: Buffer | string) => void;
  readonly #onStderrError: () => void;
  readonly #output: Readable;
  readonly #settings: ClientSettings;
  readonly #stderr: Readable;
  #unexpectedData: (() => void) | undefined;

  constructor(output: Readable, stderr: Readable, settings: ClientSettings) {
    this.#output = output;
    this.#settings = settings;
    this.#stderr = stderr;
    this.#finishedPromise = new Promise((resolve) => { this.#finish = resolve; });
    this.#onOutputData = (raw) => this.#receive(Buffer.from(raw));
    this.#onStderrData = (raw) => {
      this.#stderrBytes += Buffer.byteLength(raw);
      if (this.#stderrBytes > settings.maxStderrBytes) this.#fail();
    };
    this.#onOutputEnd = () => {
      this.#finished = true;
      if (this.#buffer.byteLength !== 0) this.#fail();
      this.#rejectWaiters();
      this.#unexpectedData?.();
      this.#finish();
    };
    this.#onOutputError = () => this.#fail();
    this.#onStderrError = () => this.#fail();
    output.on("data", this.#onOutputData);
    stderr.on("data", this.#onStderrData);
    output.once("end", this.#onOutputEnd);
    output.once("error", this.#onOutputError);
    stderr.once("error", this.#onStderrError);
  }

  next(timeoutMs: number): Promise<string> {
    const line = this.#lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.#error !== undefined || this.#finished) return Promise.reject(failed());
    return withDeadline(new Promise<string>((resolve, reject) => {
      this.#waiters.push({ reject, resolve });
    }), timeoutMs);
  }

  finished(): Promise<void> {
    return this.#finishedPromise;
  }

  terminalEvidence(): Pick<NativeExecutionLeaseLoss,"received_type"|"received_sequence"|"native_code"> {
    if (this.#lastLine === undefined) return {};
    try {
      const frame=parseNativeFsGuardOutputFrame(this.#lastLine);
      return frame.type === "failed" || frame.type === "retained"
        ? {received_type:frame.type,received_sequence:frame.frame_sequence,native_code:frame.code}
        : {};
    } catch {return {};}
  }

  resetAcknowledgedBudget(): void {
    if (this.#error !== undefined || this.hasUnexpectedData()) throw failed();
    this.#outputBytes = 0;
  }

  hasTrailingData(): boolean {
    return this.#error !== undefined || this.#lines.length !== 0 || this.#buffer.byteLength !== 0;
  }

  hasUnexpectedData(): boolean {
    return this.#finished || this.hasTrailingData();
  }

  watchUnexpectedData(observer: () => void): void {
    this.#unexpectedData = observer;
    if (this.hasUnexpectedData()) observer();
  }

  dispose(): void {
    this.#unexpectedData = undefined;
    this.#output.off("data", this.#onOutputData);
    this.#output.off("end", this.#onOutputEnd);
    this.#output.off("error", this.#onOutputError);
    this.#stderr.off("data", this.#onStderrData);
    this.#stderr.off("error", this.#onStderrError);
    this.#rejectWaiters();
    this.#lines.splice(0);
    this.#buffer = Buffer.alloc(0);
    if (!this.#finished) {
      this.#finished = true;
      this.#finish();
    }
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
      this.#lastLine = line;
      if (waiter === undefined) {
        this.#lines.push(line);
        this.#unexpectedData?.();
      } else {
        waiter.resolve(line);
      }
    }
    if (this.#buffer.byteLength > this.#settings.maxLineBytes) this.#fail();
    else if (this.#buffer.byteLength > 0 && this.#waiters.length === 0) {
      this.#unexpectedData?.();
    }
  }

  #fail(): void {
    if (this.#error !== undefined) return;
    this.#error = failed();
    this.#rejectWaiters();
    this.#unexpectedData?.();
  }

  #rejectWaiters(): void {
    const error = this.#error ?? failed();
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }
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
    !isIdentifier(request.outputOwnerTaskId ?? request.taskId) ||
    (request.expectedRootIdentity !== undefined && !nativeFileIdentitySchema.safeParse(request.expectedRootIdentity).success) ||
    !isIdentifier(request.attemptId) || !isAbsolute(request.projectRoot) ||
    !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0 ||
    !Number.isInteger(request.slot) || request.slot < 0 || request.slot >= 32 ||
    !/^[a-f0-9]{64}$/u.test(request.manifestSha256) ||
    (request.operation !== "publish" && request.operation !== "probe" && request.operation !== "reconcile")
  ) throw failed();
}

function isIdentifier(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,255}$/u.test(value);
}

function reservePermit(limit: number, pool: "mutation" | "execution" = "mutation"): () => void {
  const active = pool === "execution" ? activeExecutionHelpers : activeNativeHelpers;
  if (!Number.isInteger(limit) || limit <= 0 || active >= limit) {
    throw new NativeFsGuardClientError("NATIVE_FS_GUARD_BUSY");
  }
  if (pool === "execution") activeExecutionHelpers += 1;
  else activeNativeHelpers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (pool === "execution") activeExecutionHelpers -= 1;
    else activeNativeHelpers -= 1;
  };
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
    resolver: new NativeFsGuardResolver({
      executionMode: options.executionMode,
      platform: process.platform,
      resourcesRoot: options.resourcesRoot,
      target: options.target,
    }),
    shutdownGraceMs: DEFAULT_SHUTDOWN_GRACE_MS,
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
  if (code === "NATIVE_FS_GUARD_EXECUTION_LOST") return "Native execution ownership lost";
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
