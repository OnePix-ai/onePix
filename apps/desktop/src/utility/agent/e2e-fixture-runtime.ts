import { setTimeout as delay } from "node:timers/promises";

import {
  agentPlanCandidateV2Schema,
  type AgentContextV2,
  type AgentPlanCandidateV2Result,
  type AgentPlanRequestV2,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
} from "@onepix/agent-contracts";
import { createStandardInput } from "@onepix/application";
import type { TemplateBundleRef } from "@onepix/domain";

const delayMarker = "[onepix-agent-fixture-delay]";

export function createE2eAgentRuntime(
  defaultTemplate: TemplateBundleRef,
): AgentRuntimePortV2 {
  return Object.freeze({
    async plan(
      request: AgentPlanRequestV2,
      context: AgentContextV2,
      options: AgentRunOptionsV2,
    ): Promise<AgentPlanCandidateV2Result> {
      options.signal.throwIfAborted();
      if (request.goal.includes(delayMarker)) {
        await delay(60_000, undefined, { signal: options.signal });
      }
      const skill = context.available_skills.find(({ id }) => id === "script-to-video");
      const manifest = context.skill_manifests.find((candidate) =>
        candidate.id === skill?.id && candidate.version === skill.version
      );
      const tool = manifest?.allowed_tools.find(({ id, version }) =>
        id === "media.render" && context.available_tools.some((candidate) =>
          candidate.id === id && candidate.version === version
        )
      );
      if (skill === undefined || tool === undefined) {
        return { reason: "agent_disabled", status: "disabled" };
      }
      const executionRequest = {
        input: createStandardInput({
          mode: "fixed",
          schema_version: 1,
          text: request.goal.replace(delayMarker, "").trim(),
        }, { defaultTemplate }),
        kind: "standard" as const,
      };
      return Object.freeze({
        candidate: agentPlanCandidateV2Schema.parse({
          citations: context.context_items.flatMap((item) =>
            item.citation === undefined ? [] : [item.citation]
          ),
          execution_request: executionRequest,
          model_digest: "0".repeat(64),
          plan: {
            approval_points: [{
              checkpoint_id: "review-render",
              description: "Approve the reviewed local render request.",
              stage: "finalize",
            }],
            budget: request.budget,
            capability_requirements: request.capability_requirements,
            constraints: request.constraints,
            estimates: {
              approval_points: 1,
              cost_microunits: 0,
              time_ms: Math.min(request.budget.max_time_ms, 30_000),
              tool_calls: 1,
            },
            max_steps: 1,
            pipeline: request.pipeline,
            schema_version: 1,
            steps: [{
              description: "Render the approved video into the local artifact store.",
              id: "render-video",
              stage: "finalize",
              tools: [tool],
              version: "1.0.0",
            }],
            target_artifacts: request.target_artifacts,
          },
          schema_version: 2,
          skill,
        }),
        status: "candidate" as const,
      });
    },
  });
}
