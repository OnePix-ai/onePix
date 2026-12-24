import { closeSync, constants, fstatSync, openSync, writeSync } from "node:fs";
import { AgentPlanningFailure } from "@onepix/agent-contracts";
import { ProviderOperationError, type ProviderFailureCode, type ProviderFailurePhase } from "@onepix/model-ports";
import { z } from "zod";

export interface PlanningResearchFailureDiagnostic {
  readonly schema_version: 1;
  readonly agent_session_id: string;
  readonly kind: "provider" | "validation" | "guard" | "unexpected";
  readonly code?: ProviderFailureCode;
  readonly phase?: ProviderFailurePhase;
  readonly retryable?: boolean;
  readonly detail?: string;
  readonly issues?: readonly { readonly code: string; readonly path: readonly (string | number)[] }[];
  readonly guard?: string;
  readonly error_type?: string;
}
const details = new Set(["provider_output_incomplete", "provider_response_contract_invalid", "provider_output_rejected", "context_window_exceeded"]);
const guards = new Set(["research_command_denied", "research_budget_exhausted", "research_repeated_command", "research_output_invalid", "required_artifact_missing", "planning_research_original_request_conflict", "planning_research_original_scope_conflict", "planning_research_original_owner_missing", "planning_research_original_owner_conflict", "planning_research_original_method_conflict", "creation_plan_intent_changed"]);
const fields = new Set(["request", "command_id", "task_id", "command", "id", "version", "input", "schema_version", "type", "artifact", "artifact_id", "kind", "digest", "source_ids", "content", "artifact_ids", "summary", "query", "max_results", "safe_search", "locale", "freshness_days", "page_id", "url", "link_id"]);
const errorTypes = new Set(["Error", "TypeError", "RangeError", "ModelBehaviorError", "UserError", "MaxTurnsExceededError", "AbortError"]);

/** Internal finite facts only: never messages, rejected values, arbitrary keys or stacks. */
export function planningResearchFailureDiagnostic(error: unknown, agentSessionId: string): PlanningResearchFailureDiagnostic | undefined {
  if (!/^agt_[a-f0-9]{32}$/u.test(agentSessionId)) return undefined;
  const base = { schema_version: 1 as const, agent_session_id: agentSessionId };
  if (error instanceof AgentPlanningFailure && error.diagnostic.reason === "task_budget_exhausted") {
    return { ...base, kind: "guard", guard: "task_budget_exhausted" };
  }
  if (error instanceof ProviderOperationError) return { ...base, kind: "provider", code: error.failure.code, phase: error.failure.phase, retryable: error.failure.retryable, ...(details.has(error.failure.detail) ? { detail: error.failure.detail } : {}) };
  if (error instanceof z.ZodError) return { ...base, kind: "validation", issues: error.issues.slice(0, 8).map(issue => ({ code: issue.code, path: issue.path.slice(0, 8).map(part => typeof part === "number" && Number.isSafeInteger(part) && part >= 0 && part <= 65535 ? part : typeof part === "string" && fields.has(part) ? part : "field") })) };
  if (error instanceof Error && guards.has(error.message)) return { ...base, kind: "guard", guard: error.message };
  return { ...base, kind: "unexpected", error_type: error instanceof Error && errorTypes.has(error.name) ? error.name : "Other" };
}

/** Development cache observation only; never alters the failed operation's outcome. */
export function createBoundedPlanningResearchDiagnosticWriter(path: string): (event: PlanningResearchFailureDiagnostic) => void {
  return createBoundedDevelopmentDiagnosticWriter<PlanningResearchFailureDiagnostic>(path);
}
export function createBoundedDevelopmentDiagnosticWriter<T>(path:string):(event:T)=>void {
  return event => {
    let descriptor: number | undefined;
    try {
      const line = Buffer.from(`${JSON.stringify(event)}\n`, "utf8");
      if (line.byteLength > 4096) return;
      descriptor = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      const stat = fstatSync(descriptor);
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size + line.byteLength > 65536) return;
      writeSync(descriptor, line);
    } catch { /* Diagnostic storage cannot alter research admission or failure. */ }
    finally { if (descriptor !== undefined) try { closeSync(descriptor); } catch { /* Observation only. */ } }
  };
}
