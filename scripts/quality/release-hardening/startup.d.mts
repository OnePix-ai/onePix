export type ReleaseHardeningStartupKind = "cold" | "warm";
export type ReleaseHardeningStartupProfileMode = "fresh" | "retained";
export type ReleaseHardeningRuntimeTarget = "darwin-arm64" | "darwin-x64" | "win32-x64";

export interface ReleaseHardeningStartupContext {
  readonly kind: ReleaseHardeningStartupKind;
  readonly launchIndex: number;
  readonly profileMode: ReleaseHardeningStartupProfileMode;
}

export interface ReleaseHardeningStartupReadiness {
  readonly closed_preload_health: true;
  readonly production_template_catalog: true;
  readonly trusted_renderer_mount: true;
  readonly utility_ready: true;
}

export interface ReleaseHardeningStartupLaunchObservation {
  readonly duration_ms: number;
  readonly launch_index: number;
  readonly profile_mode: ReleaseHardeningStartupProfileMode;
  readonly readiness: ReleaseHardeningStartupReadiness;
  readonly ready_ns: string;
  readonly started_ns: string;
}

export interface ReleaseHardeningStartupSummary {
  readonly max_ms: number;
  readonly p95_ms: number;
  readonly pass: true;
}

export interface ReleaseHardeningStartupReport {
  readonly candidate_sha: string;
  readonly cold_launches: readonly ReleaseHardeningStartupLaunchObservation[];
  readonly external_request_count: 0;
  readonly orphan_process_count: 0;
  readonly paid_operation_count: 0;
  readonly protocol: typeof RELEASE_HARDENING_STARTUP_PROTOCOL;
  readonly readiness_signals: typeof RELEASE_HARDENING_STARTUP_READINESS;
  readonly runtime_target: ReleaseHardeningRuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
  readonly summary: {
    readonly cold: ReleaseHardeningStartupSummary;
    readonly warm: ReleaseHardeningStartupSummary;
  };
  readonly warm_launches: readonly ReleaseHardeningStartupLaunchObservation[];
}

export const RELEASE_HARDENING_STARTUP_PROTOCOL: Readonly<{
  cold_launches: 10;
  max_launch_ms: 20_000;
  p95_launch_ms: 15_000;
  warm_launches: 10;
}>;

export const RELEASE_HARDENING_STARTUP_READINESS: readonly [
  "trusted_renderer_mount",
  "closed_preload_health",
  "utility_ready",
  "production_template_catalog",
];

export function createStartupReport(value: unknown): ReleaseHardeningStartupReport;

export function resolveReleaseHardeningStartupExecutable(
  target: ReleaseHardeningRuntimeTarget,
  environment?: Readonly<Record<string, string | undefined>>,
): string;

export function releaseHardeningStartupEnvironment(
  platform: NodeJS.Platform,
  profilePath: string,
  environment?: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>>;

export function runStartupProtocol(options: {
  readonly candidateSha: string;
  readonly cleanup: (
    context: ReleaseHardeningStartupContext,
  ) => Promise<void | { readonly orphan_process_count: number }>;
  readonly launch: (
    context: ReleaseHardeningStartupContext,
  ) => Promise<ReleaseHardeningStartupLaunchObservation>;
  readonly outputPath?: string;
  readonly runtimeTarget: ReleaseHardeningRuntimeTarget;
}): Promise<ReleaseHardeningStartupReport>;

export function runReleaseHardeningStartupCli(): Promise<ReleaseHardeningStartupReport>;
