import type { ReleaseCandidateManifestV1 } from "@onepix/release";
import type {
  ReleaseHardeningGitHubEvidence,
  ReleaseHardeningTrustedTargetRecord,
} from "./trusted-evidence.mjs";

export const RELEASE_HARDENING_LOCAL_PHASE_ORDER: readonly string[];

export interface ReleaseHardeningLocalGateEvidence {
  candidate_sha: string;
  local_status: "LOCAL_PASS";
  phases: Array<{ phase: string; status: "PASS" }>;
  schema_version: 1;
  trusted_status: "TRUSTED_DEFERRED";
}

export interface ReleaseHardeningPriorEvidence {
  media_resources_sha256: string;
  standard_pipeline_sha256: string;
  provider_platform_sha256: string;
  specialized_pipelines_sha256: string;
  desktop_workflows_sha256: string;
}

export interface ReleaseHardeningAggregateAudit {
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_sha: string;
  channel: "rc" | "stable";
  created_at: string;
  github: ReleaseHardeningGitHubEvidence;
  local_gate_sha256: string;
  local_status: "LOCAL_PASS";
  prior_evidence: ReleaseHardeningPriorEvidence;
  release_identity_sha256: string;
  schema_version: 1;
  status: "PASS";
  target_record_sha256: Record<string, string>;
  targets: readonly ["darwin-x64", "darwin-arm64", "win32-x64"];
  trusted_status: "TRUSTED_PASS";
  version: string;
}

export function createReleaseHardeningAggregateAudit(input: {
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: ReleaseHardeningGitHubEvidence;
  local_gate: ReleaseHardeningLocalGateEvidence;
  prior_evidence: ReleaseHardeningPriorEvidence;
  target_records: readonly ReleaseHardeningTrustedTargetRecord[];
}): ReleaseHardeningAggregateAudit;
export function validateReleaseHardeningAggregateAudit(
  value: unknown,
  options: {
    candidate_manifest: ReleaseCandidateManifestV1;
    local_gate: ReleaseHardeningLocalGateEvidence;
    now?: Date;
    target_records: readonly ReleaseHardeningTrustedTargetRecord[];
  },
): ReleaseHardeningAggregateAudit;
export function assertReleaseHardeningDispatchPolicy(value: unknown): Readonly<{
  candidate_sha: string;
  channel: "rc" | "stable";
  version: string;
}>;
export function assertReleaseHardeningWorkflowPolicy(value: unknown): Readonly<{
  jobs: readonly string[];
  targets: readonly ["darwin-x64", "darwin-arm64", "win32-x64"];
}>;
export function writeReleaseHardeningAggregateAudit(
  path: string,
  record: ReleaseHardeningAggregateAudit,
): Promise<void>;
export function createReleaseHardeningAggregateAuditFromRequest(
  value: unknown,
  options?: { readonly now?: Date },
): Promise<ReleaseHardeningAggregateAudit>;
