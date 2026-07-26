import { standardContextSchema, type StandardContextV1 } from "../contracts.js";
import type { StandardServices } from "../services.js";

function normalizeGeneratedTitle(value: string): string {
  return [...value.trim().replace(/\s+/gu, " ")].slice(0, 15).join("");
}

export async function determineTitle(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
): Promise<StandardContextV1> {
  const context = standardContextSchema.parse(contextValue);
  if (context.input.title !== undefined) {
    return standardContextSchema.parse({ ...context, title: context.input.title });
  }
  const title = normalizeGeneratedTitle(await services.content.title({
    narrations: context.narrations,
    source_text: context.input.text,
    strategy: context.input.mode === "generate" ? "automatic" : "characterized-llm",
  }, signal));
  return standardContextSchema.parse({ ...context, title });
}
