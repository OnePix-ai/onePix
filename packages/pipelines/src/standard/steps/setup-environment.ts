import { standardInputSchema } from "@onepix/application";

import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import {
  parseStandardTemplateDescriptor,
  type StandardPlanningRuntime,
  type StandardServices,
} from "../services.js";

export async function setupEnvironment(
  inputValue: unknown,
  services: StandardServices,
  signal: AbortSignal,
  runtime: StandardPlanningRuntime,
): Promise<StandardContextV1> {
  const input = standardInputSchema.parse(inputValue);
  await services.workspace.prepare(runtime.taskId, signal);
  const template = parseStandardTemplateDescriptor(await services.templates.describe(input.template, signal));
  if (
    template.bundle.id !== input.template.id ||
    template.bundle.version !== input.template.version ||
    template.bundle.digest !== input.template.digest
  ) {
    throw new Error("Resolved template does not match the Standard input template");
  }
  return standardContextSchema.parse({
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    narrations: [],
    progress: { completed_work: 0, total_work: 1 },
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
}
