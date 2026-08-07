import type { PipelineStepRuntime } from "@onepix/application";
import { artifactRefSchema } from "@onepix/domain";

import {
  actionTransferContextSchema,
  type ActionTransferContextV1,
} from "../contracts.js";
import { actionTransferProgress } from "../progress.js";
import type { ActionTransferGenerationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  actionTransferGenerationStateFailure,
  deepFreezeActionTransfer,
  parseActionTransferGeneratedContext,
  parseActionTransferResolvedContext,
} from "./state.js";

export async function generateActionTransferVideo(
  contextValue: unknown,
  services: ActionTransferGenerationServices,
  signal: AbortSignal,
  runtime: PipelineStepRuntime,
): Promise<ActionTransferContextV1> {
  const context = parseActionTransferResolvedContext(contextValue, runtime);
  try {
    throwIfCancelled(signal);
    const candidate = artifactRefSchema.parse(
      await services.generation.generate({
        character_image: context.input.character_image,
        height: context.input.height,
        parameters: context.input.parameters,
        prompt: context.input.prompt,
        provider_duration_seconds:
          context.resolved_capability.provider_duration_seconds,
        reference_video: context.input.reference_video,
        selection: context.resolved_capability.selection,
        source: context.resolved_capability.source,
        task_id: context.task_id,
        width: context.input.width,
      }, signal, runtime),
    );
    throwIfCancelled(signal);
    const next = actionTransferContextSchema.safeParse({
      ...context,
      candidate,
      progress: actionTransferProgress(85),
    });
    if (!next.success) throw actionTransferGenerationStateFailure;
    return deepFreezeActionTransfer(
      parseActionTransferGeneratedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw actionTransferGenerationStateFailure;
  }
}
