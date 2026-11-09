import { randomUUID } from "node:crypto";
import { mkdir, appendFile } from "node:fs/promises";
import { closeSync, openSync, writeSync } from "node:fs";
import { basename, resolve } from "node:path";
import { NativeAgentRecordLeasePort } from "../../apps/desktop/src/native-fs-guard/record-client.js";
import { configureAgentRecordLeasePort, type AgentRecordLeasePort } from "../../packages/persistence/src/agent-record-lease.js";
import { testRecordLeaseResolver } from "./configure-record-lease.js";
import { acquireNativeTestPowerGuard } from "./native-test-power-guard.js";

const base = resolve("test-results/native-evidence");
export const nativeEvidenceRoot=(requested?:string):string=>{
  const target=requested===undefined?base:resolve(requested),packets=resolve(".superpowers");
  return target===packets||target.startsWith(`${packets}/`)?base:target;
};
type ExitResult = Readonly<{ code: number | null; signal: NodeJS.Signals | null }>;
type Boundary = (event: string, metadata?: Record<string, string | number | boolean | null>) => void;

/** Independent, bounded test trace: failures latch until original children have drained. */
class NativeBoundaryTrace {
  readonly #fd: number;
  #bytes = 0;
  #rows = 0;
  #failure: unknown;
  constructor(path: string) {
    this.#fd = openSync(resolve(path, "native-boundary-events.jsonl"), "wx", 0o600);
    this.record("trace_open", { max_bytes: 67108864, max_rows: 400000 });
    if (this.#failure !== undefined) { closeSync(this.#fd); throw this.#failure; }
  }
  readonly record: Boundary = (event, metadata = {}) => {
    if (this.#failure !== undefined) return;
    try {
      const line = Buffer.from(JSON.stringify({ event, ...metadata, sequence: this.#rows, observed_at: new Date().toISOString() }) + "\n");
      if (line.length > 1024 || this.#rows >= 400000 || this.#bytes + line.length > 67108864) throw Error("native_boundary_trace_capacity_exhausted");
      let offset = 0;
      while (offset < line.length) {
        const written = writeSync(this.#fd, line, offset, line.length - offset);
        if (written <= 0) throw Error("native_boundary_trace_short_write");
        offset += written;
      }
      this.#bytes += line.length; this.#rows += 1;
    } catch (error) { this.#failure = error; }
  };
  fail(error: unknown): void { this.#failure ??= error; }
  finish(): void {
    this.record("trace_complete", { rows: this.#rows, bytes: this.#bytes });
    try { closeSync(this.#fd); } catch (error) {
      this.#failure = this.#failure === undefined ? error : new AggregateError([this.#failure, error]);
    }
    if (this.#failure !== undefined) throw this.#failure;
  }
}

function protocolMetadata(value: unknown): { byte_length: number; protocol_type: string } {
  const bytes = typeof value === "string" ? Buffer.from(value) : value instanceof Uint8Array ? Buffer.from(value) : Buffer.alloc(0);
  // Only fixed protocol vocabulary is retained; neither record bytes nor identities are logged.
  const match = /"type"\s*:\s*"(acquire|acquired|prepare|prepared|commit|committed|release|released|keepalive|delete|quarantine|result|error)"/u.exec(bytes.subarray(0, 256).toString("utf8"));
  return { byte_length: bytes.length, protocol_type: match?.[1] ?? "chunk" };
}
interface OriginalChildRow {
  readonly child_index: number;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly started_at: string;
  terminal?: { result: ExitResult; time: string } | { error: string; time: string };
}

/** Test-only observation. Durable launch/exit rows never substitute for a missing original wait. */
export class NativeEvidenceJournal {
  readonly #pending: Promise<void>[] = [];
  readonly #rows: OriginalChildRow[] = [];
  #writes: Promise<void> = Promise.resolve();
  readonly #children = new Map<number, {
    waitForExit(): Promise<ExitResult>;
    kill?(signal: NodeJS.Signals): boolean;
  }>();
  #cancelled = false;

  constructor(readonly path: string, readonly boundary?: Boundary) {}

  record(value: Record<string, unknown>): Promise<void> {
    const metadata = { journal_event: typeof value.event === "string" ? value.event.slice(0, 80) : "unknown",
      child_index: typeof value.child_index === "number" ? value.child_index : -1 };
    this.boundary?.("queue_enqueue", metadata);
    const write = this.#writes.then(async () => {
      this.boundary?.("append_begin", metadata);
      await appendFile(
      resolve(this.path, "native-child-events.jsonl"),
      JSON.stringify({ ...value, observed_at: new Date().toISOString() }) + "\n",
      );
      this.boundary?.("append_end", metadata);
    });
    this.#writes = write;
    return write;
  }

  async track(
    request: { readonly argv: readonly string[]; readonly cwd: string },
    child: { waitForExit(): Promise<ExitResult>; kill?(signal: NodeJS.Signals): boolean },
  ): Promise<void> {
    const row: OriginalChildRow = {
      child_index: this.#rows.length, argv: [...request.argv], cwd: request.cwd,
      started_at: new Date().toISOString(),
    };
    this.#rows.push(row);
    this.#children.set(row.child_index, child);
    this.boundary?.("track_registered", { child_index: row.child_index });
    const launch = this.record({ event: "launch", ...row });
    const pending = child.waitForExit().then(async result => {
      this.boundary?.("track_wait_exit", { child_index: row.child_index, code: result.code, signal: result.signal });
      this.#children.delete(row.child_index);
      row.terminal = { result, time: new Date().toISOString() };
      await launch;
      await this.record({ event: "terminal", child_index: row.child_index, terminal: row.terminal });
    }, async error => {
      this.boundary?.("track_wait_rejected", { child_index: row.child_index });
      this.#children.delete(row.child_index);
      row.terminal = { error: String(error), time: new Date().toISOString() };
      await launch;
      await this.record({ event: "wait_rejected", child_index: row.child_index, terminal: row.terminal });
    });
    this.#pending.push(pending);
    this.boundary?.("track_launch_await", { child_index: row.child_index });
    await launch;
    this.boundary?.("track_launch_end", { child_index: row.child_index });
    if (this.#cancelled) await this.#cancelChild(row.child_index, child);
  }

  async #cancelChild(index: number, child: {
    waitForExit(): Promise<ExitResult>;
    kill?(signal: NodeJS.Signals): boolean;
  }): Promise<void> {
    if (!this.#children.has(index)) return;
    if (!child.kill) throw Error("Original child cancellation handle unavailable");
    await this.record({ event: "original_child_cancel", child_index: index, signal: "SIGTERM" });
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (!this.#children.has(index)) return;
      void this.record({ event: "original_child_cancel", child_index: index, signal: "SIGKILL" });
      child.kill!("SIGKILL");
    }, 1000);
    try {
      await child.waitForExit();
    } finally {
      clearTimeout(timer);
    }
  }

  async cancelOwned(): Promise<void> {
    this.#cancelled = true;
    await Promise.all([...this.#children].map(([index, child]) => this.#cancelChild(index, child)));
    await this.flushObserved();
  }

  async flushObserved(): Promise<void> {
    let consumed = 0;
    while (consumed < this.#pending.length) {
      const current = this.#pending.slice(consumed);
      consumed += current.length;
      await Promise.all(current);
    }
    await this.#writes;
  }

  async drain(): Promise<void> {
    await this.flushObserved();
    await appendFile(resolve(this.path, "native-children.json"), JSON.stringify(this.#rows, null, 2) + "\n");
  }
}

/** Observe actual installed native children without changing launch, protocol or time budgets. */
export async function installCleanupNativeEvidence(
  name: string,
  options: {
    evidence_root?: string;
    boundary_trace?: boolean;
    wrapPort?: (port: AgentRecordLeasePort) => AgentRecordLeasePort;
  } = {},
) {
  const evidenceRoot = nativeEvidenceRoot(options.evidence_root);
  await mkdir(evidenceRoot, { recursive: true });
  const path = resolve(evidenceRoot, `${name}-${process.pid}-${Date.now()}-${randomUUID()}`);
  await mkdir(path);
  const trace = options.boundary_trace ? new NativeBoundaryTrace(path) : undefined;
  const journal = new NativeEvidenceJournal(path, trace?.record);
  await journal.record({event:"evidence_output_binding",requested_root:options.evidence_root??null,actual_root:evidenceRoot,path});
  let childIndex = 0;
  const waitObservations: Promise<void>[] = [];
  const port = new NativeAgentRecordLeasePort({
    resolveForClient: identity => testRecordLeaseResolver.resolveForClient(identity),
    launchForClient: async (authority, identity, request) => {
      const index = childIndex++;
      const metadata = { child_index: index, namespace: basename(request.argv.at(-1) ?? "unknown").slice(0, 100) };
      trace?.record("resolver_launch_begin", metadata);
      const child = await testRecordLeaseResolver.launchForClient(authority, identity, request);
      // Register/retain the launched original before optional stream instrumentation can fail.
      const tracking = journal.track({ argv: request.argv, cwd: process.cwd() }, child);
      if (trace) {
        // The resolver has already registered its original exit Promise. Observe that same Promise.
        trace.record("resolver_wait_registered", metadata);
        waitObservations.push(child.waitForExit().then(
          result => trace.record("resolver_wait_exit", { ...metadata, code: result.code, signal: result.signal }),
          () => trace.record("resolver_wait_rejected", metadata),
        ));
        try {
          const write = child.input.write;
          child.input.write = function (this: typeof child.input, ...args: unknown[]) {
            try { trace.record("protocol_input", { ...metadata, ...protocolMetadata(args[0]) }); } catch (error) { trace.fail(error); }
            return Reflect.apply(write, this, args) as boolean;
          } as typeof write;
        // Observing emit does not start flowing mode or consume data before RecordSession exists.
          const emit = child.output.emit;
          child.output.emit = function (...args: Parameters<typeof emit>) {
            try {
              if (args[0] === "data") trace.record("protocol_output", { ...metadata, ...protocolMetadata(args[1]) });
              if (args[0] === "end" || args[0] === "close") trace.record(`output_${args[0]}`, metadata);
            } catch (error) { trace.fail(error); }
            return Reflect.apply(emit, this, args) as boolean;
          };
        } catch (error) { trace.fail(error); }
      }
      await tracking;
      trace?.record("resolver_return_to_session", metadata);
      return child;
    },
  });
  configureAgentRecordLeasePort(options.wrapPort?.(port) ?? port);
  return {
    path,
    record: (value: Record<string, unknown>) => journal.record(value),
    cancelOwned: () => journal.cancelOwned(),
    drain: async () => {
      if (!trace) {
        await journal.drain();
        configureAgentRecordLeasePort(new NativeAgentRecordLeasePort(testRecordLeaseResolver));
        return;
      }
      const errors: unknown[] = [];
      try { await journal.drain(); } catch (error) { errors.push(error); }
      try { await Promise.all(waitObservations); } catch (error) { errors.push(error); }
      try { trace?.finish(); } catch (error) {
        errors.push(error);
        try { await journal.record({ event: "native_boundary_trace_failed", error: String(error) }); } catch (recordError) { errors.push(recordError); }
      }
      try { configureAgentRecordLeasePort(new NativeAgentRecordLeasePort(testRecordLeaseResolver)); } catch (error) { errors.push(error); }
      if (errors.length > 0) throw new AggregateError(errors, "Original native evidence drain failed");
    },
  };
}


/** Prospective fixture fence: cancellation still awaits the original operation and its children. */
export async function runCleanupOwnerOperation<T>(
  evidence: Parameters<typeof runFencedOwnerOperation<T>>[0],
  operation: (signal: AbortSignal) => Promise<T>,
  options: Parameters<typeof runFencedOwnerOperation<T>>[2],
): Promise<T> {
  if (!Number.isSafeInteger(options.deadline_ms) || options.deadline_ms <= 0) throw Error("Invalid fixture deadline");
  const power = await acquireNativeTestPowerGuard();
  let bodyError: unknown;
  let rejected = false;
  try {
    power.assertActive();
    if (power.childPid !== undefined) await evidence.record({ event: "owner_power_guard", child_pid: power.childPid });
    return await runFencedOwnerOperation(evidence, operation, options);
  } catch (error) {
    rejected = true; bodyError = error; throw error;
  } finally {
    const powerErrors: unknown[] = [];
    try { power.assertActive(); } catch (error) { powerErrors.push(error); }
    try { await power.release(); } catch (error) { if (!powerErrors.includes(error)) powerErrors.push(error); }
    if (powerErrors.length) {
      if (rejected) throw new AggregateError([bodyError, ...powerErrors], "native_test_power_guard_failed", { cause: bodyError });
      if (powerErrors.length === 1) throw powerErrors[0];
      throw new AggregateError(powerErrors, "native_test_power_guard_failed");
    }
  }
}

async function runFencedOwnerOperation<T>(
  evidence: {
    record(value: Record<string, unknown>): Promise<void>;
    cancelOwned?(): Promise<void>;
    drain(): Promise<void>;
  },
  operation: (signal: AbortSignal) => Promise<T>,
  options: { readonly deadline_ms: number; readonly shutdown?: () => void | Promise<void> },
): Promise<T> {
  if (!Number.isSafeInteger(options.deadline_ms) || options.deadline_ms <= 0) throw Error("Invalid fixture deadline");
  const controller = new AbortController();
  await evidence.record({ event: "owner_begin", fixture_deadline_ms: options.deadline_ms });
  let deadlineRecord: Promise<void> | undefined;
  let cancellation: Promise<void> | undefined;
  let cancellationError: unknown;
  let bodyError: unknown;
  const timer = setTimeout(() => {
    controller.abort(Error("cleanup_owner_deadline"));
    deadlineRecord = evidence.record({ event: "owner_deadline", aborted: true });
    cancellation = evidence.cancelOwned?.().catch(error => { cancellationError = error; });
  }, options.deadline_ms);
  try {
    const result = await operation(controller.signal);
    controller.signal.throwIfAborted();
    await evidence.record({ event: "owner_terminal", outcome: "resolved" });
    return result;
  } catch (error) {
    bodyError = error;
    await evidence.record({ event: "owner_terminal", outcome: "rejected", aborted: controller.signal.aborted, error: String(error) });
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    try {
      try {
        await options.shutdown?.();
        await evidence.record({ event: "owner_shutdown" });
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        await deadlineRecord;
        await cancellation;
        await evidence.drain();
        // The deadline may have fired while shutdown or the original drain was awaiting.
        await deadlineRecord;
        await cancellation;
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (cancellationError !== undefined) cleanupErrors.push(cancellationError);
      if (controller.signal.aborted && !cleanupErrors.includes(controller.signal.reason)) {
        cleanupErrors.push(controller.signal.reason);
      }
      if (cleanupErrors.length > 0) {
        try {
          await evidence.record({
            event: "owner_cleanup_failure", aborted: controller.signal.aborted,
            original_body_error: bodyError === undefined ? null : String(bodyError),
            errors: cleanupErrors.map(String),
          });
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
    } finally {
      clearTimeout(timer);
    }
    if (cleanupErrors.length > 0) {
      if (cleanupErrors.length === 1 && (bodyError === undefined || bodyError === cleanupErrors[0])) {
        throw cleanupErrors[0];
      }
      throw new AggregateError(
        bodyError === undefined ? cleanupErrors : [bodyError, ...cleanupErrors],
        cleanupErrors.map(String).join(" | "),
        { cause: bodyError },
      );
    }
  }
}
