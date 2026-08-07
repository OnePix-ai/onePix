export type M8RuntimeTarget = "darwin-arm64" | "darwin-x64" | "win32-x64";

export interface M8UpdateFixtureReport {
  readonly candidate_sha: string;
  readonly external_request_count: 0;
  readonly fixture_transport: "loopback_https";
  readonly paid_operation_count: 0;
  readonly phases: readonly [
    { readonly phase: "integration"; readonly status: "PASS" },
    { readonly phase: "renderer"; readonly status: "PASS" },
  ];
  readonly runtime_target: M8RuntimeTarget;
  readonly schema_version: 1;
  readonly status: "PASS";
}

export const m8UpdateFixturePhases: readonly ["integration", "renderer"];

export function createUpdateFixtureReport(value: unknown): M8UpdateFixtureReport;
export function parseUpdateFixtureReport(value: unknown): M8UpdateFixtureReport;
export function writeUpdateFixtureReport(
  path: string,
  value: unknown,
): Promise<void>;
