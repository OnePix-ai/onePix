import { cloudTaskSummarySchema, type CloudTaskSummaryV1 } from "./cloud-tasks.js";
import {styleExecutionSummarySchema} from "@onepix/domain";
import { z } from "zod";
import {
  historyJsonValueSchema,
  isoDateTimeSchema,
  onePixErrorCodeSchema,
  onePixErrorRecordSchema,
  projectIdSchema,
  previewMediaExtensions,
  videoTypeFromPath,
  sha256Schema,
  taskIdSchema,
  taskResourceUsageSchema,
  taskStatusSchema,
} from "@onepix/domain";
import { historyProjectGroupSchema } from "./project.js";
import { taskCreationPresetSchema } from "./task-creation.js";

const unsafeRendererTextPattern =
  /[\u0000-\u001f\u007f]|\b[a-z][a-z0-9+.-]*:\/\/|\b(?:access[_-]?key|api[_-]?key|auth|authorization|bearer|credential|password|secret|token)\s*[:=]/iu;
const absolutePathPattern =
  /(?:^|[\s("'`])(?:\/(?:[^\s/]+\/)*[^\s/]+|[a-z]:[\\/][^\s]*|\\\\[^\s\\]+\\[^\s]+)/iu;
const sensitiveFactKeyPattern =
  /(?:accesskey|apikey|authorization|bearer|cookie|credential|password|privatekey|secret|token)$/u;

export const normalizedRendererTextSchema = z.string().trim().min(1)
  .superRefine((value, context) => {
    if (unsafeRendererTextPattern.test(value) || absolutePathPattern.test(value)) {
      context.addIssue({
        code: "custom",
        message: "History text is not renderer-safe",
      });
    }
  });

const pipelineIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const nonNegativeFiniteSchema = z.number().finite().nonnegative();

export const historyListQuerySchema = z.object({
  group: historyProjectGroupSchema.optional(),
  page: z.number().int().min(1).max(1_000_000).default(1),
  page_size: z.number().int().min(1).max(100).default(20),
  pipeline_id: pipelineIdSchema.optional(),
  schema_version: z.literal(1),
  search: normalizedRendererTextSchema.refine(
    (value) => [...value].length <= 128,
    "History search must contain at most 128 characters",
  ).optional(),
  sort: z.enum([
    "created_desc",
    "created_asc",
    "updated_desc",
    "updated_asc",
  ]).default("created_desc"),
  status: taskStatusSchema.optional(),
}).strict();

export const historyTaskSummarySchema = z.object({
  completed_at: isoDateTimeSchema.nullable(),
  created_at: isoDateTimeSchema,
  diagnostic_code: onePixErrorCodeSchema.nullable(),
  duration_seconds: nonNegativeFiniteSchema.nullable(),
  export_available: z.boolean(),
  frame_count: z.number().int().safe().nonnegative(),
  has_final_video: z.boolean(),
  stage_preview: z.literal(true).optional(),
  persistence_warning: z.boolean(),
  pipeline_id: pipelineIdSchema,
  project_id: projectIdSchema.optional(),
  resumable: z.boolean(),
  series_recovery_available: z.literal(true).optional(),
  series_supplement_available: z.literal(true).optional(),
  similar_task_available: z.boolean().optional(),
  schema_version: z.literal(1),
  status: taskStatusSchema,
  task_id: taskIdSchema,
  title: normalizedRendererTextSchema.pipe(z.string().max(256)),
  updated_at: isoDateTimeSchema,
}).strict().superRefine((summary, context) => {
  if (summary.stage_preview && summary.has_final_video) {
    context.addIssue({ code: "custom", message: "A stage preview cannot be a final video", path: ["has_final_video"] });
  }
  const createdAt = Date.parse(summary.created_at);
  if (
    summary.completed_at !== null &&
    Date.parse(summary.completed_at) < createdAt
  ) {
    context.addIssue({
      code: "custom",
      message: "History completion cannot precede creation",
      path: ["completed_at"],
    });
  }
  if (Date.parse(summary.updated_at) < createdAt) {
    context.addIssue({
      code: "custom",
      message: "History update cannot precede creation",
      path: ["updated_at"],
    });
  }
});

export const historyStatusCountsSchema = z.object({
  awaiting_review: z.number().int().safe().nonnegative().optional(),
  cancelled: z.number().int().safe().nonnegative(),
  completed: z.number().int().safe().nonnegative(),
  failed: z.number().int().safe().nonnegative(),
  interrupted: z.number().int().safe().nonnegative(),
  pending: z.number().int().safe().nonnegative(),
  running: z.number().int().safe().nonnegative(),
  schema_version: z.literal(1),
  total: z.number().int().safe().nonnegative(),
}).strict().superRefine((counts, context) => {
  const sum = counts.cancelled + counts.completed + counts.failed +
    counts.interrupted + counts.pending + counts.running + (counts.awaiting_review ?? 0);
  if (sum !== counts.total) {
    context.addIssue({
      code: "custom",
      message: "History status total must equal its parts",
      path: ["total"],
    });
  }
});

export const historyPageSchema = z.object({
  items: z.array(historyTaskSummarySchema).max(100),
  page: z.number().int().min(1).max(1_000_000),
  page_size: z.number().int().min(1).max(100),
  schema_version: z.literal(1),
  stats: historyStatusCountsSchema,
  total: z.number().int().safe().nonnegative(),
  total_pages: z.number().int().safe().nonnegative(),
}).strict().superRefine((page, context) => {
  if (page.items.length > page.page_size) {
    context.addIssue({
      code: "custom",
      message: "History page exceeds its page size",
      path: ["items"],
    });
  }
  const expectedPages = page.total === 0 ? 0 : Math.ceil(page.total / page.page_size);
  if (page.total_pages !== expectedPages) {
    context.addIssue({
      code: "custom",
      message: "History total pages must match total and page size",
      path: ["total_pages"],
    });
  }
  const offset = (page.page - 1) * page.page_size;
  const expectedItems = Math.min(page.page_size, Math.max(0, page.total - offset));
  if (page.items.length !== expectedItems) {
    context.addIssue({
      code: "custom",
      message: "History item count must match the requested page",
      path: ["items"],
    });
  }
});

const historyMediaTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
]);

export const historyMediaRefSchema = z.object({
  digest: sha256Schema,
  expires_at: isoDateTimeSchema,
  id: z.string().regex(/^history_media_[a-z0-9]{26}$/u),
  media_type: historyMediaTypeSchema,
  purpose: z.enum(["final_playback", "frame_preview"]),
  schema_version: z.literal(1),
  size: z.number().int().safe().nonnegative(),
  task_id: taskIdSchema,
  url: z.string(),
}).strict().superRefine((reference, context) => {
  const expected =
    `onepix-media://${reference.id}/${reference.digest}.${previewMediaExtensions[reference.media_type]}`;
  if (reference.url !== expected) {
    context.addIssue({
      code: "custom",
      message: "History media URL must match its opaque identity",
      path: ["url"],
    });
  }
  if (
    reference.purpose === "final_playback" &&
    !reference.media_type.startsWith("video/")
  ) {
    context.addIssue({
      code: "custom",
      message: "Final history playback must be a video",
      path: ["media_type"],
    });
  }
});

export const historyFrameSummarySchema = z.object({
  duration_seconds: nonNegativeFiniteSchema,
  index: z.number().int().safe().nonnegative(),
  media: historyMediaRefSchema.optional(),
  media_kind: z.enum(["image", "video"]).nullable(),
  narration: normalizedRendererTextSchema.pipe(z.string().max(10_000)),
  schema_version: z.literal(1),
}).strict().superRefine((frame, context) => {
  if (frame.media !== undefined) {
    if (frame.media.purpose !== "frame_preview") {
      context.addIssue({
        code: "custom",
        message: "Frame media must use the frame preview purpose",
        path: ["media", "purpose"],
      });
    }
    const expectedKind = frame.media.media_type.startsWith("video/")
      ? "video"
      : "image";
    if (frame.media_kind !== expectedKind) {
      context.addIssue({
        code: "custom",
        message: "Frame media kind must match its media type",
        path: ["media_kind"],
      });
    }
  }
});

const historyFactKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u)
  .refine(
    (value) => !sensitiveFactKeyPattern.test(value.replaceAll("_", "")),
    "Sensitive history fact keys are not allowed",
  );

