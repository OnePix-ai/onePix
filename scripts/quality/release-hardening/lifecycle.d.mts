import type {
  LifecyclePlatform,
  LifecycleReportV1,
  RetentionFixtureV1,
} from "./lifecycle-policy.mjs";

interface RetentionProviderRecord extends RetentionFixtureV1["provider"] {
  readonly credential_configured: boolean;
}

export interface RetentionPublicApiSimulator {
  readonly history: {
    get(taskId: string): Promise<RetentionFixtureV1["history"]>;
    list(query?: unknown): Promise<readonly RetentionFixtureV1["history"][]>;
  };
  readonly providers: {
    list(): Promise<readonly RetentionProviderRecord[]>;
    setCredential(
      profileId: string,
      credential: string,
    ): Promise<{ readonly credential_configured: true }>;
    upsert(profile: RetentionFixtureV1["provider"]): Promise<RetentionProviderRecord>;
  };
  readonly resource: {
    select(taskId: string, kind?: string): Promise<{
      readonly display_name: string;
      readonly resource: {
        readonly digest: string;
        readonly id: string;
        readonly schema_version: 1;
        readonly task_id: string;
      };
    }>;
  };
  readonly settings: {
    get(): Promise<RetentionFixtureV1["settings"] | Record<string, never>>;
    update(
      settings: RetentionFixtureV1["settings"],
    ): Promise<RetentionFixtureV1["settings"]>;
  };
  readonly task: {
    prepare(): Promise<{ readonly task_id: string }>;
    start(taskId: string, input?: unknown): Promise<{ readonly task_id: string }>;
  };
  readonly templates: {
    list(): Promise<readonly RetentionFixtureV1["template"][]>;
  };
}

export function createRetentionPublicApiSimulator(input: {
  readonly onePixRoot: string;
  readonly retentionFixture: unknown;
}): Promise<RetentionPublicApiSimulator>;

export function runCurrentLifecycle(options: {
  readonly architecture?: "arm64" | "x64";
  readonly candidateSha: string;
  readonly channel: "rc" | "stable";
  readonly copyApplication?: (
    source: string,
    target: string,
    platform: LifecyclePlatform,
  ) => Promise<void>;
  readonly createSessionRoot?: () => Promise<string>;
  readonly fixturePath: string;
  readonly mode?: "current_unsigned_simulation" | "protected_candidate_simulation";
  readonly packageRoot: string;
  readonly platform: LifecyclePlatform;
  readonly priorSameChannelSignedRelease?: boolean;
  readonly removeInstallation?: (installRoot: string) => Promise<void>;
  readonly smokeInstalled?: (
    installRoot: string,
    platform: LifecyclePlatform,
    onePixRoot: string,
  ) => Promise<void>;
  readonly version: string;
}): Promise<LifecycleReportV1>;

export function resolveLifecyclePackageRoot(
  environment?: Readonly<Record<string, string | undefined>>,
): string;

export function resolveLifecycleEvidenceMode(
  environment?: Readonly<Record<string, string | undefined>>,
): "current_unsigned_simulation" | "protected_candidate_simulation";

export function runLifecycleCli(): Promise<LifecycleReportV1>;
