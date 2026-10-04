import { setTimeout as delay } from "node:timers/promises";

import {
  AgentPlanningFailure,
  agentPlanCandidateV2Schema,
  type AgentContextV2,
  type AgentPlanCandidateV2Result,
  type AgentPlanRequestV2,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
} from "@onepix/agent-contracts";
import { batchCreateInputSchema } from "@onepix/application/batch";

const delayMarker = "[onepix-agent-fixture-delay]";
const batchMarker = "[onepix-agent-fixture-batch]";
const providerConfigurationFailureMarker =
  "[onepix-agent-fixture-provider-configuration-invalid]";

export function createE2eAgentRuntime(): AgentRuntimePortV2 {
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
      if (request.goal.includes(providerConfigurationFailureMarker)) {
        throw new AgentPlanningFailure({
          code: "provider_error",
          diagnostic: {
            reason: "provider_configuration_invalid",
            schema_version: 1,
            stage: "model_planning",
          },
          retryable: false,
        });
      }
      const batch = request.capability_requirements.includes("batch");
      const skill = context.available_skills.find(({ id }) =>
        id === (batch ? "batch" : "script-to-video")
      );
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
      const textSelection = fixtureSelection(context, ["text"]);
      const speechSelection = fixtureSelection(context, ["speech"]);
      const visualSelection = fixtureSelection(context, ["image", "video"]);
      if (
        textSelection === undefined ||
        speechSelection === undefined ||
        visualSelection === undefined
      ) {
        return { reason: "agent_disabled", status: "disabled" };
      }
      const cleanGoal = request.goal
        .replace(delayMarker, "")
        .replace(batchMarker, "")
        .trim();
      const executionRequest = batch
        ? {
            input: batchCreateInputSchema.parse({
              configuration: {
                n_scenes: 3,
                speech: { mode: "direct", selection: speechSelection },
                text_selection: textSelection,
                visual: {
                  ...visualSelection,
                  max_prompt_words: 60,
                  min_prompt_words: 30,
                },
              },
              schema_version: 2,
              topics: [`${cleanGoal} — 1`, `${cleanGoal} — 2`],
            }),
            kind: "batch" as const,
          }
        : {
            input: {
              mode: "fixed",
              schema_version: 2,
              speech: {
                mode: "direct",
                selection: speechSelection,
              },
              text: cleanGoal,
              text_selection: textSelection,
              visual: visualSelection,
            },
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

function fixtureSelection(
  context: AgentContextV2,
  capabilities: readonly ("image" | "speech" | "text" | "video")[],
): {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
} | undefined {
  const matches = context.capability_catalog.filter((candidate) =>
    candidate.workflow === undefined && capabilities.some((capability) =>
      candidate.capabilities.includes(capability)
    )
  );
  const entry = matches.length === 1 ? matches[0] : undefined;
  return entry === undefined
    ? undefined
    : Object.freeze({
        model_id: entry.model_id,
        profile_id: entry.profile_id,
        provider_id: entry.provider_id,
      });
}
