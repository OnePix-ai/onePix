import { taskMetadataSchema } from "@onepix/domain";

import {
  actionTransferContextSchema,
  type ActionTransferContextV1,
  type ActionTransferWarningV1,
} from "../contracts.js";
import { actionTransferProgress } from "../progress.js";
import type { ActionTransferFinalizationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  actionTransferFinalizationFailure,
  deepFreezeActionTransfer,
  parseActionTransferFinalizedContext,
  parseActionTransferPublishedContext,
} from "./state.js";

const metadataWarning: ActionTransferWarningV1 = Object.freeze({
  code: "PERSISTENCE_WARNING",
  message: "Action Transfer metadata could not be saved",
  retryable: false,
});

export async function finalizeActionTransfer(
  contextValue: unknown,
  services: ActionTransferFinalizationServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ActionTransferContextV1> {
  const context = parseActionTransferPublishedContext(contextValue, runtime);
  let completedAt: string;
  try {
    completedAt = services.clock.now().toISOString();
  } catch {
    throw actionTransferFinalizationFailure;
  }

  const metadata = taskMetadataSchema.safeParse({
    completed_at: completedAt,
    config: {
      pipeline_id: "action-transfer",
      pipeline_version: "1.0.0",
      ...(context.provider_snapshot ?? {}),
    },
    created_at: completedAt,
    input: context.input,
    result: {
      character_image: context.input.character_image,
      final_video: context.final_video,
      prompt: context.input.prompt,
      provider_duration_seconds:
        context.resolved_capability.provider_duration_seconds,
      reference_video: context.input.reference_video,
      reference_window_seconds: context.reference_window_seconds,
      selection: context.resolved_capability.selection,
      source: context.resolved_capability.source,
    },
    status: "completed",
    task_id: context.task_id,
  });
  if (!metadata.success) throw actionTransferFinalizationFailure;

  const warnings: ActionTransferWarningV1[] = [];
  try {
    throwIfCancelled(signal);
    await services.persistence.saveMetadata(context.task_id, metadata.data, signal);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    warnings.push(metadataWarning);
  }

  const next = actionTransferContextSchema.safeParse({
    ...context,
    progress: actionTransferProgress(100),
    warnings,
  });
  if (!next.success) throw actionTransferFinalizationFailure;
  return deepFreezeActionTransfer(
    parseActionTransferFinalizedContext(next.data, runtime),
  );
}
