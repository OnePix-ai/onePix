import type { ReleaseCandidateManifestV1 } from "@onepix/release";
import type {
  M8GitHubEvidence,
  M8TrustedTargetRecord,
} from "./trusted-evidence.mjs";

export const m8LocalPhaseOrder: readonly string[];

export interface M8LocalGateEvidence {
  candidate_sha: string;
  local_status: "LOCAL_PASS";
  phases: Array<{ phase: string; status: "PASS" }>;
  schema_version: 1;
  trusted_status: "TRUSTED_DEFERRED";
}

export interface M8PriorEvidence {
  m3_sha256: string;
  m4_sha256: string;
  m5_sha256: string;
  m6_sha256: string;
  desktop_workflows_sha256: string;
}

export interface M8AggregateAudit {
  attestation_subjects: Array<{ name: string; sha256: string }>;
  candidate_sha: string;
  channel: "rc" | "stable";
  created_at: string;
  github: M8GitHubEvidence;
  local_gate_sha256: string;
  local_status: "LOCAL_PASS";
  prior_evidence: M8PriorEvidence;
  release_identity_sha256: string;
  schema_version: 1;
  status: "PASS";
  target_record_sha256: Record<string, string>;
  targets: readonly ["darwin-x64", "darwin-arm64", "win32-x64"];
  trusted_status: "TRUSTED_PASS";
  version: string;
}

export function createM8AggregateAudit(input: {
  candidate_manifest: ReleaseCandidateManifestV1;
  created_at: string;
  github: M8GitHubEvidence;
  local_gate: M8LocalGateEvidence;
  prior_evidence: M8PriorEvidence;
  target_records: readonly M8TrustedTargetRecord[];
}): M8AggregateAudit;
export function validateM8AggregateAudit(
  value: unknown,
  options: {
    candidate_manifest: ReleaseCandidateManifestV1;
    local_gate: M8LocalGateEvidence;
    now?: Date;
    target_records: readonly M8TrustedTargetRecord[];
  },
): M8AggregateAudit;
export function assertM8DispatchPolicy(value: unknown): Readonly<{
  candidate_sha: string;
  channel: "rc" | "stable";
  version: string;
}>;
export function assertM8WorkflowPolicy(value: unknown): Readonly<{
  jobs: readonly string[];
  targets: readonly ["darwin-x64", "darwin-arm64", "win32-x64"];
}>;
export function writeM8AggregateAudit(
  path: string,
  record: M8AggregateAudit,
): Promise<void>;
export function createM8AggregateAuditFromRequest(
  value: unknown,
  options?: { readonly now?: Date },
): Promise<M8AggregateAudit>;
