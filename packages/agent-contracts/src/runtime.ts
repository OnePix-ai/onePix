import { contractVersionSchema } from "@onepix/domain";
import { z } from "zod";

import { creativePlanSchema, targetArtifactSchema, type CreativePlanV1 } from "./creative-plan.js";
import { agentPipelineReferenceSchema, agentTaskIdSchema } from "./safety.js";

export const MAX_AVAILABLE_PIPELINES = 64;

export const agentPlanRequestSchema = z
  .object({
    pipeline: agentPipelineReferenceSchema,
    prompt_version: contractVersionSchema,
    schema_version: z.literal(1),
    target_artifacts: z.array(targetArtifactSchema).min(1).max(128),
  })
  .strict()
  .superRefine((request, context) => {
    const artifactPaths = new Set<string>();
    for (const [artifactIndex, artifact] of request.target_artifacts.entries()) {
      if (artifactPaths.has(artifact.path)) {
        context.addIssue({
          code: "custom",
          message: "target_artifacts must not contain duplicate paths",
          path: ["target_artifacts", artifactIndex, "path"],
        });
      }
      artifactPaths.add(artifact.path);
    }
  });

export const agentContextSchema = z
  .object({
    available_pipelines: z.array(agentPipelineReferenceSchema).max(MAX_AVAILABLE_PIPELINES),
    pipeline_task_id: agentTaskIdSchema,
    schema_version: z.literal(1),
  })
  .strict()
  .superRefine((context, refinementContext) => {
    const seen = new Set<string>();
    for (const [pipelineIndex, pipeline] of context.available_pipelines.entries()) {
      const key = pipelineKey(pipeline);
      if (seen.has(key)) {
        refinementContext.addIssue({
          code: "custom",
          message: "available_pipelines must be unique by id and version",
          path: ["available_pipelines", pipelineIndex],
        });
      }
      seen.add(key);
    }
  });

export const agentPlanResultSchema = z.discriminatedUnion("status", [
  z.object({ reason: z.literal("agent_disabled"), status: z.literal("disabled") }).strict(),
  z.object({ plan: creativePlanSchema, status: z.literal("planned") }).strict(),
]);

export interface AgentRuntimePort {
  plan(request: AgentPlanRequestV1, context: AgentContextV1): Promise<AgentPlanResult>;
}

export class NullAgentRuntime implements AgentRuntimePort {
  async plan(_request: AgentPlanRequestV1, _context: AgentContextV1): Promise<AgentPlanResult> {
    return { reason: "agent_disabled", status: "disabled" };
  }
}

function pipelineKey(pipeline: AgentPlanRequestV1["pipeline"]): string {
  return `${pipeline.id}@${pipeline.version}`;
}

function artifactKey(artifact: AgentPlanRequestV1["target_artifacts"][number]): string {
  return `${artifact.kind}\u0000${artifact.path}`;
}

function artifactSet(artifacts: AgentPlanRequestV1["target_artifacts"]): Set<string> {
  return new Set(artifacts.map((artifact) => artifactKey(artifact)));
}

export function validateAgentPlanResultForContext(
  result: unknown,
  request: unknown,
  context: unknown,
): AgentPlanResult {
  const parsedRequest = agentPlanRequestSchema.parse(request);
  const parsedContext = agentContextSchema.parse(context);
  const parsedResult = agentPlanResultSchema.parse(result);
  if (parsedResult.status === "disabled") {
    return parsedResult;
  }

  const requestPipeline = pipelineKey(parsedRequest.pipeline);
  const plannedPipeline = pipelineKey(parsedResult.plan.pipeline);
  if (plannedPipeline !== requestPipeline) {
    throw new z.ZodError([
      {
        code: "custom",
        message: "Planned result pipeline must match the request pipeline",
        path: ["plan", "pipeline"],
      },
    ]);
  }

  const matchingPipelines = parsedContext.available_pipelines.filter(
    (pipeline) => pipelineKey(pipeline) === plannedPipeline,
  );
  if (matchingPipelines.length !== 1) {
    throw new z.ZodError([
      {
        code: "custom",
        message: "Planned result pipeline must exist exactly once in context.available_pipelines",
        path: ["available_pipelines"],
      },
    ]);
  }

  const requestArtifacts = artifactSet(parsedRequest.target_artifacts);
  const planArtifacts = artifactSet(parsedResult.plan.target_artifacts);
  const sameArtifacts =
    requestArtifacts.size === planArtifacts.size &&
    [...requestArtifacts].every((key) => planArtifacts.has(key));
  if (!sameArtifacts) {
    throw new z.ZodError([
      {
        code: "custom",
        message: "Planned target artifacts must match the request target artifacts",
        path: ["plan", "target_artifacts"],
      },
    ]);
  }
  return parsedResult;
}

export type AgentPlanRequestV1 = z.infer<typeof agentPlanRequestSchema>;
export type AgentContextV1 = z.infer<typeof agentContextSchema>;
export type AgentPlanResult =
  | { readonly reason: "agent_disabled"; readonly status: "disabled" }
  | { readonly plan: CreativePlanV1; readonly status: "planned" };

void agentPlanResultSchema;
