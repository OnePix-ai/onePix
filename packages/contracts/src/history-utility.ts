import { cloudTaskSummarySchema, cloudDownloadRequestSchema, cloudDownloadResultSchema } from "./cloud-tasks.js";
import {styleExecutionSummarySchema} from "@onepix/domain";
import { z } from "zod";
import {
  onePixErrorCodeSchema,
  onePixErrorRecordSchema,
  relativeArtifactPathSchema,
  videoTypeFromPath,
  sha256Schema,
  taskIdSchema,
} from "@onepix/domain";

import {
  validateHistoryCloudTasks,
  historyDeleteResultSchema,
  historyExportResultSchema,
  historyFactSchema,
  historyListQuerySchema,
  historyPageSchema,
  historyTaskSummarySchema,
  taskResourceUsageSchema,
  historyVideoSaveResultSchema,
  normalizedRendererTextSchema,
} from "./history.js";
import { taskCreationPresetSchema } from "./task-creation.js";

const MAX_GRANT_LIFETIME_MS = 5 * 60 * 1_000;

export const historyUtilityRequestIdSchema = z.string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/u);
export const historyGrantIdSchema = z.string()
  .regex(/^history_grant_[a-f0-9]{32}$/u);

function isNormalizedAbsolutePath(value: string): boolean {
  if (value.includes("\0")) {
    return false;
  }
  if (value.startsWith("/")) {
    if (value === "/") {
      return true;
    }
    if (value.startsWith("//") || (value.length > 1 && value.endsWith("/"))) {
      return false;
    }
    return !value.slice(1).split("/").some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    );
  }
  if (!/^[a-z]:[\\/]/iu.test(value)) {
    return false;
  }
  const separator: "\\" | "/" = value[2] === "\\" ? "\\" : "/";
  if (value.length === 3) {
    return true;
  }
  if (value.slice(3).includes(separator === "\\" ? "/" : "\\")) {
    return false;
  }
  if (value.length > 3 && value.endsWith(separator)) {
    return false;
  }
  return !value.slice(3).split(separator).some(
    (segment) => segment.length === 0 || segment === "." || segment === "..",
  );
}

export const historyAbsolutePathSchema = z.string().min(1).max(4_096)
  .refine(isNormalizedAbsolutePath, "Expected a normalized absolute path");

