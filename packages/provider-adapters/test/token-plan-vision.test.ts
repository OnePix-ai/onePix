import { describe, expect, it } from "vitest";
import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";

import {
  safeProviderProfileV4Schema,
  visionAnalysisRequestSchema,
  type ProviderSnapshotId,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  listTokenPlanReviewedModelDescriptors,
  ProviderConcurrencyRegistry,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";
import { createProviderMediaHttpBoundary } from
  "../src/node/utility-media-http-boundary.js";

const SNAPSHOT_ID = `provider_snapshot_${"9".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j90000000000000000000000" as const;
const TASK_ID = "task_01j90000000000000000000000" as const;
const created = createProfileFromTemplate({
  alias: "Vision Token Plan",
  profile_id: PROFILE_ID,
  template_id: "aliyun-token-plan-personal",
});
const PROFILE = withJsonObjectEvidence(safeProviderProfileV4Schema.parse({
  ...created,
  credential_ref: "credential_01j90000000000000000000000",
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
}));
const MODEL = PROFILE.models.find(({ model_id }) => model_id === "qwen3.8-max")!;

class Clock implements ProviderSemaphoreClock {
  now(): number { return 0; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class ControlHttp {
  async request(
    _input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    throw new Error("Text transport must not be used for Vision");
  }
}

class MediaHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  error?: unknown;
  response: ProviderHttpResponse = jsonResponse(200, {
    choices: [{
      finish_reason: "stop",
      index: 0,
      logprobs: null,
      message: { content: "A blue square.", role: "assistant" },
    }],
    created: 1,
    id: "chatcmpl-token-plan-vision",
    model: MODEL.model_id,
    object: "chat.completion",
    system_fingerprint: null,
    usage: { completion_tokens: 4, prompt_tokens: 6, total_tokens: 10 },
  });

  async request(
    input: ProviderMediaHttpRequest,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    if (this.error !== undefined) throw this.error;
    return this.response;
  }
}

const boundary = createProviderMediaHttpBoundary();
const resources: DirectMediaResourceResolver = {
  async resolve({ expected_kind, resource, task_id }) {
    if (resource.task_id !== task_id) throw new Error("Wrong task owner");
    const bytes = new TextEncoder().encode(
      expected_kind === "image" ? "blue-square" : "short-video",
    );
    const contentType = expected_kind === "image" ? "image/png" : "video/mp4";
    const filename = `${resource.id}.${expected_kind === "image" ? "png" : "mp4"}`;
    return {
      content_type: contentType,
      filename,
      grant: boundary.grantIssuer.issue({
        byte_length: bytes.byteLength,
        content_type: contentType,
        filename,
        kind: expected_kind,
        async *open() { yield bytes; },
      }),
      size: bytes.byteLength,
    };
  },
};

function adapterFor(options: {
  readonly media?: MediaHttp;
  readonly resources?: DirectMediaResourceResolver;
} = {}) {
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const control = new ControlHttp();
  const media = options.media ?? new MediaHttp();
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: control,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
    vision: { http: media, resources: options.resources ?? resources },
  });
  const adapter = registration.createVision!(MODEL, {
    concurrency,
    http: control as never,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
  });
  return { adapter, media };
}

function visionRequest(overrides: Record<string, unknown> = {}) {
  return visionAnalysisRequestSchema.parse({
    correlation_id: "correlation_01j90000000000000000000000",
    inputs: [
      {
        kind: "image",
        resource: {
          digest: "a".repeat(64),
          id: "res_01j90000000000000000000000",
          schema_version: 1,
          task_id: TASK_ID,
        },
      },
      {
        kind: "video",
        resource: {
          digest: "b".repeat(64),
          id: "res_01j90000000000000000000001",
          schema_version: 1,
          task_id: TASK_ID,
        },
      },
    ],
    max_output_tokens: 128,
    prompt: "Describe the scene.",
    response_format: "text",
    selection: {
      model_id: MODEL.model_id,
      profile_id: PROFILE.profile_id,
      provider_id: PROFILE.provider_id,
    },
    task_id: TASK_ID,
    temperature: 0.2,
    ...overrides,
  });
}

function jsonResponse(status: number, value: unknown): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(value)),
    headers: {},
    status,
  };
}

describe("Token Plan Vision adapter", () => {
  it.each([
    '```json\n{"scene":"blue"}\n```',
    '\uFEFF```json\n{"scene":"blue"}\n```',
    '\uFEFF{"scene":"blue"}',
  ])("decodes completed assistant JSON presentation %j", async (content) => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content, role: "assistant" } }],
    });
    await expect(adapter.analyze(visionRequest({ response_format: "json" }), new AbortController().signal))
      .resolves.toMatchObject({ response: { scene: "blue" }, response_format: "json" });
  });

  it.each([
    ["prose", 'Here is JSON:\n```json\n{"scene":"blue"}\n```'],
    ["multiple fences", '```json\n{}\n```\n```json\n{}\n```'],
    ["incomplete fence", '```json\n{"scene":"blue"}'],
    ["duplicate keys", '```json\n{"scene":"blue","scene":"red"}\n```'],
    ["nested prototype key", '```json\n{"scene":[{"prototype":{}}]}\n```'],
  ])("rejects %s in assistant JSON content", async (_name, content) => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content, role: "assistant" } }],
    });
    await expect(adapter.analyze(visionRequest({ response_format: "json" }), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", retryable: false } });
  });

  it.each([
    ["length", {}],
    ["content_filter", {}],
    ["stop", { refusal: "Cannot comply" }],
    ["stop", { tool_calls: [{ id: "call", type: "function", function: { name: "run", arguments: "{}" } }] }],
    ["stop", { audio: { data: "unsupported" } }],
  ])("rejects hostile termination %s before accepting fenced JSON", async (finish_reason, extra) => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(200, {
      choices: [{ finish_reason, index: 0, message: { ...extra, content: '```json\n{"scene":"blue"}\n```', role: "assistant" } }],
    });
    await expect(adapter.analyze(visionRequest({ response_format: "json" }), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", retryable: false } });
  });

  it("preserves fenced content in text mode", async () => {
    const { adapter, media } = adapterFor();
    const content = '\uFEFF```json\n{"scene":"blue"}\n```';
    media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content, role: "assistant" } }],
    });
    await expect(adapter.analyze(visionRequest(), new AbortController().signal))
      .resolves.toMatchObject({ response: content, response_format: "text" });
  });

  it("maps task-owned image and video resources to exact OpenAI content items", async () => {
    const { adapter, media } = adapterFor();
    const request = visionRequest();

    await expect(adapter.analyze(request, new AbortController().signal))
      .resolves.toMatchObject({ response: "A blue square." });
    expect(media.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      path: "/compatible-mode/v1/chat/completions",
      redirectPolicy: "reject",
    });
    expect(media.requests[0]?.json).toEqual({
      max_completion_tokens: 128,
      messages: [{
        content: [
          { text: "Describe the scene.", type: "text" },
          {
            image_url: { url: `data:image/png;base64,${Buffer.from("blue-square").toString("base64")}` },
            type: "image_url",
          },
          {
            type: "video_url",
            video_url: { url: `data:video/mp4;base64,${Buffer.from("short-video").toString("base64")}` },
          },
        ],
        role: "user",
      }],
      model: "qwen3.8-max",
      n: 1,
      stream: false,
      temperature: 0.2,
    });
  });

  it("does not expose Vision on a Text-only Token Plan model", () => {
    const clock = new Clock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const control = new ControlHttp();
    const registration = createTokenPlanRegistration({
      clock,
      concurrency,
      http: control,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
      vision: { http: new MediaHttp(), resources },
    });
    const textOnly = PROFILE.models.find(({ model_id }) => model_id === "glm-5.2")!;

    expect(() => registration.createVision!(textOnly, {
      concurrency,
      http: control as never,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("Token Plan registration is invalid"));
  });

  it.each([
    [400, "UPSTREAM_REJECTED", false],
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %s to %s without retaining its response", async (status, code, retryable) => {
    const { adapter, media } = adapterFor();
    media.response = jsonResponse(status, { private: "provider detail" });

    await expect(adapter.analyze(visionRequest(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: { code, detail: "Provider operation failed", retryable },
      });
  });

  it("maps malformed output, resource failure, transport failure, and cancellation", async () => {
    const malformed = adapterFor();
    malformed.media.response = jsonResponse(200, { choices: [] });
    await expect(malformed.adapter.analyze(
      visionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode" } });

    const resourceFailure = adapterFor({
      resources: {
        async resolve() { throw new Error("private resource path"); },
      },
    });
    await expect(resourceFailure.adapter.analyze(
      visionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID", phase: "configure" } });

    const transportFailure = adapterFor();
    transportFailure.media.error = new Error("private provider endpoint");
    await expect(transportFailure.adapter.analyze(
      visionRequest(),
      new AbortController().signal,
    )).rejects.toMatchObject({ failure: { code: "UPSTREAM_UNAVAILABLE", phase: "connect" } });

    const cancelled = adapterFor();
    const controller = new AbortController();
    controller.abort();
    await expect(cancelled.adapter.analyze(visionRequest(), controller.signal))
      .rejects.toMatchObject({ failure: { code: "CANCELLED", phase: "cancel" } });
  });
});
