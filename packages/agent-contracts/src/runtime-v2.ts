import { z } from "zod";
import type { AgentPlanningFeedbackV1 } from "./planning-feedback.js";

import {
  agentPlanCandidateV2Schema,
  type AgentContextV2,
  type AgentPlanCandidateV2,
  type AgentPlanRequestV2,
} from "./session.js";

export const agentPlanCandidateV2ResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      reason: z.literal("agent_disabled"),
      status: z.literal("disabled"),
    })
    .strict(),
  z
    .object({
      candidate: agentPlanCandidateV2Schema,
      status: z.literal("candidate"),
    })
    .strict(),
]);

export interface AgentRunOptionsV2 {
  readonly signal: AbortSignal;
  readonly validation_retry?: "model_output_schema_mismatch" | undefined;
  readonly planning_feedback?: AgentPlanningFeedbackV1 | undefined;
}

export interface AgentRuntimePortV2 {
  plan(
    request: AgentPlanRequestV2,
    context: AgentContextV2,
    options: AgentRunOptionsV2,
  ): Promise<AgentPlanCandidateV2Result>;
}

export class NullAgentRuntimeV2 implements AgentRuntimePortV2 {
  async plan(
    _request: AgentPlanRequestV2,
    _context: AgentContextV2,
    _options: AgentRunOptionsV2,
  ): Promise<AgentPlanCandidateV2Result> {
    return { reason: "agent_disabled", status: "disabled" };
  }
}

export type AgentPlanCandidateV2Result =
  | { readonly reason: "agent_disabled"; readonly status: "disabled" }
  | { readonly candidate: AgentPlanCandidateV2; readonly status: "candidate" };
