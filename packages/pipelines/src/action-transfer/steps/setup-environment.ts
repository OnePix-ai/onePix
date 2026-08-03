import {
  actionTransferContextSchema,
  actionTransferMediaInspectionSchema,
  createActionTransferIntendedVideo,
  type ActionTransferContextV1,
} from "../contracts.js";
import type { ActionTransferSetupServices } from "../services.js";
import { actionTransferProgress } from "../progress.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  actionTransferPlanningStateFailure,
  deepFreezeActionTransfer,
  parseActionTransferInitialContext,
  parseActionTransferSetupContext,
} from "./state.js";

export async function setupActionTransferEnvironment(
  contextValue: unknown,
  services: ActionTransferSetupServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ActionTransferContextV1> {
  const context = parseActionTransferInitialContext(contextValue, runtime);
  throwIfCancelled(signal);
  let inspectionValue: unknown;
  try {
    await services.workspace.prepare(context.task_id, signal);
    throwIfCancelled(signal);
    inspectionValue = await services.media.inspectInputs({
      character_image: context.input.character_image,
      reference_video: context.input.reference_video,
      task_id: context.task_id,
    }, signal);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw actionTransferPlanningStateFailure;
  }

  const inspection = actionTransferMediaInspectionSchema.safeParse(inspectionValue);
  if (!inspection.success) throw actionTransferPlanningStateFailure;
  const next = actionTransferContextSchema.safeParse({
    ...context,
    intended: createActionTransferIntendedVideo(context.task_id),
    progress: actionTransferProgress(10),
    reference_window_seconds: inspection.data.reference_window_seconds,
  });
  if (!next.success) throw actionTransferPlanningStateFailure;
  return deepFreezeActionTransfer(
    parseActionTransferSetupContext(next.data, runtime),
  );
}
