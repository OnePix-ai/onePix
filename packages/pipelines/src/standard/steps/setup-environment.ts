import { standardInputSchema } from "@onepix/application";

import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { parseStandardTemplateDescriptor } from "../descriptors.js";
import type {
  StandardPlanningRuntime,
  StandardServices,
} from "../services.js";
import { standardPlanningStateFailure } from "./state.js";

export async function setupEnvironment(
  inputValue: unknown,
  services: StandardServices,
  signal: AbortSignal,
  runtime: StandardPlanningRuntime,
): Promise<StandardContextV1> {
  const input = standardInputSchema.parse(inputValue);
  const prepared = await services.composition?.prepare?.(runtime.taskId, signal);
  await services.workspace.prepare(runtime.taskId, signal);
  const template = parseStandardTemplateDescriptor(
    await services.templates.describe(input.template, signal),
  );
  if (
    template.bundle.id !== input.template.id ||
    template.bundle.version !== input.template.version ||
    template.bundle.digest !== input.template.digest
  ) {
    throw standardPlanningStateFailure;
  }
  const parsed = standardContextSchema.safeParse({
    ...(prepared ? { prepared_style: prepared.style, ...(prepared.recipes ? { prepared_recipes: prepared.recipes } : {}) } : {}),
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    narrations: [],
    progress: { completed_work: 0, total_work: 1 },
    provider_snapshot: null,
    schema_version: 1,
    storyboard: null,
    task_id: runtime.taskId,
    template,
    template_category: template.category,
    title: null,
    visual_prompts: [],
    warnings: [],
    workspace_path: `workspaces/${runtime.taskId}`,
  });
  if (!parsed.success) throw standardPlanningStateFailure;
  return parsed.data;
}