export const historyFactSchema = z.object({
  key: historyFactKeySchema,
  label: normalizedRendererTextSchema.pipe(z.string().max(128)),
  value: historyJsonValueSchema,
}).strict();

type CloudTaskMedia = Pick<HistoryMediaRefV1, "task_id" | "purpose" | "digest" | "media_type"> & { path?: string };

export function validateHistoryCloudTasks(
  detail: {
    summary: HistoryTaskSummaryV1;
    allow_cloud_task_lookup?: true | undefined;
    cloud_tasks?: (CloudTaskSummaryV1 & { media?: CloudTaskMedia | undefined })[] | undefined;
  },
  context: z.RefinementCtx,
) {
  if (detail.allow_cloud_task_lookup && (detail.summary.status !== "failed" ||
      detail.summary.pipeline_id !== "standard" || detail.cloud_tasks?.length)) {
    context.addIssue({ code: "custom", message: "Invalid cloud task lookup", path: ["allow_cloud_task_lookup"] });
  }
  const keys = new Set<string>();
  for (const [index, row] of (detail.cloud_tasks ?? []).entries()) {
    const { artifact, media } = row;
    const canRestore = detail.summary.status === "failed" || detail.summary.status === "interrupted";
    if (
      keys.has(row.cloud_task_key) ||
      (artifact && artifact.task_id !== detail.summary.task_id) ||
      (row.can_recover && !canRestore) ||
      (media && (!canRestore || !artifact ||
        media.task_id !== detail.summary.task_id ||
        media.purpose !== "frame_preview" ||
        media.digest !== artifact.digest ||
        !media.media_type.startsWith(`${artifact.kind}/`) ||
        (media.path !== undefined && media.path !== `media/${artifact.id}.${previewMediaExtensions[media.media_type]}`)))
    ) {
      context.addIssue({ code: "custom", message: "Invalid cloud task binding", path: ["cloud_tasks", index] });
    }
    keys.add(row.cloud_task_key);
  }
}

