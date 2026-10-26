import {
  digitalHumanContextSchema,
  digitalHumanResolvedScriptSchema,
  type DigitalHumanContextV1,
} from "../contracts.js";
import { digitalHumanProductScriptPrompt } from "../prompts.js";
import type { DigitalHumanContentServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeDigitalHuman,
  digitalHumanPlanningStateFailure,
  parseDigitalHumanScriptedContext,
  parseDigitalHumanSetupContext,
} from "./state.js";

export async function resolveDigitalHumanScript(
  contextValue: unknown,
  services: DigitalHumanContentServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanSetupContext(contextValue, runtime);
  throwIfCancelled(signal);
  await services.capabilities.validateVideo(context.input.video.selection, signal);
  throwIfCancelled(signal);
  let resolved = context.input.script;
  if (context.input.mode === "product" && resolved.length === 0) {
    let generated: unknown;
    try {
      generated = await services.content.productScript({
        task_id: context.task_id,
        max_output_tokens: 8_192,
        prompt: digitalHumanProductScriptPrompt({
          product_name: context.input.product_name,
          user_direction: context.input.user_direction,
        }),
        response_format: "text",
        selection: context.input.text_selection,
        temperature: 0,
      }, signal);
      throwIfCancelled(signal);
    } catch (error) {
      if (isCancellation(error, signal)) throw cancellationError();
      throw digitalHumanPlanningStateFailure;
    }
    if (typeof generated !== "string") throw digitalHumanPlanningStateFailure;
    const parsed = digitalHumanResolvedScriptSchema.safeParse(generated.trim());
    if (!parsed.success) throw digitalHumanPlanningStateFailure;
    resolved = parsed.data;
  }
  const next = digitalHumanContextSchema.safeParse({
    ...context,
    progress: { completed_work: 25, total_work: 100 },
    resolved_script: resolved,
  });
  if (!next.success) throw digitalHumanPlanningStateFailure;
  return deepFreezeDigitalHuman(parseDigitalHumanScriptedContext(next.data, runtime));
}
