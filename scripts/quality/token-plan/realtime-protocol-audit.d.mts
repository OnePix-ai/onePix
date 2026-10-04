export interface TokenPlanRealtimeProtocolEvidence {
  readonly schema_version: 1;
  readonly host: "token-plan.cn-beijing.maas.aliyuncs.com";
  readonly model: "qwen-audio-3.0-realtime-plus";
  readonly client_events: readonly ["session.update"];
  readonly server_events: readonly ["session.created", "session.updated"];
  readonly verified_at: string | null;
  readonly result: "runtime-enabled" | "verified";
  readonly sanitized_transcript_sha256: string | null;
}

export interface TokenPlanRealtimeProtocolAuditInput {
  readonly evidence: unknown;
  readonly model_verified: boolean;
  readonly runtime_transport: boolean;
}

export interface TokenPlanRealtimeProtocolAuditResult {
  readonly blockers: readonly string[];
  readonly status: "FAIL" | "PASS_RUNTIME_ENABLED" | "PASS_VERIFIED";
}

export function parseTokenPlanRealtimeProtocolEvidence(
  value: unknown,
): TokenPlanRealtimeProtocolEvidence;

export function auditTokenPlanRealtimeProtocol(
  options: TokenPlanRealtimeProtocolAuditInput,
): TokenPlanRealtimeProtocolAuditResult;
