import { taskMetadataSchema } from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";

import {
  digitalHumanContextSchema,
  type DigitalHumanContextV1,
  type DigitalHumanWarningV1,
} from "../contracts.js";
import type { DigitalHumanServices } from "../services.js";
import {
  cancellationError,
  isCancellation,
  throwIfCancelled,
} from "../../cancellation.js";
import {
  deepFreezeDigitalHuman,
  digitalHumanFinalizationFailure,
  parseDigitalHumanFinalizedContext,
  parseDigitalHumanVideoContext,
} from "./state.js";

type FinalizationServices = Pick<
  DigitalHumanServices,
  "clock" | "media" | "persistence"
>;

const metadataWarning: DigitalHumanWarningV1 = Object.freeze({
  code: "PERSISTENCE_WARNING",
  message: "Digital Human metadata could not be saved",
  retryable: false,
});

export async function finalizeDigitalHuman(
  contextValue: unknown,
  services: FinalizationServices,
  signal: AbortSignal,
  runtime: { readonly taskId: string },
): Promise<DigitalHumanContextV1> {
  const context = parseDigitalHumanVideoContext(contextValue, runtime);
  if (
    context.video === null ||
    context.presenter === null ||
    context.narration === null ||
    context.resolved_script === null
  ) {
    throw digitalHumanFinalizationFailure;
  }
  let finalProbe;
  try {
    throwIfCancelled(signal);
    finalProbe = normalizedProbeSchema.parse(
      await services.media.probe(context.video.artifact, signal),
    );
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw digitalHumanFinalizationFailure;
  }
  if (finalProbe.format.duration <= 0) throw digitalHumanFinalizationFailure;

  let completedAt: string;
  try {
    completedAt = services.clock.now().toISOString();
  } catch {
    throw digitalHumanFinalizationFailure;
  }
  const metadata = taskMetadataSchema.safeParse({
    completed_at: completedAt,
    config: {
      pipeline_id: "digital-human",
      pipeline_version: "1.0.0",
      ...(context.provider_snapshot ?? {}),
    },
    created_at: completedAt,
    input: context.input,
    result: {
      final_video: context.video,
      mode: context.input.mode,
      narration: context.narration,
      presenter: context.presenter,
      resolved_script: context.resolved_script,
    },
    status: "completed",
    task_id: context.task_id,
  });
  if (!metadata.success) throw digitalHumanFinalizationFailure;

  const warnings: DigitalHumanWarningV1[] = [];
  try {
    throwIfCancelled(signal);
    await services.persistence.saveMetadata(
      context.task_id,
      metadata.data,
      signal,
    );
    throwIfCancelled(signal);
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    warnings.push(metadataWarning);
  }
  const next = digitalHumanContextSchema.safeParse({
    ...context,
    final_probe: finalProbe,
    progress: { completed_work: 100, total_work: 100 },
    warnings,
  });
  if (!next.success) throw digitalHumanFinalizationFailure;
  return deepFreezeDigitalHuman(
    parseDigitalHumanFinalizedContext(next.data, runtime),
  );
}
