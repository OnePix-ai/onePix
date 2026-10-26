import type { PipelineStepRuntime } from "@onepix/application";

import {
  digitalHumanContextSchema,
  digitalHumanPublishedImageSchema,
  type DigitalHumanContextV1,
} from "../contracts.js";
import type { DigitalHumanServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeDigitalHuman,
  digitalHumanAssetStateFailure,
  parseDigitalHumanPresentedContext,
  parseDigitalHumanScriptedContext,
} from "./state.js";

type PresenterServices = Pick<DigitalHumanServices, "assets" | "capabilities">;

export async function composeDigitalHumanPresenter(
  contextValue: unknown,
  services: PresenterServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanScriptedContext(contextValue, runtime);
  throwIfCancelled(signal);
  await services.capabilities.validateVideo(context.input.video.selection, signal);
  if (context.intended === null || context.resolved_script === null) {
    throw digitalHumanAssetStateFailure;
  }
  try {
    throwIfCancelled(signal);
    const publication = context.input.mode === "product"
      ? await services.assets.composePresenter({
        character: context.input.character,
        output: context.intended.presenter,
        parameters: context.input.presenter.parameters,
        product: context.input.product,
        script: context.resolved_script,
        selection: context.input.presenter.selection,
        task_id: runtime.taskId,
        user_direction: context.input.user_direction,
      }, signal, runtime)
      : await services.assets.materializeCharacter({
        character: context.input.character,
        output: context.intended.presenter,
        task_id: runtime.taskId,
      }, signal);
    throwIfCancelled(signal);
    const presenter = digitalHumanPublishedImageSchema.parse(publication);
    const next = digitalHumanContextSchema.safeParse({
      ...context,
      presenter,
      progress: { completed_work: 50, total_work: 100 },
    });
    if (!next.success) throw digitalHumanAssetStateFailure;
    return deepFreezeDigitalHuman(
      parseDigitalHumanPresentedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw digitalHumanAssetStateFailure;
  }
}
