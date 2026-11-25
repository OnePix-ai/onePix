import { z } from "zod";
import type { AgentPlanningFeedbackV1 } from "./planning-feedback.js";

import {
  agentPlanCandidateV2Schema,
  type AgentContextV2,
  type AgentPlanCandidateV2,
  type AgentPlanRequestV2,
} from "./session.js";

export const agentPlanResultSchema = z.discriminatedUnion("status", [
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

export interface AgentRunOptions {
  readonly signal: AbortSignal;
  readonly validation_retry?: "model_output_schema_mismatch" | undefined;
  readonly planning_feedback?: AgentPlanningFeedbackV1 | undefined;
  /** In-memory draft for field-scoped repair. It is never part of the model prompt. */
  readonly input_repair_candidate?: AgentPlanCandidateV2 | undefined;
}

/** Current planning boundary; candidates require deterministic validation before admission. */
export interface AgentRuntimePort {
  plan(
    request: AgentPlanRequestV2,
    context: AgentContextV2,
    options: AgentRunOptions,
  ): Promise<AgentPlanResult>;
}

export class NullAgentRuntime implements AgentRuntimePort {
  async plan(
    _request: AgentPlanRequestV2,
    _context: AgentContextV2,
    _options: AgentRunOptions,
  ): Promise<AgentPlanResult> {
    return { reason: "agent_disabled", status: "disabled" };
  }
}

export type AgentPlanResult =
  | { readonly reason: "agent_disabled"; readonly status: "disabled" }
  | { readonly candidate: AgentPlanCandidateV2; readonly status: "candidate" };
