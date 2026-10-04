import type {
  ReleaseArtifactManifestV1,
  ReleaseCandidateManifestV1,
  ReleaseRuntimeTarget,
} from "@onepix/release";

export const RELEASE_HARDENING_TRUSTED_TARGETS: readonly [
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "linux-x64",
];

export interface ReleaseHardeningGitHubEvidence {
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

export interface ReleaseHardeningNativeFsGuardEvidence {
  byte_size: number;
  helper_file: string;
  manifest_file: string;
  manifest_sha256: string;
  protocol_version: "1.1";
  sha256: string;
  state: "verified";
  target: ReleaseRuntimeTarget;
}

export interface ReleaseHardeningTrustedTargetRecord {
  artifact_manifest: ReleaseArtifactManifestV1;
  artifact_manifest_sha256: string;
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_sha: string;
  channel: "rc" | "stable";
  created_at: string;
  github: ReleaseHardeningGitHubEvidence;
  notarization:
    | { schema_version: 1; state: "not_applicable" }
    | { authority: "apple_notary"; schema_version: 1; state: "verified" };
  native_fs_guard: ReleaseHardeningNativeFsGuardEvidence;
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

export function parseReleaseHardeningGitHubEvidence(
  value: unknown,
  expectedJob: ReleaseHardeningGitHubEvidence["job"],
  candidateSha: string,
): Readonly<ReleaseHardeningGitHubEvidence>;
export function createReleaseHardeningTrustedTargetRecord(input: {
  artifact_manifest: ReleaseArtifactManifestV1;
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: ReleaseHardeningGitHubEvidence;
  notarization: ReleaseHardeningTrustedTargetRecord["notarization"];
  native_fs_guard: ReleaseHardeningNativeFsGuardEvidence;
  reports: ReleaseHardeningTrustedTargetRecord["reports"];
  target_verification_sha256: string;
}): ReleaseHardeningTrustedTargetRecord;
export function createReleaseHardeningTargetEvidenceBundle(input: {
  artifact_paths: readonly string[];
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: ReleaseHardeningGitHubEvidence;
  inventory_sha256: string;
  native_fs_guard: ReleaseHardeningNativeFsGuardEvidence;
  notarization: ReleaseHardeningTrustedTargetRecord["notarization"];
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
  record: ReleaseHardeningTrustedTargetRecord;
}>>;
export function createReleaseHardeningTargetEvidenceBundleFromRequest(
  value: unknown,
): Promise<Readonly<{
  artifact_manifest: ReleaseArtifactManifestV1;
  record: ReleaseHardeningTrustedTargetRecord;
}>>;
export function validateReleaseHardeningTrustedTargetRecord(
  value: unknown,
  options: { candidate_manifest: ReleaseCandidateManifestV1; now?: Date },
): ReleaseHardeningTrustedTargetRecord;
export function validateReleaseHardeningTrustedTargetSet(
  values: unknown,
  options: { candidate_manifest: ReleaseCandidateManifestV1; now?: Date },
): readonly ReleaseHardeningTrustedTargetRecord[];
export function verifyReleaseHardeningPublicationArtifacts(
  records: readonly ReleaseHardeningTrustedTargetRecord[],
  files: Array<{ bytes: Uint8Array; path: string; runtime_target: ReleaseRuntimeTarget }>,
): Readonly<{ artifacts: number; targets: typeof RELEASE_HARDENING_TRUSTED_TARGETS }>;
export function verifyReleaseHardeningPublicationRequest(
  value: unknown,
  options?: { readonly now?: Date },
): Promise<Readonly<{ artifacts: number; targets: typeof RELEASE_HARDENING_TRUSTED_TARGETS }>>;
export function writeReleaseHardeningTrustedTargetRecord(
  path: string,
  record: ReleaseHardeningTrustedTargetRecord,
): Promise<void>;
export function formatReleaseHardeningAttestationChecksums(
  subjects: Array<{ name: string; sha256: string }>,
): string;
export function writeReleaseHardeningAttestationChecksums(
  path: string,
  subjects: Array<{ name: string; sha256: string }>,
): Promise<void>;
export function runReleaseHardeningTrustedEvidenceCli(args: readonly string[]): Promise<void>;
