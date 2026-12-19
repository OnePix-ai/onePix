import { cloudDownloadResultSchema, cloudTaskSummarySchema } from "@onepix/contracts";

export function cloudFixture(taskId: string) {
  const result = cloudDownloadResultSchema.parse({
    task_id: taskId, cloud_task_key: "a".repeat(64),
    artifact: {
      schema_version: 1, task_id: taskId, id: `art_${"b".repeat(26)}`, kind: "video", digest: "e".repeat(64),
    },
  });
  const { artifact, ...input } = result;
  if (!artifact) throw Error("Expected a saved artifact");
  const failed = cloudTaskSummarySchema.parse({
    cloud_task_key: input.cloud_task_key, cloud_task_id: "cloud-task-123",
    provider_id: "dashscope", model_id: "happywan", capability: "video",
    status: "download_failed", can_recover: true,
  });
  const downloaded = cloudTaskSummarySchema.parse({
    ...failed, status: "downloaded", can_recover: false, artifact,
  });
  return { input, result: {...result,artifact}, failed, downloaded };
}
