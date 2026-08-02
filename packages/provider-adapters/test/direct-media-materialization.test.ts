import { describe, expect, it } from "vitest";

import {
  directMediaMaterializationRequestSchema,
  directMediaMaterializedResultSchema,
} from "@onepix/provider-adapters";

const taskId = "task_01j00000000000000000000000";
const imageArtifact = {
  digest: "a".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "image",
  schema_version: 1,
  task_id: taskId,
} as const;

describe("direct media materialization contracts", () => {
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
  ])("rejects a non-canonical base64 result source", (data) => {
    expect(() => directMediaMaterializationRequestSchema.parse({
      expected_kind: "image",
      source: { data, kind: "base64" },
      task_id: taskId,
    })).toThrow();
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
      width: 3,
    })).toMatchObject({ kind: "image", width: 3, height: 2 });

    expect(() => directMediaMaterializedResultSchema.parse({
      artifact: imageArtifact,
      duration_seconds: 1,
      height: 2,
      kind: "video",
      mime_type: "video/mp4",
      width: 3,
    })).toThrow();
  });
});
