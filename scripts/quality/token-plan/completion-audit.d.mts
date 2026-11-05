export const TOKEN_PLAN_COMPLETION_REQUIRED_PATHS: readonly string[];

export interface TokenPlanCompletionAuditInput {
  readonly catalog_route_valid: boolean;
  readonly existing_paths: readonly string[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly sensitive_generated_paths: readonly string[];
}

export interface TokenPlanCompletionAuditResult {
  readonly blockers: readonly string[];
  readonly status: "FAIL" | "PASS";
}

export function auditTokenPlanCompletion(
  options: TokenPlanCompletionAuditInput,
): TokenPlanCompletionAuditResult;
