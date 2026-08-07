// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { createM5EMediaSubject } from "../../scripts/m5e/media-evidence.mjs";

export type M5EMediaRcWorkPhase =
  | "authentication"
  | "submission"
  | "polling"
  | "download"
  | "decode"
  | "cleanup";

type RuntimePhase = "polling" | "download" | "decode";
type PhaseStatus = "FAILED" | "NOT_RUN" | "PASSED";

export interface M5EMediaRcOutput {
  readonly bytes: number;
  readonly container: string;
  readonly duration_ms: number;
  readonly height: number;
  readonly mime_type: string;
  readonly sha256: string;
  readonly video_codec: string;
  readonly width: number;
}

export interface M5EMediaRcInput {
  readonly apiKey: string | undefined;
  readonly budgetApproved: boolean;
  readonly candidate: string;
}

export interface M5EMediaRcExecutionContext {
  readonly credential: Uint8Array;
  readonly recordExternalConnection: () => void;
  readonly runAcceptedSubmission: (operation: () => Promise<void>) => Promise<void>;
  readonly runPhase: <T>(phase: RuntimePhase, operation: () => Promise<T>) => Promise<T>;
}

export interface M5EMediaRcDependencies {
  readonly cleanup: () => Promise<void>;
  readonly executeDashScope: (
    context: M5EMediaRcExecutionContext,
  ) => Promise<M5EMediaRcOutput>;
  readonly now?: () => Date;
}

export interface M5EMediaRcPhase {
  readonly elapsed_ms: number;
  readonly name: "preflight" | M5EMediaRcWorkPhase;
  readonly status: PhaseStatus;
}

export interface M5EMediaRcSubject {
  readonly external_connections: number;
  readonly output: M5EMediaRcOutput | null;
  readonly paid_operations: number;
  readonly phases: readonly M5EMediaRcPhase[];
  readonly safe_reason: "budget-not-approved" | "credential-unavailable" | "phase-failed" | null;
  readonly terminal_status: "BUDGET_BLOCKED" | "FAILED" | "PASSED" | "SKIPPED";
  readonly [key: string]: unknown;
}

interface MutablePhase {
  elapsed_ms: number;
  readonly name: "preflight" | M5EMediaRcWorkPhase;
  status: PhaseStatus;
}

const phaseNames = [
  "preflight",
  "authentication",
  "submission",
  "polling",
  "download",
  "decode",
  "cleanup",
] as const;

const phaseIndex = Object.freeze(Object.fromEntries(
  phaseNames.map((name, index) => [name, index]),
) as Record<(typeof phaseNames)[number], number>);

export class M5EMediaRcPhaseError extends Error {
  readonly phase: M5EMediaRcWorkPhase;

  constructor(phase: M5EMediaRcWorkPhase) {
    super("M5E media RC phase failed");
    this.name = "M5EMediaRcPhaseError";
    this.phase = phase;
  }
}

function timestamp(now: () => Date): Date {
  const value = now();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("M5E media RC clock is invalid");
  }
  return new Date(value.getTime());
}

