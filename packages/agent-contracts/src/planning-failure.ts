import { z } from "zod";
import { providerLocalConfigurationIssueSchema } from "@onepix/domain";
import { textGenerationOutputDiagnosticV1Schema, type TextGenerationOutputDiagnosticV1 } from "@onepix/model-ports/text-output-diagnostic";
import { agentPlanningFeedbackV1Schema,type AgentPlanningFeedbackV1 } from "./planning-feedback.js";

export const agentPlanningFailureStageSchema = z.enum([
  "context_assembly",
  "model_planning",
  "plan_validation",
  "task_start",
  "session_recovery",
]);

export const agentPlanningFailureReasonSchema = z.enum([
  "agent_unavailable",
  "execution_model_unavailable",
  "invalid_planning_input",
  "model_output_invalid_json",
  "model_output_incomplete",
  "model_output_rejected",
  "model_output_empty",
  "model_output_invalid_response",
  "model_output_schema_mismatch",
  "prompt_too_large",
  "provider_authentication_failed",
  "provider_configuration_invalid",
  ...providerLocalConfigurationIssueSchema.options,
  "provider_connection_configuration_invalid",
  "planning_model_unavailable",
  "provider_network_unavailable",
  "provider_permission_denied",
  "provider_quota_exceeded",
  "provider_rate_limited",
  "provider_request_rejected",
  "provider_request_failed",
  "provider_timeout",
  "provider_unavailable",
  "stale_context",
  "task_budget_exhausted",
  "unexpected_internal_failure",
]);

export const agentPublicErrorCodeSchema = z.enum([
  "agent_disabled", "cancelled", "denied", "execution_model_unavailable",
  "internal_error", "interrupted", "invalid_model_output", "invalid_request",
  "over_budget", "provider_error", "stale_context", "unavailable",
]);

export interface AgentPublicDiagnosticV1 {
  readonly output_diagnostic?:TextGenerationOutputDiagnosticV1|undefined;
  readonly planning_feedback?: AgentPlanningFeedbackV1 | undefined;
  readonly reason: AgentPlanningFailureReason;
  readonly schema_version: 1;
  readonly stage: AgentPlanningFailureStage;
}

export const agentPublicDiagnosticV1Schema: z.ZodType<AgentPublicDiagnosticV1,AgentPublicDiagnosticV1> = z.object({
  output_diagnostic:textGenerationOutputDiagnosticV1Schema.optional(),
  planning_feedback: agentPlanningFeedbackV1Schema.optional(),
  reason: agentPlanningFailureReasonSchema,
  schema_version: z.literal(1),
  stage: agentPlanningFailureStageSchema,
}).strict();

const planningFailureDataSchema = z.object({
  code: agentPublicErrorCodeSchema,
  diagnostic: agentPublicDiagnosticV1Schema,
  retryable: z.boolean(),
}).strict();

export class AgentPlanningFailure extends Error {
  readonly code;
  readonly diagnostic;
  readonly retryable;

  constructor(value: z.input<typeof planningFailureDataSchema>) {
    const parsed = planningFailureDataSchema.parse(value);
    super("agent_planning_failure:" + parsed.diagnostic.reason);
    this.name = "AgentPlanningFailure";
    this.code = parsed.code;
    this.diagnostic = parsed.diagnostic;
    this.retryable = parsed.retryable;
    this.stack = this.name + ": " + this.message;
    Object.freeze(this);
  }
}

export type AgentPlanningFailureStage =
  z.infer<typeof agentPlanningFailureStageSchema>;
export type AgentPlanningFailureReason =
  z.infer<typeof agentPlanningFailureReasonSchema>;
export type AgentPublicErrorCode =
  z.infer<typeof agentPublicErrorCodeSchema>;
