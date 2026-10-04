export const TOKEN_PLAN_COMPLETION_REQUIRED_PATHS: readonly string[];

export interface TokenPlanCompletionAuditInput {
  readonly catalog_route_valid: boolean;
  readonly existing_paths: readonly string[];
  readonly protocol_result: string;
  readonly realtime_model_verified: boolean | undefined;
  readonly realtime_runtime_available: boolean;
  readonly scripts: Readonly<Record<string, string>>;
  readonly sensitive_generated_paths: readonly string[];
}

export interface TokenPlanCompletionAuditResult {
  readonly blockers: readonly string[];
  readonly status:
    | "FAIL"
    | "PASS_RUNTIME_ENABLED_REALTIME"
    | "PASS_VERIFIED_REALTIME";
}

export function auditTokenPlanCompletion(
  options: TokenPlanCompletionAuditInput,
): TokenPlanCompletionAuditResult;
