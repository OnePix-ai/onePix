import type { PipelineStepRuntime } from "@onepix/application";

import {
  digitalHumanContextSchema,
  digitalHumanMeasuredPublishedVideoSchema,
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
  digitalHumanVideoStateFailure,
  parseDigitalHumanNarratedContext,
  parseDigitalHumanVideoContext,
} from "./state.js";

type TalkingVideoServices = {
  readonly capabilities: DigitalHumanServices["capabilities"];
  readonly assets: Pick<
    DigitalHumanServices["assets"],
    "generateTalkingVideo"
  >;
};

export async function generateDigitalHumanTalkingVideo(
  contextValue: unknown,
  services: TalkingVideoServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanNarratedContext(contextValue, runtime);
  throwIfCancelled(signal);
  await services.capabilities.validateVideo(context.input.video.selection, signal);
  if (
    context.intended === null ||
    context.presenter === null ||
    context.narration === null
  ) {
    throw digitalHumanVideoStateFailure;
  }
  try {
    throwIfCancelled(signal);
    const publication = await services.assets.generateTalkingVideo({
      narration: context.narration.artifact,
      output: context.intended.video,
      parameters: context.input.video.parameters,
      presenter: context.presenter.artifact,
      selection: context.input.video.selection,
      task_id: runtime.taskId,
      user_direction: context.input.user_direction,
    }, signal, runtime);
    throwIfCancelled(signal);
    const video = digitalHumanMeasuredPublishedVideoSchema.parse(publication);
    const next = digitalHumanContextSchema.safeParse({
      ...context,
      progress: { completed_work: 95, total_work: 100 },
      video,
    });
    if (!next.success) throw digitalHumanVideoStateFailure;
    return deepFreezeDigitalHuman(parseDigitalHumanVideoContext(next.data, runtime));
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw digitalHumanVideoStateFailure;
  }
}
