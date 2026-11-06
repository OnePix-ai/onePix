import { describe, expect, expectTypeOf, it } from "vitest";

import {
  directMediaMaterializationRequestSchema,
  directMediaMaterializedResultSchema,
  directMediaResultSourceSchema,
  directMediaResourceResolutionRequestSchema,
  verifyDirectMediaMaterializedResult,
  type DirectMediaResourceResolutionRequest,
  type DirectMediaResourceResolver,
} from "@onepix/provider-adapters";

const taskId = "task_01j00000000000000000000000";
const imageArtifact = {
  digest: "a".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "image",
  schema_version: 1,
  task_id: taskId,
} as const;
const resource = {
  digest: "b".repeat(64),
  id: "res_01j00000000000000000000000",
  schema_version: 1,
  task_id: taskId,
} as const;

describe("direct media materialization contracts", () => {
  it("validates multi-megabyte inline media without overflowing the regex stack", () => {
    const data = "AQID".repeat(1_500_000);
    expect(directMediaResultSourceSchema.safeParse({ data, kind: "base64" }).success).toBe(true);
    expect(directMediaResultSourceSchema.safeParse({ data: `${data.slice(0, -4)}AQJ=`, kind: "base64" }).success).toBe(false);
  });
  it.each([
    ["AQID", true],
    ["AQ==", true],
    ["AQI=", true],
    ["", false],
    ["AQID\n", false],
    ["data:image/png;base64,AQID", false],
    ["AQID=", false],
    ["AQI_", false],
    ["AQI-", false],
    ["AR==", false],
    ["AQJ=", false],
    ["=", false],
    ["==", false],
    ["A=", false],
    ["A==", false],
    ["A?==", false],
    ["A?=", false],
  ])("safeParse never throws for Base64 vector %j", (data, expectedSuccess) => {
    expect(() => directMediaResultSourceSchema.safeParse({ data, kind: "base64" })).not.toThrow();
    expect(directMediaResultSourceSchema.safeParse({ data, kind: "base64" }).success)
      .toBe(expectedSuccess);
  });

  it("accepts only exact base64 or HTTPS URL result sources", () => {
    expect(directMediaMaterializationRequestSchema.parse({
      expected_kind: "image",
      source: { data: "AQID", kind: "base64" },
      task_id: taskId,
    })).toEqual({
      expected_kind: "image",
      source: { data: "AQID", kind: "base64" },
      task_id: taskId,
    });
    expect(directMediaMaterializationRequestSchema.parse({
      expected_kind: "video",
      source: { kind: "url", url: "https://media.example.test/result.mp4?signature=opaque" },
      task_id: taskId,
    })).toMatchObject({ expected_kind: "video", task_id: taskId });
  });

  it.each([
    "",
    "AQID\n",
    "data:image/png;base64,AQID",
    "AQID=",
    "AQI_",
    "AQI-",
    "AR==",
    "AQJ=",
  ])("rejects a non-canonical base64 result source", (data) => {
    expect(() => directMediaMaterializationRequestSchema.parse({
      expected_kind: "image",
      source: { data, kind: "base64" },
      task_id: taskId,
    })).toThrow();
  });

  it("accepts canonical Base64 padding without decoding the payload", () => {
    for (const data of ["AQ==", "AQI="]) {
      expect(directMediaMaterializationRequestSchema.parse({
        expected_kind: "image",
        source: { data, kind: "base64" },
        task_id: taskId,
      }).source).toEqual({ data, kind: "base64" });
    }
  });

  it.each([
    "http://media.example.test/result.png",
    "https://user:secret@media.example.test/result.png",
    "https://media.example.test/result.png#fragment",
    "data:image/png;base64,AQID",
  ])("rejects an unsafe URL result source", (url) => {
    expect(() => directMediaMaterializationRequestSchema.parse({
      expected_kind: "image",
      source: { kind: "url", url },
      task_id: taskId,
    })).toThrow();
  });

  it("accepts probe-derived image and video result metadata only with matching artifacts", () => {
    expect(directMediaMaterializedResultSchema.parse({
      artifact: imageArtifact,
      height: 2,
      kind: "image",
      mime_type: "image/png",
      task_id: taskId,
      width: 3,
    })).toMatchObject({ kind: "image", width: 3, height: 2 });

    expect(() => directMediaMaterializedResultSchema.parse({
      artifact: imageArtifact,
      duration_seconds: 1,
      height: 2,
      kind: "video",
      mime_type: "video/mp4",
      task_id: taskId,
      width: 3,
    })).toThrow();
    expect(() => directMediaMaterializedResultSchema.parse({
      artifact: { ...imageArtifact, task_id: "task_01j00000000000000000000001" },
      height: 2,
      kind: "image",
      mime_type: "image/png",
      task_id: taskId,
      width: 3,
    })).toThrow();
  });

  it("binds resource resolution to the requested task and uses an object-form resolver", () => {
    expect(directMediaResourceResolutionRequestSchema.parse({
      expected_kind: "image",
      resource,
      task_id: taskId,
    })).toEqual({
      expected_kind: "image",
      resource,
      task_id: taskId,
    });
    expect(() => directMediaResourceResolutionRequestSchema.parse({
      expected_kind: "image",
      resource,
      task_id: "task_01j00000000000000000000001",
    })).toThrow();
    expect(directMediaResourceResolutionRequestSchema.parse({
      expected_kind: "audio",
      resource,
      task_id: taskId,
    })).toMatchObject({ expected_kind: "audio", task_id: taskId });
    expectTypeOf<Parameters<DirectMediaResourceResolver["resolve"]>>().toEqualTypeOf<[
      request: DirectMediaResourceResolutionRequest,
      signal: AbortSignal,
    ]>();
  });

  it("verifies that materialization results stay on the requested task and kind", () => {
    const request = directMediaMaterializationRequestSchema.parse({
      expected_kind: "image",
      source: { data: "AQID", kind: "base64" },
      task_id: taskId,
    });
    const result = verifyDirectMediaMaterializedResult(request, {
      artifact: imageArtifact,
      height: 2,
      kind: "image",
      mime_type: "image/png",
      task_id: taskId,
      width: 3,
    });

    expect(result.task_id).toBe(taskId);
    expect(() => verifyDirectMediaMaterializedResult(request, {
      artifact: { ...imageArtifact, task_id: "task_01j00000000000000000000001" },
      height: 2,
      kind: "image",
      mime_type: "image/png",
      task_id: "task_01j00000000000000000000001",
      width: 3,
    })).toThrow();
    expect(() => verifyDirectMediaMaterializedResult(request, {
      artifact: imageArtifact,
      height: 2,
      kind: "video",
      mime_type: "video/mp4",
      task_id: taskId,
      width: 3,
    })).toThrow();
  });
});
