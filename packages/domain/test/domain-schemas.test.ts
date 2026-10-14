import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  actionTransferPipelineStages,
  artifactRefSchema,
  configSnapshotSchema,
  historyJsonValueSchema,
  imageToVideoPipelineStages,
  isoDateTimeSchema,
  onePixErrorRecordSchema,
  pipelineEventSchema,
  pipelineRequestSchema,
  pipelineStages,
  relativeArtifactPathSchema,
  previewRefSchema,
  resourceRefSchema,
  sha256Schema,
  storyboardConfigSchema,
  storyboardSchema,
  taskEventPayloadSchema,
  taskEventRecordSchema,
  taskIdSchema,
  taskMetadataSchema,
  taskRunSchema,
  templateBundleRefSchema,
  traceEventSchema,
} from "@onepix/domain";

const timestamp = "2026-07-13T12:00:00.000Z";

function completedEvent(output: unknown) {
  return {
    output,
    schema_version: 1,
    sequence: 1,
    timestamp,
    type: "pipeline.completed",
  };
}

function traceEvent(attributes: Record<string, unknown>, name = "fixture.trace") {
  return {
    attributes,
    name,
    schema_version: 1,
    sequence: 2,
    timestamp,
  };
}

function progressEvent(detail: string) {
  return {
    detail,
    progress: 0.5,
    schema_version: 1,
    sequence: 3,
    stage: "produce_assets",
    timestamp,
    type: "stage.progress",
  };
}

function failedEvent(message: string) {
  return {
    error: {
      code: "PROVIDER_TRANSIENT",
      message,
      retryable: true,
    },
    schema_version: 1,
    sequence: 4,
    timestamp,
    type: "pipeline.failed",
  };
}

function taskEventPayload(event: unknown, kind: "pipeline" | "trace" = "pipeline") {
  return { event, kind };
}

function taskEventRecord(event: unknown, kind: "pipeline" | "trace" = "pipeline") {
  return {
    ...taskEventPayload(event, kind),
    journal_sequence: 0,
    schema_version: 1,
    task_id: "task_fixture",
  };
}