function elapsed(started: Date, completed: Date): number {
  const value = completed.getTime() - started.getTime();
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function freshPhases(): MutablePhase[] {
  return phaseNames.map((name) => ({ elapsed_ms: 0, name, status: "NOT_RUN" }));
}

export async function runM5EMediaRc(
  input: M5EMediaRcInput,
  dependencies: M5EMediaRcDependencies,
): Promise<M5EMediaRcSubject> {
  const now = dependencies.now ?? (() => new Date());
  const started = timestamp(now);
  const phases = freshPhases();
  let externalConnections = 0;
  let paidOperations = 0;
  let output: M5EMediaRcOutput | null = null;
  let failed = false;

  const mark = (
    phase: (typeof phaseNames)[number],
    status: Exclude<PhaseStatus, "NOT_RUN">,
    startedAt: Date,
  ) => {
    const target = phases[phaseIndex[phase]]!;
    if (target.status !== "NOT_RUN") throw new M5EMediaRcPhaseError(phase as M5EMediaRcWorkPhase);
    target.elapsed_ms = elapsed(startedAt, timestamp(now));
    target.status = status;
  };

  const build = (
    terminalStatus: "BUDGET_BLOCKED" | "FAILED" | "PASSED" | "SKIPPED",
    safeReason: "budget-not-approved" | "credential-unavailable" | "phase-failed" | null,
  ): M5EMediaRcSubject => createM5EMediaSubject({
    candidate: input.candidate,
    completedAt: timestamp(now).toISOString(),
    externalConnections,
    output: terminalStatus === "PASSED" ? output : null,
    paidOperations,
    phases,
    safeReason,
    startedAt: started.toISOString(),
    terminalStatus,
  }) as M5EMediaRcSubject;

  const preflightStarted = timestamp(now);
  mark("preflight", "PASSED", preflightStarted);
  if (input.budgetApproved !== true) return build("BUDGET_BLOCKED", "budget-not-approved");
  if (typeof input.apiKey !== "string" || input.apiKey.length === 0) {
    return build("SKIPPED", "credential-unavailable");
  }

  const credential = new TextEncoder().encode(input.apiKey);
  const recordExternalConnection = () => {
    if (externalConnections >= 1_000_000) throw new M5EMediaRcPhaseError("submission");
    externalConnections += 1;
  };
  const runAcceptedSubmission = async (operation: () => Promise<void>) => {
    if (
      phases[phaseIndex.authentication]!.status !== "NOT_RUN" ||
      phases[phaseIndex.submission]!.status !== "NOT_RUN"
    ) throw new M5EMediaRcPhaseError("submission");
    const startedAt = timestamp(now);
    try {
      await operation();
      mark("authentication", "PASSED", startedAt);
      mark("submission", "PASSED", startedAt);
      paidOperations = 1;
    } catch (error) {
      const phase = error instanceof M5EMediaRcPhaseError && error.phase === "authentication"
        ? "authentication"
        : "submission";
      mark(phase, "FAILED", startedAt);
      throw new M5EMediaRcPhaseError(phase);
    }
  };
  const runPhase = async <T>(phase: RuntimePhase, operation: () => Promise<T>) => {
    const expectedPrevious = phase === "polling" ? "submission" : phase === "download" ? "polling" : "download";
    const startedAt = timestamp(now);
    const target = phases[phaseIndex[phase]]!;
    if (target.status === "FAILED") throw new M5EMediaRcPhaseError(phase);
    if (phases[phaseIndex[expectedPrevious]]!.status !== "PASSED") {
      if (target.status === "NOT_RUN") mark(phase, "FAILED", startedAt);
      else target.status = "FAILED";
      throw new M5EMediaRcPhaseError(phase);
    }
    try {
      const result = await operation();
      if (target.status === "NOT_RUN") {
        mark(phase, "PASSED", startedAt);
      } else {
        target.elapsed_ms += elapsed(startedAt, timestamp(now));
      }
      return result;
    } catch {
      if (target.status === "NOT_RUN") {
        mark(phase, "FAILED", startedAt);
      } else {
        target.elapsed_ms += elapsed(startedAt, timestamp(now));
        target.status = "FAILED";
      }
      throw new M5EMediaRcPhaseError(phase);
    }
  };

  try {
    try {
      output = await dependencies.executeDashScope(Object.freeze({
        credential,
        recordExternalConnection,
        runAcceptedSubmission,
        runPhase,
      }));
      if (["authentication", "submission", "polling", "download", "decode"].some((phase) =>
        phases[phaseIndex[phase as M5EMediaRcWorkPhase]]!.status !== "PASSED"
      )) {
        const firstMissing = (["authentication", "submission", "polling", "download", "decode"] as const)
          .find((phase) => phases[phaseIndex[phase]]!.status === "NOT_RUN");
        if (firstMissing !== undefined) {
          mark(firstMissing, "FAILED", timestamp(now));
        }
        failed = true;
      }
    } catch {
      failed = true;
      if (phases.slice(1, 6).every(({ status }) => status !== "FAILED")) {
        const unfinished = (["authentication", "submission", "polling", "download", "decode"] as const)
          .find((phase) => phases[phaseIndex[phase]]!.status === "NOT_RUN");
        if (unfinished !== undefined) {
          mark(unfinished, "FAILED", timestamp(now));
        } else {
          phases[phaseIndex.decode]!.status = "FAILED";
        }
      }
    } finally {
      credential.fill(0);
    }
  } finally {
    const cleanupStarted = timestamp(now);
    try {
      await dependencies.cleanup();
      mark("cleanup", "PASSED", cleanupStarted);
    } catch {
      failed = true;
      mark("cleanup", "FAILED", cleanupStarted);
    }
  }

  if (failed) return build("FAILED", "phase-failed");
  try {
    return build("PASSED", null);
  } catch {
    const decodePhase = phases[phaseIndex.decode]!;
    decodePhase.status = "FAILED";
    output = null;
    return build("FAILED", "phase-failed");
  }
}
