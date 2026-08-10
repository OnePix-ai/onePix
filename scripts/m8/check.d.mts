import type { M8UpdateFixtureReport, M8RuntimeTarget } from "./update-report.mjs";

export interface M8GatePhaseDefinition {
  readonly args: readonly string[];
  readonly command: string;
  readonly id: string;
}

export interface M8GateResult {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_FAIL" | "LOCAL_PASS";
  readonly phases: readonly Array<{
    readonly phase: string;
    readonly status: "FAIL" | "PASS";
  }>;
  readonly schema_version: 1;
  readonly trusted_status: "TRUSTED_DEFERRED";
}

export const M8_GATE_PHASES: readonly M8GatePhaseDefinition[];

export function isM8OwnedProcessLine(
  line: string,
  repositoryRoot: string,
): boolean;

export function resolveM8ReleaseContractPaths(
  repositoryRoot: string,
): Promise<readonly string[]>;

export function runM8UpdateFixturePhase(options?: {
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly outputPath?: string;
  readonly repositoryRoot?: string;
  readonly run?: (
    command: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<unknown>;
  readonly runtimeTarget?: M8RuntimeTarget;
  readonly writeEvidence?: (
    path: string,
    report: M8UpdateFixtureReport,
  ) => Promise<void>;
}): Promise<M8UpdateFixtureReport>;

export function runM8Gate(options?: {
  readonly evidencePath?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly inspectProcesses?: (repositoryRoot: string) => Promise<readonly string[]>;
  readonly now?: () => Date;
  readonly phaseDefinitions?: readonly M8GatePhaseDefinition[];
  readonly repositoryRoot?: string;
  readonly run?: (
    command: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<unknown>;
  readonly validatePhaseEvidence?: (
    phase: M8GatePhaseDefinition,
    context: {
      readonly candidate: string;
      readonly repositoryRoot: string;
      readonly startedAt: Date;
    },
  ) => Promise<void>;
  readonly writeEvidence?: (
    path: string,
    value: unknown,
    options: { readonly prefix: string },
  ) => Promise<void>;
}): Promise<M8GateResult>;
