import {
  actionTransferContextSchema,
  actionTransferResolvedCapabilitySchema,
  type ActionTransferContextV1,
} from "../contracts.js";
import type { ActionTransferCapabilityServices } from "../services.js";
import { actionTransferProgress } from "../progress.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  actionTransferPlanningStateFailure,
  deepFreezeActionTransfer,
  parseActionTransferResolvedContext,
  parseActionTransferSetupContext,
} from "./state.js";

export async function resolveActionTransferCapability(
  contextValue: unknown,
  services: ActionTransferCapabilityServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<ActionTransferContextV1> {
  const context = parseActionTransferSetupContext(contextValue, runtime);
  throwIfCancelled(signal);
  let resolvedValue: unknown;
  try {
    resolvedValue = await services.capabilities.resolve({
      reference_window_seconds: context.reference_window_seconds,
      selection: context.input.selection,
      task_id: context.task_id,
    }, signal);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw actionTransferPlanningStateFailure;
  }

  const resolved = actionTransferResolvedCapabilitySchema.safeParse(resolvedValue);
  if (!resolved.success) throw actionTransferPlanningStateFailure;
  const next = actionTransferContextSchema.safeParse({
    ...context,
    progress: actionTransferProgress(20),
    resolved_capability: resolved.data,
  });
  if (!next.success) throw actionTransferPlanningStateFailure;
  return deepFreezeActionTransfer(
    parseActionTransferResolvedContext(next.data, runtime),
  );
}
