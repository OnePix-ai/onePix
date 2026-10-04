import {
  actionTransferContextSchema,
  actionTransferMeasuredPublishedVideoSchema,
  type ActionTransferContextV1,
} from "../contracts.js";
import { actionTransferProgress } from "../progress.js";
import type { ActionTransferPublicationServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  actionTransferPublicationStateFailure,
  deepFreezeActionTransfer,
  parseActionTransferGeneratedContext,
  parseActionTransferPublishedContext,
} from "./state.js";

export async function verifyAndPublishActionTransfer(
  contextValue: unknown,
  services: ActionTransferPublicationServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ActionTransferContextV1> {
  const context = parseActionTransferGeneratedContext(contextValue, runtime);
  try {
    throwIfCancelled(signal);
    const finalVideo = actionTransferMeasuredPublishedVideoSchema.parse(
      await services.media.publishFinal({
        candidate: context.candidate,
        output: context.intended,
        task_id: context.task_id,
      }, signal),
    );
    throwIfCancelled(signal);
    const next = actionTransferContextSchema.safeParse({
      ...context,
      final_video: finalVideo,
      progress: actionTransferProgress(95),
    });
    if (!next.success) throw actionTransferPublicationStateFailure;
    return deepFreezeActionTransfer(
      parseActionTransferPublishedContext(next.data, runtime),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw actionTransferPublicationStateFailure;
  }
}
