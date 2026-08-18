export type LifecyclePlatform = "darwin" | "win32";
export type LifecycleTarget = "darwin-x64" | "darwin-arm64" | "win32-x64";

export interface LifecycleRoots {
  readonly installRoot: string;
  readonly onePixRoot: string;
  readonly sessionRoot: string;
}

export interface LifecycleCommand {
  readonly args: readonly string[];
  readonly executable: string;
}

export interface MacLifecycleCommandPlan {
  readonly install: readonly LifecycleCommand[];
  readonly uninstall: {
    readonly appPath: string;
    readonly retainOnePixRoot: string;
  };
}

export interface WindowsLifecycleCommandPlan {
  readonly install: readonly LifecycleCommand[];
  readonly uninstall: {
    readonly args: readonly string[];
    readonly executable: string;
    readonly perUser: true;
    readonly retainOnePixRoot: string;
  };
}

export interface RetentionFixtureV1 {
  readonly credential_reference_id: string;
  readonly history: {
    readonly status: "completed";
    readonly task_id: string;
    readonly title: string;
  };
  readonly provider: {
    readonly adapter_id: string;
    readonly display_name: string;
    readonly profile_id: string;
    readonly provider_id: string;
  };
  readonly resource: {
    readonly digest: string;
    readonly display_name: string;
    readonly id: string;
  };
  readonly schema_version: 1;
  readonly settings: {
    readonly provider_url: string;
    readonly ui_language: "zh-CN";
  };
  readonly task: {
    readonly pipeline_id: string;
    readonly task_id: string;
  };
  readonly template: {
    readonly digest: string;
    readonly id: string;
    readonly version: string;
  };
}

export type LifecyclePhase =
  | "isolated-roots"
  | "bootstrap"
  | "install"
  | "retention"
  | "upgrade"
  | "launch"
  | "rollback"
  | "reinstall"
  | "uninstall-retains-data"
  | "cleanup";

export interface LifecycleReportV1 {
  readonly candidate_sha: string;
  readonly channel: "rc" | "stable";
  readonly local_status: "PASS";
  readonly mode: "current_unsigned_simulation" | "protected_candidate_simulation";
  readonly phases: readonly {
    readonly phase: LifecyclePhase;
    readonly protected_user_data:
      | "BASELINE"
      | "UNCHANGED"
      | "DESTROYED_TEST_FIXTURE";
    readonly status: "PASS";
  }[];
  readonly retention: {
    readonly credential_reference: true;
    readonly history: true;
    readonly imported_resource: true;
    readonly provider_metadata: true;
    readonly settings: true;
    readonly task: true;
    readonly template: true;
  };
  readonly schema_version: 1;
  readonly target: LifecycleTarget;
  readonly trusted_status: "TRUSTED_DEFERRED";
  readonly version: string;
}

export const lifecycleBootstrapVersion: "0.0.0-release-hardening-bootstrap.1";
export const lifecyclePhaseOrder: readonly LifecyclePhase[];

export function assertIsolatedLifecycleRoots(input: LifecycleRoots): LifecycleRoots;

export function createLifecycleCommandPlan(input: LifecycleRoots & {
  readonly artifactKind: "dmg" | "zip";
  readonly artifactPath: string;
  readonly mountRoot: string;
  readonly platform: "darwin";
}): MacLifecycleCommandPlan;

export function createLifecycleCommandPlan(input: LifecycleRoots & {
  readonly artifactKind: "nsis";
  readonly artifactPath: string;
  readonly platform: "win32";
}): WindowsLifecycleCommandPlan;

export function evaluateBootstrapPolicy(input: {
  readonly channel: "rc" | "stable";
  readonly priorSameChannelSignedRelease: boolean;
  readonly version: string;
}): {
  readonly artifact_manifest: false;
  readonly attestation: false;
  readonly distributable: false;
  readonly destroy_after_lifecycle: true;
  readonly upload: false;
};

export function parseRetentionFixture(value: unknown): RetentionFixtureV1;
export function parseLifecycleReport(value: unknown): LifecycleReportV1;
