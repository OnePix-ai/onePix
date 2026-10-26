import type { PipelineStepRuntime } from "@onepix/application";

import {
  digitalHumanContextSchema,
  digitalHumanMeasuredPublishedAudioSchema,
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
  parseDigitalHumanNarratedContext,
  parseDigitalHumanPresentedContext,
} from "./state.js";

type SpeechServices = Pick<DigitalHumanServices, "assets" | "capabilities">;

export async function synthesizeDigitalHumanSpeech(
  contextValue: unknown,
  services: SpeechServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanPresentedContext(contextValue, runtime);
  throwIfCancelled(signal);
  await services.capabilities.validateVideo(context.input.video.selection, signal);
  if (context.intended === null || context.resolved_script === null) {
    throw digitalHumanAssetStateFailure;
  }
  try {
    throwIfCancelled(signal);
    const publication = await services.assets.synthesizeSpeech({
      output: context.intended.narration,
      script: context.resolved_script,
      speech: context.input.speech,
      task_id: runtime.taskId,
    }, signal, runtime);
    throwIfCancelled(signal);
    const narration = digitalHumanMeasuredPublishedAudioSchema.parse(publication);
    const next = digitalHumanContextSchema.safeParse({
      ...context,
      narration,
      progress: { completed_work: 70, total_work: 100 },
    });
    if (!next.success) throw digitalHumanAssetStateFailure;
    return deepFreezeDigitalHuman(
      parseDigitalHumanNarratedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw digitalHumanAssetStateFailure;
  }
}
