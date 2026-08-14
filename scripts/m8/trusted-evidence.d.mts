import type {
  ReleaseArtifactManifestV1,
  ReleaseCandidateManifestV1,
  ReleaseRuntimeTarget,
} from "@onepix/release";

export const m8TrustedTargets: readonly [
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
];

export interface M8GitHubEvidence {
  environment: "onepix-release-approval";
  event: "workflow_dispatch";
  job: "package-target" | "aggregate-audit";
  ref: "refs/heads/main";
  repository: "OnePix-ai/onePix";
  run_attempt: number;
  run_id: number;
  sha: string;
  workflow_ref: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main";
}

export interface M8NativeFsGuardEvidence {
  byte_size: number;
  helper_file: string;
  manifest_file: string;
  manifest_sha256: string;
  protocol_version: "1.1";
  sha256: string;
  state: "verified";
  target: ReleaseRuntimeTarget;
}

export interface M8TrustedTargetRecord {
  artifact_manifest: ReleaseArtifactManifestV1;
  artifact_manifest_sha256: string;
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_sha: string;
  channel: "rc" | "stable";
  created_at: string;
  github: M8GitHubEvidence;
  notarization:
    | { schema_version: 1; state: "not_applicable" }
    | { authority: "apple_notary"; schema_version: 1; state: "verified" };
  native_fs_guard: M8NativeFsGuardEvidence;
  release_identity_sha256: string;
  reports:
    | { native_smoke_sha256: string }
    | {
        lifecycle_sha256: string;
        performance_sha256: string;
        stability_sha256: string;
        startup_sha256: string;
        update_sha256: string;
      };
  runtime_target: ReleaseRuntimeTarget;
  schema_version: 1;
  status: "PASS";
  target_verification_sha256: string;
  version: string;
}

export function parseM8GitHubEvidence(
  value: unknown,
  expectedJob: M8GitHubEvidence["job"],
  candidateSha: string,
): Readonly<M8GitHubEvidence>;
export function createM8TrustedTargetRecord(input: {
  artifact_manifest: ReleaseArtifactManifestV1;
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: M8GitHubEvidence;
  notarization: M8TrustedTargetRecord["notarization"];
  native_fs_guard: M8NativeFsGuardEvidence;
  reports: M8TrustedTargetRecord["reports"];
  target_verification_sha256: string;
}): M8TrustedTargetRecord;
export function createM8TargetEvidenceBundle(input: {
  artifact_paths: readonly string[];
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: M8GitHubEvidence;
  inventory_sha256: string;
  native_fs_guard: M8NativeFsGuardEvidence;
  notarization: M8TrustedTargetRecord["notarization"];
  output_root: string;
  release_root: string;
  report_paths:
    | { native_smoke_path: string }
    | {
        lifecycle_path: string;
        performance_path: string;
        stability_path: string;
        startup_path: string;
        update_path: string;
      };
  runtime_target: ReleaseRuntimeTarget;
  signatures: Readonly<Record<string, ReleaseArtifactManifestV1["artifacts"][number]["signature"]>>;
  target_verification_sha256: string;
  update_metadata_paths: readonly string[];
}): Promise<Readonly<{
  artifact_manifest: ReleaseArtifactManifestV1;
  record: M8TrustedTargetRecord;
}>>;
export function createM8TargetEvidenceBundleFromRequest(
  value: unknown,
): Promise<Readonly<{
  artifact_manifest: ReleaseArtifactManifestV1;
  record: M8TrustedTargetRecord;
}>>;
export function validateM8TrustedTargetRecord(
  value: unknown,
  options: { candidate_manifest: ReleaseCandidateManifestV1; now?: Date },
): M8TrustedTargetRecord;
export function validateM8TrustedTargetSet(
  values: unknown,
  options: { candidate_manifest: ReleaseCandidateManifestV1; now?: Date },
): readonly M8TrustedTargetRecord[];
export function verifyM8PublicationArtifacts(
  records: readonly M8TrustedTargetRecord[],
  files: Array<{ bytes: Uint8Array; path: string; runtime_target: ReleaseRuntimeTarget }>,
): Readonly<{ artifacts: number; targets: typeof m8TrustedTargets }>;
export function verifyM8PublicationRequest(
  value: unknown,
  options?: { readonly now?: Date },
): Promise<Readonly<{ artifacts: number; targets: typeof m8TrustedTargets }>>;
export function writeM8TrustedTargetRecord(
  path: string,
  record: M8TrustedTargetRecord,
): Promise<void>;
export function formatM8AttestationChecksums(
  subjects: Array<{ name: string; sha256: string }>,
): string;
export function writeM8AttestationChecksums(
  path: string,
  subjects: Array<{ name: string; sha256: string }>,
): Promise<void>;
export function runM8TrustedEvidenceCli(args: readonly string[]): Promise<void>;
