export type ReleaseHardeningRuntimeTarget = "darwin-arm64" | "darwin-x64" | "win32-x64";

export interface ReleaseHardeningUpdateFixtureReport {
  readonly candidate_sha: string;
  readonly external_request_count: 0;
  readonly fixture_transport: "loopback_https";
  readonly paid_operation_count: 0;
  readonly phases: readonly [
    { readonly phase: "integration"; readonly status: "PASS" },
    { readonly phase: "renderer"; readonly status: "PASS" },
  ];
  readonly runtime_target: ReleaseHardeningRuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
}

export const RELEASE_HARDENING_UPDATE_FIXTURE_PHASES: readonly ["integration", "renderer"];

export function createUpdateFixtureReport(value: unknown): ReleaseHardeningUpdateFixtureReport;
export function parseUpdateFixtureReport(value: unknown): ReleaseHardeningUpdateFixtureReport;
export function writeUpdateFixtureReport(
  path: string,
  value: unknown,
): Promise<void>;
