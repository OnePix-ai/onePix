import {
  createDigitalHumanIntendedArtifacts,
  digitalHumanContextSchema,
  type DigitalHumanContextV1,
} from "../contracts.js";
import type { DigitalHumanSetupServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeDigitalHuman,
  digitalHumanPlanningStateFailure,
  parseDigitalHumanInitialContext,
  parseDigitalHumanSetupContext,
} from "./state.js";

export async function setupDigitalHumanEnvironment(
  contextValue: unknown,
  services: DigitalHumanSetupServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanInitialContext(contextValue, runtime);
  throwIfCancelled(signal);
  await services.capabilities.validateVideo(context.input.video.selection, signal);
  throwIfCancelled(signal);
  try {
    await services.workspace.prepare(runtime.taskId, signal);
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw digitalHumanPlanningStateFailure;
  }
  const next = digitalHumanContextSchema.safeParse({
    ...context,
    intended: createDigitalHumanIntendedArtifacts(runtime.taskId),
    progress: { completed_work: 10, total_work: 100 },
  });
  if (!next.success) throw digitalHumanPlanningStateFailure;
  return deepFreezeDigitalHuman(parseDigitalHumanSetupContext(next.data, runtime));
}
