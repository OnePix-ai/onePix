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
  boundRequest,
  z.object({ task_id: taskIdSchema, cloud_task_id: cloudTaskId }).strict(),
]);
export type CloudDownloadRequestV1 = z.infer<typeof cloudDownloadRequestSchema>;

export const cloudDownloadResultSchema = boundRequest.extend({
  artifact: media,
}).refine(result => result.task_id === result.artifact.task_id);
export type CloudDownloadResultV1 = z.infer<typeof cloudDownloadResultSchema>;
