import { z } from "zod";
import {
  digitalHumanPipelineStages,
  onePixErrorRecordSchema,
  pipelineEventSchema,
  pipelineStages,
  pipelineStageSchema,
  playbackRefSchema,
  type PipelineStage,
} from "@onepix/domain";

const actionSchema = z.string().min(1).max(1_024);
const progressSchema = z.number().min(0).max(1);
const activityBase = {
  action: actionSchema,
  progress: progressSchema,
};

const taskRunningActivitySchema = z.object({
  ...activityBase,
  event_type: z.literal("running"),
}).strict();

const taskProgressActivitySchema = z.object({
  ...activityBase,
  event_type: z.literal("progress"),
  stage: pipelineStageSchema.optional(),
}).strict();

const taskCompletedActivitySchema = z.object({
  ...activityBase,
  event_type: z.literal("completed"),
  output: z.json(),
  playback: playbackRefSchema.optional(),
}).strict();

const taskFailedActivitySchema = z.object({
  ...activityBase,
  error: onePixErrorRecordSchema,
  event_type: z.literal("failed"),
}).strict();

const taskCancelledActivitySchema = z.object({
  ...activityBase,
  error: onePixErrorRecordSchema,
  event_type: z.literal("cancelled"),
}).strict();

const taskInterruptedActivitySchema = z.object({
  ...activityBase,
  event_type: z.literal("interrupted"),
}).strict();

export const taskActivitySchema = z.discriminatedUnion("event_type", [
  taskRunningActivitySchema,
  taskProgressActivitySchema,
  taskCompletedActivitySchema,
  taskFailedActivitySchema,
  taskCancelledActivitySchema,
  taskInterruptedActivitySchema,
]).superRefine((event, context) => {
  if (event.event_type === "completed" && event.progress !== 1) {
    context.addIssue({ code: "custom", message: "Completed progress must be 1" });
  }
  if (event.event_type !== "completed" && event.progress > 0.99) {
    context.addIssue({ code: "custom", message: "Pre-terminal progress exceeds 0.99" });
  }
});

export type TaskActivity = z.infer<typeof taskActivitySchema>;

export function projectTaskActivity(value: unknown): TaskActivity | undefined {
  try {
    const parsed = pipelineEventSchema.safeParse(value);
    if (!parsed.success) {
      return undefined;
    }
    const event = parsed.data;
    switch (event.type) {
      case "pipeline.started":
        return taskActivitySchema.parse({
          action: "Pipeline started",
          event_type: "running",
          progress: 0,
        });
      case "pipeline.resumed":
        return taskActivitySchema.parse({
          action: "Pipeline resumed",
          event_type: "running",
          progress: 0,
        });
      case "pipeline.completed":
        return taskActivitySchema.parse({
          action: "Pipeline completed",
          event_type: "completed",
          output: event.output,
          progress: 1,
        });
      case "pipeline.failed":
        return taskActivitySchema.parse({
          action: "Pipeline failed",
          error: event.error,
          event_type: "failed",
          progress: 0,
        });
      case "pipeline.cancelled":
        return taskActivitySchema.parse({
          action: "Pipeline cancelled",
          error: event.error,
          event_type: "cancelled",
          progress: 0,
        });
      case "stage.started":
      case "stage.completed":
      case "stage.progress": {
        const stageProgress = event.type === "stage.completed"
          ? 1
          : event.type === "stage.progress"
            ? event.progress
            : 0;
        const standardStageIndex = (
          pipelineStages as readonly PipelineStage[]
        ).indexOf(event.stage);
        const stages: readonly PipelineStage[] = standardStageIndex >= 0
          ? pipelineStages
          : digitalHumanPipelineStages;
        const stageIndex = stages.indexOf(event.stage);
        if (stageIndex < 0) return undefined;
        const projected = Math.min(
          0.99,
          (stageIndex + stageProgress) / stages.length,
        );
        return taskActivitySchema.parse({
          action: event.type === "stage.progress" && event.detail !== undefined
            ? event.detail
            : event.stage.replaceAll("_", " "),
          event_type: "progress",
          progress: projected,
          stage: event.stage,
        });
      }
    }
  } catch {
    return undefined;
  }
}
