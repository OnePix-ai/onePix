import { artifactRefSchema, sha256Schema, taskIdSchema } from "@onepix/domain";
import { modelIdSchema, opaqueExternalTaskRefSchema, providerIdSchema } from "@onepix/model-ports";
import { z } from "zod";

// A typed number can only verify an existing receipt. It cannot authorize a new job.
const cloudTaskId = opaqueExternalTaskRefSchema.refine(id => /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id));
const media = artifactRefSchema.refine(ref => ref.kind === "image" || ref.kind === "video");
export const cloudTaskSummarySchema = z.object({
  cloud_task_key: sha256Schema,
  cloud_task_id: cloudTaskId,
  provider_id: providerIdSchema,
  model_id: modelIdSchema.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/u),
  capability: z.enum(["image", "video"]),
  status: z.enum(["accepted", "download_failed", "downloaded", "failed", "detached"]),
  can_recover: z.boolean(),
  remote_status: z.enum(["queued","running","succeeded","failed","cancelled"]).optional(),
  checked_at: z.string().datetime().optional(),
  next_action: z.enum(["refresh_cloud_status","recover-download","reconcile","wait","report","inspect"]).optional(),
  retry_after_ms: z.number().int().positive().max(60_000).optional(),
  retry_generation: z.literal(false).optional(),
  issue: z.enum(["check_unavailable","download_unavailable","configuration_unavailable","execution_busy","reconciliation_pending"]).optional(),
  artifact: media.optional(),
}).strict().refine(row =>
  (!row.artifact || row.status === "downloaded" && row.artifact.kind === row.capability) &&
  (!row.can_recover || row.status === "download_failed" || row.status === "accepted"),
);
export type CloudTaskSummaryV1 = z.infer<typeof cloudTaskSummarySchema>;

const boundRequest = z.object({
  task_id: taskIdSchema,
  cloud_task_key: sha256Schema,
}).strict();
export const cloudDownloadRequestSchema = z.union([
  boundRequest.extend({refresh_only:z.literal(true).optional()}),
  z.object({ task_id: taskIdSchema, cloud_task_id: cloudTaskId }).strict(),
  boundRequest.extend({follow_until_ready:z.literal(true)}),
]);
export type CloudDownloadRequestV1 = z.infer<typeof cloudDownloadRequestSchema>;

export const cloudDownloadResultSchema = boundRequest.extend({
  artifact: media.optional(),
  cloud_task: cloudTaskSummarySchema.optional(),
}).refine(result => result.artifact
  ? result.task_id === result.artifact.task_id && !result.cloud_task
  : !!result.cloud_task && result.cloud_task.cloud_task_key === result.cloud_task_key &&
    (!result.cloud_task.artifact || result.cloud_task.artifact.task_id === result.task_id));
export type CloudDownloadResultV1 = z.infer<typeof cloudDownloadResultSchema>;
