export type M8StartupKind = "cold" | "warm";
export type M8StartupProfileMode = "fresh" | "retained";
export type M8RuntimeTarget = "darwin-arm64" | "darwin-x64" | "win32-x64";

export interface M8StartupContext {
  readonly kind: M8StartupKind;
  readonly launchIndex: number;
  readonly profileMode: M8StartupProfileMode;
}

export interface M8StartupReadiness {
  readonly closed_preload_health: true;
  readonly production_template_catalog: true;
  readonly trusted_renderer_mount: true;
  readonly utility_ready: true;
}

export interface M8StartupLaunchObservation {
  readonly duration_ms: number;
  readonly launch_index: number;
  readonly profile_mode: M8StartupProfileMode;
  readonly readiness: M8StartupReadiness;
  readonly ready_ns: string;
  readonly started_ns: string;
}

export interface M8StartupSummary {
  readonly max_ms: number;
  readonly p95_ms: number;
  readonly pass: true;
}

export interface M8StartupReport {
  readonly candidate_sha: string;
  readonly cold_launches: readonly M8StartupLaunchObservation[];
  readonly external_request_count: 0;
  readonly orphan_process_count: 0;
  readonly paid_operation_count: 0;
  readonly protocol: typeof m8StartupProtocol;
  readonly readiness_signals: typeof m8StartupReadiness;
  readonly runtime_target: M8RuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
  readonly summary: {
    readonly cold: M8StartupSummary;
    readonly warm: M8StartupSummary;
  };
  readonly warm_launches: readonly M8StartupLaunchObservation[];
}

export const m8StartupProtocol: Readonly<{
  cold_launches: 10;
  max_launch_ms: 20_000;
  p95_launch_ms: 15_000;
  warm_launches: 10;
}>;

export const m8StartupReadiness: readonly [
  "trusted_renderer_mount",
  "closed_preload_health",
  "utility_ready",
  "production_template_catalog",
];

export function createStartupReport(value: unknown): M8StartupReport;

export function resolveM8StartupExecutable(
  target: M8RuntimeTarget,
  environment?: Readonly<Record<string, string | undefined>>,
): string;

export function runStartupProtocol(options: {
  readonly candidateSha: string;
  readonly cleanup: (
    context: M8StartupContext,
  ) => Promise<void | { readonly orphan_process_count: number }>;
  readonly launch: (
    context: M8StartupContext,
  ) => Promise<M8StartupLaunchObservation>;
  readonly outputPath?: string;
  readonly runtimeTarget: M8RuntimeTarget;
}): Promise<M8StartupReport>;

export function runM8StartupCli(): Promise<M8StartupReport>;
