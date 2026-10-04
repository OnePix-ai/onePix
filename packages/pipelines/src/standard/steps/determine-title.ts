import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import { standardCheckpointTitleSchema } from "../safety.js";
import type { StandardServices } from "../services.js";
import { parseStandardSetupContext } from "./state.js";

const titleFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Title planning failed",
  retryable: false,
});

function normalizeGeneratedTitle(value: string): string {
  return [...value.trim().replace(/\s+/gu, " ")].slice(0, 15).join("");
}

export async function determineTitle(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = parseStandardSetupContext(contextValue);
  if (context.input.title !== undefined) {
    const parsed = standardContextSchema.safeParse({
      ...context,
      title: context.input.title,
    });
    if (!parsed.success) throw titleFailure;
    return parsed.data;
  }
  const generated = standardCheckpointTitleSchema.safeParse(
    await services.content.title({
      task_id: context.task_id,
      narrations: context.narrations,
      source_text: context.input.text,
      selection: context.input.text_selection,
      strategy: context.input.mode === "generate"
        ? "automatic"
        : "characterized-llm",
    }, signal),
  );
  if (!generated.success) throw titleFailure;
  const title = normalizeGeneratedTitle(generated.data);
  const parsed = standardContextSchema.safeParse({ ...context, title });
  if (!parsed.success) throw titleFailure;
  return parsed.data;
}
