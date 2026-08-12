import type { ReleaseHardeningUpdateFixtureReport, ReleaseHardeningRuntimeTarget } from "./update-report.mjs";

export interface ReleaseHardeningGatePhaseDefinition {
  readonly args: readonly string[];
  readonly command: string;
  readonly id: string;
}

export interface ReleaseHardeningGateResult {
  readonly candidate_sha: string;
  readonly local_status: "LOCAL_FAIL" | "LOCAL_PASS";
  readonly phases: readonly Array<{
    readonly phase: string;
    readonly status: "FAIL" | "PASS";
  }>;
  readonly schema_version: 1;
  readonly trusted_status: "TRUSTED_DEFERRED";
}

export const RELEASE_HARDENING_GATE_PHASES: readonly ReleaseHardeningGatePhaseDefinition[];

export function isReleaseHardeningOwnedProcessLine(
  line: string,
  repositoryRoot: string,
): boolean;

export function resolveReleaseHardeningContractPaths(
  repositoryRoot: string,
): Promise<readonly string[]>;

export function runReleaseHardeningUpdateFixturePhase(options?: {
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
  readonly runtimeTarget?: ReleaseHardeningRuntimeTarget;
  readonly writeEvidence?: (
    path: string,
    report: ReleaseHardeningUpdateFixtureReport,
  ) => Promise<void>;
}): Promise<ReleaseHardeningUpdateFixtureReport>;

export function runReleaseHardeningGate(options?: {
  readonly evidencePath?: string;
  readonly inspectCandidate?: (
    repositoryRoot: string,
  ) => Promise<{ readonly candidate: string; readonly clean: boolean }>;
  readonly inspectProcesses?: (repositoryRoot: string) => Promise<readonly string[]>;
  readonly now?: () => Date;
  readonly phaseDefinitions?: readonly ReleaseHardeningGatePhaseDefinition[];
  readonly repositoryRoot?: string;
  readonly run?: (
    command: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<unknown>;
  readonly validatePhaseEvidence?: (
    phase: ReleaseHardeningGatePhaseDefinition,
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
}): Promise<ReleaseHardeningGateResult>;
