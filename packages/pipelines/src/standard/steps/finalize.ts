import {
  taskMetadataSchema,
  type TaskMetadata,
} from "@onepix/domain";
import { isCanonicalVideoProbe } from "@onepix/media";

import {
  standardContextSchema,
  type StandardContextV1,
  type StandardWarningV1,
} from "../contracts.js";
import type {
  StandardPlanningRuntime,
  StandardServices,
} from "../services.js";

const finalizationFailure = Object.freeze({
  code: "WORKFLOW_FAILED" as const,
  message: "Standard finalization failed",
  retryable: false,
});

const metadataWarning = Object.freeze({
  code: "PERSISTENCE_WARNING" as const,
  message: "Task metadata could not be saved" as const,
  retryable: true,
  target: "metadata" as const,
});

const storyboardWarning = Object.freeze({
  code: "PERSISTENCE_WARNING" as const,
  message: "Storyboard could not be saved" as const,
  retryable: true,
  target: "storyboard" as const,
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function taskMetadata(
  context: StandardContextV1,
  completedAt: string,
  finalSize: number,
): TaskMetadata {
  const storyboard = context.storyboard!;
  return taskMetadataSchema.parse({
    completed_at: completedAt,
    config: storyboard.config,
    created_at: storyboard.frames[0]?.created_at ?? completedAt,
    input: context.input,
    result: {
      duration_seconds: context.final_probe!.format.duration,
      final_video: context.final_video,
      frame_count: storyboard.frames.length,
      media_summary: context.final_probe,
      size_bytes: finalSize,
    },
    status: "completed",
    task_id: context.task_id,
  });
}

function requireFinalContext(
  value: unknown,
  runtime: StandardPlanningRuntime,
): {
  readonly context: StandardContextV1;
  readonly finalPath: StandardContextV1["inventory"][number]["path"];
  readonly finalSize: number;
} {
  const parsed = standardContextSchema.safeParse(value);
  if (!parsed.success) throw finalizationFailure;
  const context = parsed.data;
  const storyboard = context.storyboard;
  const finalItems = context.inventory.filter((item) =>
    item.operation === "final"
  );
  if (
    context.task_id !== runtime.taskId ||
    context.final_video === null ||
    context.final_probe === null ||
    !isCanonicalVideoProbe(context.final_probe) ||
    context.warnings.length !== 0 ||
    storyboard === null ||
    storyboard.completed_at !== null ||
    storyboard.content_metadata !== null ||
    storyboard.final_video_path !== null ||
    finalItems.length !== 1 ||
    finalItems[0]!.artifact.id !== context.final_video.id ||
    finalItems[0]!.artifact.digest !== context.final_video.digest ||
    context.inventory.filter((item) => item.operation === "concat").length !== 1
  ) {
    throw finalizationFailure;
  }
  return {
    context,
    finalPath: finalItems[0]!.path,
    finalSize: finalItems[0]!.size_bytes,
  };
}

export async function finalize(
  contextValue: StandardContextV1,
  services: StandardServices,
  signal: AbortSignal,
  runtime: StandardPlanningRuntime,
): Promise<StandardContextV1> {
  const { context, finalPath, finalSize } = requireFinalContext(
    contextValue,
    runtime,
  );
  let completedAt: string;
  try {
    completedAt = runtime.clock.now().toISOString();
  } catch {
    throw finalizationFailure;
  }
  const storyboard = {
    ...context.storyboard!,
    completed_at: completedAt,
    content_metadata: {
      author: null,
      cover_url: null,
      genre: null,
      publication_year: null,
      subtitle: null,
      summary: null,
      title: context.title!,
    },
    final_video_path: finalPath,
    total_duration: context.final_probe!.format.duration,
  };
  const parsedStoryboard = standardContextSchema.shape.storyboard.safeParse(
    storyboard,
  );
  if (!parsedStoryboard.success || parsedStoryboard.data === null) {
    throw finalizationFailure;
  }

  const warnings: StandardWarningV1[] = [];
  try {
    await services.persistence.saveMetadata(
      context.task_id,
      taskMetadata(context, completedAt, finalSize),
      signal,
    );
  } catch {
    warnings.push(metadataWarning);
  }
  try {
    await services.persistence.saveStoryboard(
      context.task_id,
      parsedStoryboard.data,
      signal,
    );
  } catch {
    warnings.push(storyboardWarning);
  }

  const parsed = standardContextSchema.safeParse({
    ...context,
    storyboard: parsedStoryboard.data,
    warnings,
  });
  if (!parsed.success) throw finalizationFailure;
  return deepFreeze(parsed.data);
}