describe("Domain schemas", () => {
  it("requires a closed Provider invocation scope on persisted task runs", () => {
    const run = {
      created_at: timestamp,
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      schema_version: 1,
      status: "running",
      task_id: "task_provider_scope",
      updated_at: timestamp,
    };
    expect(taskRunSchema.parse(run)).toEqual(run);
    expect(taskRunSchema.safeParse({
      ...run,
      provider_invocation_scope: "agent-interactive",
    }).success).toBe(true);
    const { provider_invocation_scope: _scope, ...missing } = run;
    expect(taskRunSchema.safeParse(missing).success).toBe(false);
    expect(taskRunSchema.safeParse({
      ...run,
      provider_invocation_scope: "batch",
    }).success).toBe(false);
    expect(pipelineRequestSchema.safeParse({
      input: {},
      pipeline_id: "standard",
      pipeline_version: "1.0.0",
      provider_invocation_scope: "agent-interactive",
      schema_version: 1,
    }).success).toBe(false);
  });

  it("defines strict opaque media refs without paths or URLs", () => {
    const digest = "a".repeat(64);
    const resource = {
      digest,
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: "task_01j00000000000000000000000",
    };

    expect(resourceRefSchema.parse(resource)).toEqual(resource);
    expect(() =>
      resourceRefSchema.parse({
        ...resource,
        path: "/private/input.png",
      }),
    ).toThrow();
    expect(() => resourceRefSchema.parse({ ...resource, id: "https://example.invalid/input.png" })).toThrow();
    expect(() => sha256Schema.parse("A".repeat(64))).toThrow();
  });

  it("uses distinct strict shapes for artifact and preview refs", () => {
    const digest = "b".repeat(64);
    const task_id = "task_01j00000000000000000000000";

    expect(
      artifactRefSchema.parse({
        digest,
        id: "art_01j00000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id,
      }),
    ).toMatchObject({ kind: "image", task_id });
    expect(
      previewRefSchema.parse({
        digest,
        expires_at: "2026-07-17T12:00:00.000Z",
        id: "preview_01j00000000000000000000000",
        schema_version: 1,
        task_id,
      }),
    ).toMatchObject({ task_id });
  });

  it("accepts the approved stable onePix template bundle ref", () => {
    const bundle = {
      digest: "c".repeat(64),
      id: "onepix.1080x1920.image-default",
      version: "1.0.0",
    };

    expect(templateBundleRefSchema.parse(bundle)).toEqual(bundle);
  });

  it.each([
    "https://example.invalid/template",
    "/templates/1080x1920/image-default",
    "../onepix.1080x1920.image-default",
    "onepix.1080x1920/image-default",
    " onepix.1080x1920.image-default",
    "onepix.1080x1920.image default",
    "onepix..image-default",
    "onepix.1080x1920.image_default",
    "OnePix.1080x1920.image-default",
  ])("rejects unsafe or malformed template bundle ID %j", (id) => {
    expect(() =>
      templateBundleRefSchema.parse({
        digest: "c".repeat(64),
        id,
        version: "1.0.0",
      }),
    ).toThrow();
  });

  it("defines the canonical pipeline stage order", () => {
    expect(pipelineStages).toEqual([
      "setup_environment",
      "generate_content",
      "determine_title",
      "plan_visuals",
      "initialize_storyboard",
      "prepare_production",
      "produce_assets",
      "post_production",
      "finalize",
    ]);
    expect(imageToVideoPipelineStages).toEqual([
      "setup_environment",
      "resolve_capability",
      "generate_video",
      "verify_and_publish",
      "finalize",
    ]);
    expect(actionTransferPipelineStages).toEqual([
      "setup_environment",
      "resolve_capability",
      "generate_video",
      "verify_and_publish",
      "finalize",
    ]);
  });

  it("accepts current and legacy task identifiers", () => {
    expect(taskIdSchema.parse("task_7f3e")).toBe("task_7f3e");
    expect(taskIdSchema.parse("20250102_030405_abcd")).toBe("20250102_030405_abcd");
    expect(() => taskIdSchema.parse("../escape")).toThrow();
  });

  it("applies the exact legacy storyboard defaults", () => {
    expect(storyboardConfigSchema.parse({ media_width: 1080, media_height: 1920 })).toMatchObject({
      frame_template: "1080x1920/default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: 5,
      tts_inference_mode: "local",
      video_fps: 30,
    });
  });

  it("reads legacy storyboard aliases without writing them into the canonical value", () => {
    const config = storyboardConfigSchema.parse({
      image_height: 1920,
      image_width: 1080,
      image_workflow: "selfhost/image_flux.json",
    });
    expect(config).toMatchObject({
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
    });
    expect(config).not.toHaveProperty("image_width");
    expect(config).not.toHaveProperty("image_height");
    expect(config).not.toHaveProperty("image_workflow");
  });

  it("preserves explicit canonical media workflow presence", () => {
    expect(
      storyboardConfigSchema.parse({
        image_workflow: null,
        media_height: 1920,
        media_width: 1080,
        media_workflow: null,
      }).media_workflow,
    ).toBeNull();
    expect(
      storyboardConfigSchema.parse({
        image_workflow: "selfhost/image_flux.json",
        media_height: 1920,
        media_width: 1080,
        media_workflow: "selfhost/image_flux.json",
      }).media_workflow,
    ).toBe("selfhost/image_flux.json");
  });

  it.each([
    { image_workflow: "selfhost/image_flux.json", media_workflow: null },
    { image_workflow: null, media_workflow: "selfhost/image_flux.json" },
    { image_workflow: "legacy.json", media_workflow: "current.json" },
  ])("rejects conflicting canonical and legacy media workflows: %j", (workflows) => {
    expect(() =>
      storyboardConfigSchema.parse({
        media_height: 1920,
        media_width: 1080,
        ...workflows,
      }),
    ).toThrow();
  });

  it("rejects unknown storyboard configuration keys", () => {
    expect(() =>
      storyboardConfigSchema.parse({
        media_height: 1920,
        media_width: 1080,
        unreviewed: true,
      }),
    ).toThrow();
  });

  it("defines a strict versioned configuration snapshot envelope", () => {
    const config = storyboardConfigSchema.parse({
      api_video_params: { duration: 5 },
      media_height: 1920,
      media_width: 1080,
      task_id: "task_fixture",
    });
    const snapshot = {
      config,
      schema_version: 1,
      task_id: "task_fixture",
    };

    expect(configSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(() => configSnapshotSchema.parse({ ...snapshot, unreviewed: true })).toThrow();

    const unsafe = configSnapshotSchema.parse({
      ...snapshot,
      config: {
        ...config,
        template_params: { raw_model_response: { body: "provider-secret" } },
      },
    });
    expect(() => historyJsonValueSchema.parse(unsafe)).toThrow();
  });

  it("allows safe relative artifact paths including spaces", () => {
    expect(relativeArtifactPathSchema.parse("frames/local image/01.png")).toBe(
      "frames/local image/01.png",
    );
  });

  it.each(["/tmp/file", "../file", "frames/../../file", "frames\\file", "a\0b"])(
    "rejects unsafe artifact path %j",
    (value) => {
      expect(() => relativeArtifactPathSchema.parse(value)).toThrow();
    },
  );

  it("uses strict pipeline requests with a semantic version", () => {
    expect(
      pipelineRequestSchema.parse({
        input: { seed: 1 },
        pipeline_id: "asset-based",
        pipeline_version: "1.0.0",
        schema_version: 1,
      }),
    ).toMatchObject({ pipeline_id: "asset-based", pipeline_version: "1.0.0" });
    expect(() =>
      pipelineRequestSchema.parse({
        input: {},
        pipeline_id: "asset-based",
        pipeline_version: "1",
        schema_version: 1,
      }),
    ).toThrow();
  });

  it("keeps execution sequences separate from journal allocation", () => {
    expect(
      pipelineEventSchema.parse({
        pipeline_id: "asset-based",
        pipeline_version: "1.0.0",
        schema_version: 1,
        sequence: 0,
        timestamp: "2026-07-13T12:00:00.000Z",
        type: "pipeline.started",
      }).sequence,
    ).toBe(0);
    expect(
      traceEventSchema.parse({
        attributes: { attempt: 1 },
        name: "pipeline.started",
        schema_version: 1,
        sequence: 0,
        timestamp: "2026-07-13T12:00:00.000Z",
      }).sequence,
    ).toBe(0);
  });

  it("preserves arbitrary safe event JSON", () => {
    const safeValue = {
      empty: null,
      nested: [{ count: 3, enabled: true }],
      provider_name: "fixture",
      url: "https://fixture.invalid/result?part=1&mode=preview",
    };

    expect(pipelineEventSchema.parse(completedEvent(safeValue))).toEqual(
      completedEvent(safeValue),
    );
    expect(traceEventSchema.parse(traceEvent({ payload: safeValue })).attributes).toEqual({
      payload: safeValue,
    });
  });

  it.each([
    ["token accounting keys", { input_token_count: 3 }],
    ["ordinary words containing secret", { secretary: "meeting notes" }],
    ["ordinary Basic text", { message: "Basic training" }],
    ["ordinary bearer text", { message: "bearer of the news" }],
    [
      "ordinary unsigned URL queries",
      { url: "https://fixture.invalid/result?part=1&mode=preview" },
    ],
  ])("accepts safe history JSON with %s", (_case, safeValue) => {
    expect(pipelineEventSchema.parse(completedEvent(safeValue))).toEqual(
      completedEvent(safeValue),
    );
    expect(traceEventSchema.parse(traceEvent({ payload: safeValue })).attributes).toEqual({
      payload: safeValue,
    });
  });

  it.each([
    { nested: { api_key: "secret-value" } },
    { nested: { access_token: "token-value" } },
    { nested: { client_secret: "secret-value" } },
    { nested: [{ privateKey: "private-value" }] },
    { raw_model_response: { text: "unreviewed" } },
    { provider_response: { id: "provider-result" } },
    { header: "Authorization: Bearer authorization-value" },
    { message: "Authorization: Basic authorization-value" },
    {
      url: "https://storage.invalid/file?X-Amz-Signature=signed-value&part=1",
    },
    { callback: "https://fixture.invalid/callback?token=query-secret" },
  ])("rejects unsafe history JSON recursively: %j", (unsafeValue) => {
    expect(() => pipelineEventSchema.parse(completedEvent(unsafeValue))).toThrow();
    expect(() => traceEventSchema.parse(traceEvent({ payload: unsafeValue }))).toThrow();
  });

  it.each([
    "Basic training",
    "bearer of the news",
    "https://fixture.invalid/result?part=1&mode=preview",
  ])("accepts safe persisted event text: %j", (safeText) => {
    expect(
      onePixErrorRecordSchema.parse({
        code: "PROVIDER_TRANSIENT",
        message: safeText,
        retryable: true,
      }).message,
    ).toBe(safeText);
    expect(pipelineEventSchema.parse(progressEvent(safeText))).toEqual(
      progressEvent(safeText),
    );
    expect(traceEventSchema.parse(traceEvent({}, safeText)).name).toBe(safeText);
  });

  it.each([
    "Authorization: Bearer credential-value",
    "Authorization: Basic dXNlcjpwYXNz",
    "https://storage.invalid/file?X-Amz-Signature=signed-value&part=1",
  ])("rejects unsafe persisted event text: %j", (unsafeText) => {
    expect(() =>
      onePixErrorRecordSchema.parse({
        code: "PROVIDER_TRANSIENT",
        message: unsafeText,
        retryable: true,
      }),
    ).toThrow();
    expect(() => pipelineEventSchema.parse(progressEvent(unsafeText))).toThrow();
    expect(() => traceEventSchema.parse(traceEvent({}, unsafeText))).toThrow();

    for (const event of [progressEvent(unsafeText), failedEvent(unsafeText)]) {
      expect(() => taskEventPayloadSchema.parse(taskEventPayload(event))).toThrow();
      expect(() => taskEventRecordSchema.parse(taskEventRecord(event))).toThrow();
    }

    const trace = traceEvent({}, unsafeText);
    expect(() => taskEventPayloadSchema.parse(taskEventPayload(trace, "trace"))).toThrow();
    expect(() => taskEventRecordSchema.parse(taskEventRecord(trace, "trace"))).toThrow();
  });

  it("keeps task-event persistence fields at the journal boundary", () => {
    const payload = {
      event: completedEvent({ value: 1 }),
      kind: "pipeline",
    };

    expect(taskEventPayloadSchema.parse(payload)).toEqual(payload);
    for (const persistenceField of ["journal_sequence", "schema_version", "task_id"]) {
      expect(() =>
        taskEventPayloadSchema.parse({
          ...payload,
          [persistenceField]: persistenceField === "task_id" ? "task_fixture" : 1,
        }),
      ).toThrow();
    }

    const record = {
      ...payload,
      journal_sequence: 0,
      schema_version: 1,
      task_id: "task_fixture",
    };
    expect(taskEventRecordSchema.parse(record)).toEqual(record);
    for (const requiredField of ["journal_sequence", "schema_version", "task_id"]) {
      const incomplete: Record<string, unknown> = { ...record };
      delete incomplete[requiredField];
      expect(() => taskEventRecordSchema.parse(incomplete)).toThrow();
    }
  });

  it("parses the frozen legacy storyboard fixture canonically", async () => {
    const fixture = JSON.parse(
      await readFile(
        new URL(
          "../../../tests/fixtures/compatibility/history/v1/storyboard.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as unknown;
    const storyboard = storyboardSchema.parse(fixture);

    expect(storyboard.config).toEqual({
      api_video_params: null,
      frame_template: "1080x1920/image_default.html",
      max_image_prompt_words: 60,
      max_narration_words: 20,
      media_height: 1920,
      media_width: 1080,
      media_workflow: "selfhost/image_flux.json",
      min_image_prompt_words: 30,
      min_narration_words: 5,
      n_storyboard: 2,
      ref_audio: null,
      task_id: "20250102_030405_abcd",
      template_params: null,
      tts_inference_mode: "local",
      tts_speed: null,
      tts_workflow: null,
      video_fps: 30,
      voice_id: null,
    });
    expect(storyboard.config).not.toHaveProperty("image_width");
    expect(storyboard.config).not.toHaveProperty("image_height");
    expect(storyboard.config).not.toHaveProperty("image_workflow");
    expect(storyboard.frames[0]).toMatchObject({ image_prompt: null, video_path: null });
    expect(storyboard.frames[1]).toMatchObject({
      composed_image_path: null,
      image_path: null,
    });
    expect(storyboard.content_metadata).toMatchObject({ cover_url: null, subtitle: null });
  });

  it("round-trips the frozen legacy metadata fixture exactly", async () => {
    const fixture = JSON.parse(
      await readFile(
        new URL(
          "../../../tests/fixtures/compatibility/history/v1/metadata.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as unknown;

    expect(taskMetadataSchema.parse(fixture)).toEqual(fixture);
  });

  it("accepts legacy local and versioned offset datetimes while rejecting invalid dates", () => {
    expect(isoDateTimeSchema.parse("2025-01-02T03:04:05")).toBe(
      "2025-01-02T03:04:05",
    );
    expect(isoDateTimeSchema.parse("2026-07-13T12:00:00.000Z")).toBe(
      "2026-07-13T12:00:00.000Z",
    );
    expect(() => isoDateTimeSchema.parse("2025-02-31T03:04:05")).toThrow();
  });

  it("stores only sanitized, typed errors", () => {
    expect(
      onePixErrorRecordSchema.parse({
        code: "PROVIDER_TRANSIENT",
        message: "Provider unavailable",
        retryable: true,
      }),
    ).toEqual({
      code: "PROVIDER_TRANSIENT",
      message: "Provider unavailable",
      retryable: true,
    });
    expect(() =>
      onePixErrorRecordSchema.parse({
        code: "PROVIDER_TRANSIENT",
        message: "Provider unavailable",
        raw_response: { api_key: "secret" },
        retryable: true,
      }),
    ).toThrow();
  });
});