export const historyExportGrantSchema = z.object({
  destination_path: historyAbsolutePathSchema.refine(
    (value) => value.toLowerCase().endsWith(".zip"),
    "History export destination must be a ZIP",
  ),
  expires_at: z.iso.datetime({ offset: true }),
  grant_id: historyGrantIdSchema,
  replace: z.boolean(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();

export const historyVideoSaveGrantSchema = z.object({
  destination_path: historyAbsolutePathSchema.refine(
    (value) => videoTypeFromPath(value) !== undefined,
    "History video save destination must use a supported video extension",
  ),
  expires_at: z.iso.datetime({ offset: true }),
  grant_id: historyGrantIdSchema,
  replace: z.boolean(),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();

const historyMediaTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
]);

export const historyMediaDescriptorSchema = z.object({
  digest: sha256Schema,
  media_type: historyMediaTypeSchema,
  path: relativeArtifactPathSchema,
  purpose: z.enum(["final_playback", "frame_preview"]),
  schema_version: z.literal(1),
  size: z.number().int().safe().nonnegative(),
  task_id: taskIdSchema,
}).strict().superRefine((descriptor, context) => {
  if (
    descriptor.purpose === "final_playback" &&
    !descriptor.media_type.startsWith("video/")
  ) {
    context.addIssue({
      code: "custom",
      message: "Final history playback must be a video",
      path: ["media_type"],
    });
  }
});

export const historyUtilityErrorSchema = z.object({
  code: onePixErrorCodeSchema,
  message: normalizedRendererTextSchema.pipe(z.string().max(1_024)),
  retryable: z.boolean(),
  diagnostic: onePixErrorRecordSchema.shape.diagnostic,
}).strict();

export const historyUtilityFrameSummarySchema = z.object({
  duration_seconds: z.number().finite().nonnegative(),
  index: z.number().int().safe().nonnegative(),
  media: historyMediaDescriptorSchema.optional(),
  media_kind: z.enum(["image", "video"]).nullable(),
  narration: normalizedRendererTextSchema.pipe(z.string().max(10_000)),
  schema_version: z.literal(1),
}).strict().superRefine((frame, context) => {
  if (frame.media !== undefined && frame.media.purpose !== "frame_preview") {
    context.addIssue({
      code: "custom",
      message: "History frame media must use preview purpose",
      path: ["media", "purpose"],
    });
  }
  if (frame.media !== undefined) {
    const expectedKind = frame.media.media_type.startsWith("video/")
      ? "video"
      : "image";
    if (frame.media_kind !== expectedKind) {
      context.addIssue({
        code: "custom",
        message: "History frame media kind must match its media type",
        path: ["media_kind"],
      });
    }
  }
});

export const historyUtilityDetailSchema = z.object({
  allow_cloud_task_lookup: z.literal(true).optional(),
  cloud_tasks: z.array(cloudTaskSummarySchema.safeExtend({ media: historyMediaDescriptorSchema.optional() })).max(4096).optional(),
  style_execution:styleExecutionSummarySchema.optional(),
  creation_preset: taskCreationPresetSchema.optional(),
  delete_eligible: z.boolean(),
  export_eligible: z.boolean(),
  facts: z.array(historyFactSchema).max(64),
  final_media: historyMediaDescriptorSchema.optional(),
  last_frame: historyMediaDescriptorSchema.refine(
    frame => frame.media_type === "image/jpeg" && frame.purpose === "frame_preview",
    "Expected a JPEG last frame",
  ).optional(),
  frames: z.array(historyUtilityFrameSummarySchema).max(10_000),
  resource_usage: taskResourceUsageSchema.optional(),
  schema_version: z.literal(1),
  summary: historyTaskSummarySchema,
  terminal_diagnostic: historyUtilityErrorSchema.nullable(),
  warnings: z.array(
    normalizedRendererTextSchema.pipe(z.string().max(1_024)),
  ).max(64),
}).strict().superRefine((detail, context) => {
  validateHistoryCloudTasks(detail, context);
  if (
    detail.creation_preset !== undefined &&
    detail.creation_preset.source_task_id !== detail.summary.task_id
  ) {
    context.addIssue({
      code: "custom",
      message: "History creation preset must belong to the detail task",
      path: ["creation_preset", "source_task_id"],
    });
  }
  if (
    detail.final_media !== undefined &&
    detail.final_media.purpose !== "final_playback"
  ) {
    context.addIssue({
      code: "custom",
      message: "History final media must use playback purpose",
      path: ["final_media", "purpose"],
    });
  }
  const descriptors = [
    ...(detail.final_media === undefined ? [] : [detail.final_media]),
    ...(detail.last_frame === undefined ? [] : [detail.last_frame]),
    ...detail.frames.flatMap((frame) =>
      frame.media === undefined ? [] : [frame.media]
    ),
  ];
  for (const [index, descriptor] of descriptors.entries()) {
    if (descriptor.task_id !== detail.summary.task_id) {
      context.addIssue({
        code: "custom",
        message: "History media must belong to the detail task",
        path: ["media", index, "task_id"],
      });
    }
  }
  for (let index = 1; index < detail.frames.length; index += 1) {
    if (detail.frames[index]!.index <= detail.frames[index - 1]!.index) {
      context.addIssue({
        code: "custom",
        message: "History frames must be strictly ordered by index",
        path: ["frames", index, "index"],
      });
    }
  }
});

const historyEnvelope = {
  request_id: historyUtilityRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

function checkGrantWindow(
  timestamp: string,
  expiresAt: string,
  context: z.RefinementCtx,
): void {
  const issuedAtMs = Date.parse(timestamp);
  const expiresAtMs = Date.parse(expiresAt);
  if (
    expiresAtMs <= issuedAtMs ||
    expiresAtMs > issuedAtMs + MAX_GRANT_LIFETIME_MS
  ) {
    context.addIssue({
      code: "custom",
      message: "History grant must expire within five minutes",
      path: ["grant", "expires_at"],
    });
  }
}

export const historyListCommandSchema = z.object({
  ...historyEnvelope,
  query: historyListQuerySchema,
  type: z.literal("history.list"),
}).strict();
export const historyGetCommandSchema = z.object({
  ...historyEnvelope,
  task_id: taskIdSchema,
  type: z.literal("history.get"),
}).strict();
export const historyExportCommandSchema = z.object({
  ...historyEnvelope,
  grant: historyExportGrantSchema,
  type: z.literal("history.export"),
}).strict().superRefine((command, context) => {
  checkGrantWindow(command.timestamp, command.grant.expires_at, context);
});
export const historyRecoverDownloadCommandSchema = z.object({
  ...historyEnvelope,
  input: cloudDownloadRequestSchema,
  type: z.literal("history.recover-download"),
}).strict();
export const historyVideoSaveCommandSchema = z.object({
  ...historyEnvelope,
  grant: historyVideoSaveGrantSchema,
  type: z.literal("history.save-video"),
}).strict().superRefine((command, context) => {
  checkGrantWindow(command.timestamp, command.grant.expires_at, context);
});
export const historyDeleteCommandSchema = z.object({
  ...historyEnvelope,
  task_id: taskIdSchema,
  type: z.literal("history.delete"),
}).strict();

export const historyListedEventSchema = z.object({
  ...historyEnvelope,
  page: historyPageSchema,
  type: z.literal("history.listed"),
}).strict();
export const historyGotEventSchema = z.object({
  ...historyEnvelope,
  detail: historyUtilityDetailSchema,
  type: z.literal("history.got"),
}).strict();
export const historyExportedEventSchema = z.object({
  ...historyEnvelope,
  result: historyExportResultSchema,
  type: z.literal("history.exported"),
}).strict();
export const historyDownloadRecoveredEventSchema = z.object({
  ...historyEnvelope,
  result: cloudDownloadResultSchema,
  type: z.literal("history.download-recovered"),
}).strict();
export const historyVideoSavedEventSchema = z.object({
  ...historyEnvelope,
  result: historyVideoSaveResultSchema,
  type: z.literal("history.video-saved"),
}).strict();
export const historyDeletedEventSchema = z.object({
  ...historyEnvelope,
  result: historyDeleteResultSchema,
  type: z.literal("history.deleted"),
}).strict();
export const historyFailedEventSchema = z.object({
  ...historyEnvelope,
  error: historyUtilityErrorSchema,
  operation: z.enum([
    "list",
    "get",
    "export",
    "recover-download",
    "save-video",
    "delete",
  ]),
  type: z.literal("history.failed"),
}).strict();

export type HistoryUtilityRequestId = z.infer<
  typeof historyUtilityRequestIdSchema
>;
export type HistoryMediaDescriptorV1 = z.infer<
  typeof historyMediaDescriptorSchema
>;
export type HistoryExportGrantV1 = z.infer<typeof historyExportGrantSchema>;
export type HistoryVideoSaveGrantV1 = z.infer<
  typeof historyVideoSaveGrantSchema
>;
export type HistoryUtilityDetailV1 = z.infer<typeof historyUtilityDetailSchema>;
export type HistoryUtilityErrorV1 = z.infer<typeof historyUtilityErrorSchema>;
