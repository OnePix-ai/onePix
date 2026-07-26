import type { ArtifactRef, TaskId } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import {
  adapterIdentitySchema,
  generationDiagnosticSchema,
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  redactGenerationDetail,
  textGenerationRequestSchema,
  videoGenerationRequestSchema,
  videoGenerationResultSchema,
  workflowCollectRequestSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
} from "@onepix/model-ports";

const taskId = "20260724_000000_task3" as TaskId;
const otherTaskId = "20260724_000000_other" as TaskId;
const correlationId = "correlation_0123456789abcdefghijklmnop";

function artifact(kind: ArtifactRef["kind"] = "image", owner = taskId): ArtifactRef {
  return {
    digest: "a".repeat(64),
    id: "art_01k00000000000000000000003",
    kind,
    schema_version: 1,
    task_id: owner,
  } as ArtifactRef;
}

const selection = {
  model_id: "flux-1-dev",
  provider_id: "runninghub",
  workflow_id: "image-to-video/v1",
};

describe("provider-neutral generation contracts", () => {
  it("rejects provider SDK fields from strict generation requests", () => {
    const validTextRequest = {
      correlation_id: correlationId,
      max_output_tokens: 512,
      prompt: "A precise provider-neutral prompt",
      response_format: "text" as const,
      selection,
      task_id: taskId,
      temperature: 0.7,
    };

    expect(textGenerationRequestSchema.parse(validTextRequest)).toEqual(validTextRequest);
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      apiKey: "must-not-cross",
    })).toThrow();
    expect(() => imageGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: Number.POSITIVE_INFINITY,
      parameters: { guidance: 7 },
      prompt: "A bounded image prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      parameters: { enabled: true, nested: { seed: 7 } },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).not.toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      parameters: { started_at: new Date() },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      parameters: { output: "C:\\private\\render.mp4" },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      parameters: { provider: { apiKey: "must-not-cross" } },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      parameters: { output: "/private/render.mp4" },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
  });

  it("accepts only task-owned media artifacts with normalized finite metadata", () => {
    expect(imageGenerationResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifact: artifact("image"),
      diagnostics: [],
      height: 1_024,
      mime_type: "image/png",
      task_id: taskId,
      width: 1_024,
    })).toMatchObject({ artifact: { task_id: taskId } });
    expect(() => imageGenerationResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifact: artifact("image", otherTaskId),
      diagnostics: [],
      height: 1_024,
      mime_type: "image/png",
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifact: artifact("video"),
      diagnostics: [],
      duration_seconds: Number.NaN,
      height: 576,
      mime_type: "video/mp4",
      width: 1_024,
    })).toThrow();
  });

  it("redacts bounded diagnostic details with speech-compatible patterns", () => {
    const detail = redactGenerationDetail(
      `Bearer private-token https://private.invalid C:\\private\\token.txt /private/token.txt ${"x".repeat(2_000)}`,
      "private-token",
    );

    expect(detail).not.toContain("private-token");
    expect(detail).not.toContain("https://private.invalid");
    expect(detail).not.toContain("C:\\private\\token.txt");
    expect(detail).not.toContain("/private/token.txt");
    expect(detail).toHaveLength(1_024);
    expect(generationDiagnosticSchema.parse({
      code: "UNAVAILABLE",
      detail,
      retryable: true,
    })).toEqual({ code: "UNAVAILABLE", detail, retryable: true });
  });
});

describe("workflow lifecycle contract", () => {
  it("preserves the submission ref for collect without provider client state", () => {
    const submission = workflowSubmissionSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      external_task_ref: "job_fixture_01",
      schema_version: 1,
      submitted_at: "2026-07-24T00:00:00.000Z",
    });
    expect(submission.external_task_ref).toBe("job_fixture_01");
    expect(adapterIdentitySchema.parse(submission.adapter)).toEqual(submission.adapter);
    expect(workflowCollectRequestSchema.parse({
      correlation_id: correlationId,
      external_task_ref: submission.external_task_ref,
      task_id: taskId,
    })).toMatchObject({ external_task_ref: "job_fixture_01" });
    expect(() => workflowCollectRequestSchema.parse({
      correlation_id: correlationId,
      external_task_ref: submission.external_task_ref,
      task_id: taskId,
      client: { apiKey: "must-not-cross" },
    })).toThrow();
  });

  it("rejects workflow media that is not owned by the request task", () => {
    expect(() => workflowExecutionResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifacts: [artifact("video", otherTaskId)],
      diagnostics: [],
      external_task_ref: "job_fixture_01",
      task_id: taskId,
    })).toThrow();
  });
});
