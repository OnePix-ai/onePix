import {
  agentExecutionRequestSchema,
  agentExecutionRequestInputJsonSchema,
  type AgentExecutionRequestV1,
} from "@onepix/agent-planning";
import { taskIdSchema } from "@onepix/domain";
import { z } from "zod";

import type { AgentCommandDefinition } from "./command-registry.js";

const pipelineCommandOutputSchema = z.object({
  pipeline_task_id: taskIdSchema,
}).strict();

export interface ApprovedPipelineExecutionPort {
  start(
    request: AgentExecutionRequestV1,
    options: { readonly idempotency_key: string },
  ): Promise<{ readonly pipeline_task_id: string }>;
}

export function createPipelineCommandDefinition(
  start: ApprovedPipelineExecutionPort,
): AgentCommandDefinition<z.output<typeof agentExecutionRequestSchema>, z.infer<typeof pipelineCommandOutputSchema>> {
  const definition: AgentCommandDefinition<
    z.output<typeof agentExecutionRequestSchema>,
    z.infer<typeof pipelineCommandOutputSchema>
  > = {
    approval: "always",
    description: "Execute one typed onePix creation workflow through the deterministic Pipeline boundary. Command input is the outer execution envelope with exactly kind and input; put the selected workflow's fields inside input, never pass its bare input object.",
    async execute(input, context) {
      const idempotencyKey = context.request.idempotency_key;
      if (idempotencyKey === undefined) {
        throw new Error("Pipeline execution requires an idempotency key");
      }
      return pipelineCommandOutputSchema.parse(await start.start(input, {
        idempotency_key: idempotencyKey,
      }));
    },
    id: "pipeline.execute",
    idempotency: "keyed",
    inputSchema: agentExecutionRequestSchema,
    inputJsonSchema: agentExecutionRequestInputJsonSchema,
    outputSchema: pipelineCommandOutputSchema,
    sideEffect: "external-cost",
    version: "1.0.0",
  };
  return Object.freeze(definition);
}