export const historyDetailSchema = z.object({
  allow_cloud_task_lookup: z.literal(true).optional(),
  cloud_tasks: z.array(cloudTaskSummarySchema.safeExtend({ media: historyMediaRefSchema.optional() })).max(4096).optional(),
  style_execution:styleExecutionSummarySchema.optional(),
  creation_preset: taskCreationPresetSchema.optional(),
  delete_eligible: z.boolean(),
  export_eligible: z.boolean(),
  facts: z.array(historyFactSchema).max(64),
  final_media: historyMediaRefSchema.optional(),
  last_frame: historyMediaRefSchema.refine(
    frame => frame.media_type === "image/jpeg" && frame.purpose === "frame_preview",
    "Expected a JPEG last frame",
  ).optional(),
  frames: z.array(historyFrameSummarySchema).max(10_000),
  resource_usage: taskResourceUsageSchema.optional(),
  schema_version: z.literal(1),
  summary: historyTaskSummarySchema,
  terminal_diagnostic: onePixErrorRecordSchema.nullable(),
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
  for (let index = 1; index < detail.frames.length; index += 1) {
    if (detail.frames[index]!.index <= detail.frames[index - 1]!.index) {
      context.addIssue({
        code: "custom",
        message: "History frames must be strictly ordered by index",
        path: ["frames", index, "index"],
      });
    }
  }
  const factKeys = detail.facts.map(({ key }) => key);
  if (new Set(factKeys).size !== factKeys.length) {
    context.addIssue({
      code: "custom",
      message: "History fact keys must be unique",
      path: ["facts"],
    });
  }
  for (const [index, reference] of [
    ...(detail.final_media === undefined ? [] : [detail.final_media]),
    ...(detail.last_frame === undefined ? [] : [detail.last_frame]),
    ...detail.frames.flatMap((frame) => frame.media === undefined ? [] : [frame.media]),
  ].entries()) {
    if (reference.task_id !== detail.summary.task_id) {
      context.addIssue({
        code: "custom",
        message: "History media must belong to the detail task",
        path: ["media", index, "task_id"],
      });
    }
  }
  if (
    detail.final_media !== undefined &&
    detail.final_media.purpose !== "final_playback"
  ) {
    context.addIssue({
      code: "custom",
      message: "Final media must use the playback purpose",
      path: ["final_media", "purpose"],
    });
  }
});

const historyImportItemSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["imported", "already_imported", "conflict"]),
    task_id: taskIdSchema,
  }).strict(),
  z.object({
    diagnostic_code: onePixErrorCodeSchema,
    status: z.literal("invalid"),
    task_id: taskIdSchema.nullable(),
  }).strict(),
]);

const historyImportCountsSchema = z.object({
  already_imported: z.number().int().safe().nonnegative(),
  conflict: z.number().int().safe().nonnegative(),
  imported: z.number().int().safe().nonnegative(),
  invalid: z.number().int().safe().nonnegative(),
  total: z.number().int().safe().nonnegative(),
}).strict();

export const historyImportResultSchema = z.discriminatedUnion("status", [
  z.object({ schema_version: z.literal(1), status: z.literal("cancelled") })
    .strict(),
  z.object({
    counts: historyImportCountsSchema,
    items: z.array(historyImportItemSchema).max(100_000),
    schema_version: z.literal(1),
    status: z.literal("completed"),
  }).strict().superRefine((result, context) => {
    const actual = {
      already_imported: 0,
      conflict: 0,
      imported: 0,
      invalid: 0,
    };
    for (const item of result.items) {
      actual[item.status] += 1;
    }
    for (const key of Object.keys(actual) as (keyof typeof actual)[]) {
      if (actual[key] !== result.counts[key]) {
        context.addIssue({
          code: "custom",
          message: "History import count must match its items",
          path: ["counts", key],
        });
      }
    }
    if (result.counts.total !== result.items.length) {
      context.addIssue({
        code: "custom",
        message: "History import total must match its items",
        path: ["counts", "total"],
      });
    }
  }),
]);

export const historyExportResultSchema = z.discriminatedUnion("status", [
  z.object({ schema_version: z.literal(1), status: z.literal("cancelled") })
    .strict(),
  z.object({
    display_name: normalizedRendererTextSchema.pipe(z.string().max(255))
      .refine((value) => value.endsWith(".zip"), "History export must be a ZIP"),
    schema_version: z.literal(1),
    status: z.literal("exported"),
  }).strict(),
]);

export const historyVideoSaveResultSchema = z.discriminatedUnion("status", [
  z.object({ schema_version: z.literal(1), status: z.literal("cancelled") })
    .strict(),
  z.object({
    display_name: normalizedRendererTextSchema.pipe(z.string().max(255))
      .refine(
        (value) => videoTypeFromPath(value) !== undefined,
        "History video save must use a supported video extension",
      ),
    schema_version: z.literal(1),
    status: z.literal("saved"),
  }).strict(),
]);

export const historyDeleteResultSchema = z.discriminatedUnion("status", [
  z.object({
    schema_version: z.literal(1),
    status: z.literal("cancelled"),
    task_id: taskIdSchema,
  }).strict(),
  z.object({
    persistence_warning: z.literal(true).optional(),
    schema_version: z.literal(1),
    status: z.literal("deleted"),
    task_id: taskIdSchema,
  }).strict(),
]);

export type HistoryListQueryV1 = z.output<typeof historyListQuerySchema>;
export type HistoryTaskSummaryV1 = z.output<typeof historyTaskSummarySchema>;
export type HistoryStatusCountsV1 = z.output<typeof historyStatusCountsSchema>;
export type HistoryPageV1 = z.output<typeof historyPageSchema>;
export type HistoryMediaRefV1 = z.output<typeof historyMediaRefSchema>;
export type HistoryFrameSummaryV1 = z.output<typeof historyFrameSummarySchema>;
export type HistoryFactV1 = z.output<typeof historyFactSchema>;
export type HistoryDetailV1 = z.output<typeof historyDetailSchema>;
export type HistoryImportResultV1 = z.output<typeof historyImportResultSchema>;
export type HistoryExportResultV1 = z.output<typeof historyExportResultSchema>;
export type HistoryVideoSaveResultV1 = z.output<
  typeof historyVideoSaveResultSchema
>;
export type HistoryDeleteResultV1 = z.output<typeof historyDeleteResultSchema>;
export { taskResourceUsageSchema } from "@onepix/domain";
export type { TaskResourceUsageV1 } from "@onepix/domain";
