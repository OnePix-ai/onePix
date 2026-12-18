import {expect, it} from "vitest";
import {cloudDownloadRequestSchema, cloudDownloadResultSchema, cloudTaskSummarySchema} from "../src/cloud-tasks.js";

const task_id = `task_${"a".repeat(26)}`;
const cloud_task_key = "a".repeat(64);
const row = {cloud_task_key, cloud_task_id:"cgt-20261218221500-abc", provider_id:"volcengine-ark",
  model_id:"doubao-seedance-2-0-260128", capability:"video", status:"download_failed", can_recover:true};
const artifact = {schema_version:1,task_id,kind:"video",id:`art_${"b".repeat(26)}`,digest:"f".repeat(64)};

it("exposes only a safe provider job number and accepts only its local binding as input", () => {
  expect(cloudTaskSummarySchema.parse(row)).toEqual(row);
  expect(cloudTaskSummarySchema.safeParse({...row,model_id:"wavespeed-ai/longcat-avatar-1.5/multi"}).success).toBe(true);
  expect(cloudTaskSummarySchema.safeParse({...row,model_id:"abc/../file"}).success).toBe(false);
  for (const cloud_task_id of ["https://media.invalid/path", "/tmp/key", "secret-token-abc", "a?sig=abc", "abc\n"]) {
    expect(cloudTaskSummarySchema.safeParse({...row,cloud_task_id}).success).toBe(false);
  }
  expect(cloudTaskSummarySchema.safeParse({...row,credential_ref:"private"}).success).toBe(false);
  expect(cloudDownloadRequestSchema.parse({task_id,cloud_task_id:row.cloud_task_id})).toEqual({task_id,cloud_task_id:row.cloud_task_id});
  expect(cloudDownloadRequestSchema.safeParse({task_id,cloud_task_id:"https://cloud.invalid/123"}).success).toBe(false);
  expect(cloudDownloadRequestSchema.parse({task_id,cloud_task_key})).toEqual({task_id,cloud_task_key});
  expect(cloudDownloadRequestSchema.safeParse({task_id,cloud_task_key,cloud_task_id:row.cloud_task_id}).success).toBe(false);
});

it("rejects cross-task results, non-media artifacts and recoverable terminal states", () => {
  expect(cloudDownloadResultSchema.parse({task_id,cloud_task_key,artifact}).artifact).toEqual(artifact);
  for (const bad of [{...artifact,task_id:`task_${"c".repeat(26)}`}, {...artifact,kind:"audio"}]) {
    expect(cloudDownloadResultSchema.safeParse({task_id,cloud_task_key,artifact:bad}).success).toBe(false);
  }
  for (const status of ["failed","detached","downloaded"]) {
    expect(cloudTaskSummarySchema.safeParse({...row,status}).success).toBe(false);
  }
});
