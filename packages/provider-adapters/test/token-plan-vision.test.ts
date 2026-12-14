import { TemporaryVideoUploadError } from "../src/direct-media/temporary-video-upload-error.js";
import { describe, expect, it, vi } from "vitest";
import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";

import {
  MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES,
  safeProviderProfileV4Schema,
  TextGenerationImagesUnavailableError,
  visionAnalysisRequestSchema,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  listTokenPlanReviewedModelDescriptors,
  modelCapabilityFingerprint,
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
import { parseTokenPlanOpenAiModelCatalog } from "../src/token-plan/index.js";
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
const UNPROBED_PROFILE = safeProviderProfileV4Schema.parse({
  ...created,
  credential_ref: "credential_01j90000000000000000000000",
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
});
const PROFILE = withJsonObjectEvidence(UNPROBED_PROFILE);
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
  readonly uploadTemporaryVideo?: import("../src/direct-media/index.js").TemporaryVideoUpload;
  readonly media?: MediaHttp;
  readonly resources?: DirectMediaResourceResolver;
  readonly profile?: SafeProviderProfileV4;
  readonly modelId?: string;
} = {}) {
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const control = new ControlHttp();
  const media = options.media ?? new MediaHttp();
  const profile = options.profile ?? PROFILE;
  const model = profile.models.find(({ model_id }) => model_id === (options.modelId ?? MODEL.model_id))!;
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: control,
    profile,
    snapshot_id: SNAPSHOT_ID,
    vision: { http: media, resources: options.resources ?? resources,
      ...(options.uploadTemporaryVideo && { uploadTemporaryVideo: options.uploadTemporaryVideo }) },
  });
  const adapter = registration.createVision!(model, {
    concurrency,
    http: control as never,
    profile,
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

function chatAdapterFor(modelId: string, resolver = resources, profile: SafeProviderProfileV4 = PROFILE) {
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const request = vi.fn(async (_wire: ProviderHttpRequestInput) => jsonResponse(200, {
    id: "chatcmpl-vision", object: "chat.completion", created: 1, model: modelId,
    choices: [{ finish_reason: "stop", index: 0, message: { content: "A square.", role: "assistant" } }],
  }));
  const context = { concurrency, http: { request } as never, profile, snapshot_id: SNAPSHOT_ID };
  const registration = createTokenPlanRegistration({ ...context, clock, vision: { http: new MediaHttp(), resources: resolver } });
  const text = registration.createText!(profile.models.find(m => m.model_id === modelId)!, context);
  const { inputs, ...base } = visionRequest();
  const chat = {
    ...base, selection: { ...base.selection, model_id: modelId }, images: [inputs[0]!.resource],
    reasoning: { schema_version: 1, mode: "deep" } as const,
  };
  return { text, chat, request };
}

describe("Token Plan Vision adapter", () => {
  it.each(["manual", "probe", "catalog"] as const)("uses a JSON prompt on a %s image chat model without asserting native JSON support", async source => {
    const modelId = "fixture-vision";
    const catalog = new TextEncoder().encode(JSON.stringify({
      object: "list", data: [{ id: modelId, object: "model" }],
    }));
    const model = parseTokenPlanOpenAiModelCatalog(catalog).find(item => item.model_id === modelId)!;
    const profile = { ...UNPROBED_PROFILE, models: [model] };
    const descriptor = source === "catalog" ? model : {
      ...model, ...(source === "manual" && { vision_override: true }),
      capability_observations: [{
        schema_version: 1, feature: "vision", state: source === "manual" ? "unsupported" : "supported", source: "probe",
        reason: source === "manual" ? "unsupported-image-input" : "verified-image-input",
        execution_fingerprint: modelCapabilityFingerprint(profile, model), observed_at: "2026-10-22T00:00:00.000Z",
      }] as const,
    };
    const supported = { ...profile, models: [descriptor] };
    const { adapter, media } = adapterFor({ profile: supported, modelId });
    const base = visionRequest();
    media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content: '{"scene":"blue"}', role: "assistant" } }],
    });
    await expect(adapter.analyze(visionRequest({ selection: { ...base.selection, model_id: modelId },
      inputs: [base.inputs[0]], response_format: "json" }), new AbortController().signal))
      .resolves.toMatchObject({ response: { scene: "blue" } });
    expect(media.requests[0]?.json).not.toHaveProperty("response_format");
    expect(chatAdapterFor(modelId, resources, supported).text.generateWithImages).toBeTypeOf("function");
  });

  it.each([
    "qwen4-max", "qwen3.8-flash", "qwen3.6-plus", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017",
    "glm-5.4", "kimi-k2.5", "kimi-k2.6", "kimi-k2.7-code", "kimi-k3.1-pro",
  ])(
    "analyzes a local image as structured data on %s without assuming native JSON mode",
    async modelId => {
      const { adapter, media } = adapterFor({ profile: UNPROBED_PROFILE, modelId });
      media.response = jsonResponse(200, {
        choices: [{ finish_reason: "stop", index: 0, message: { content: '{"scene":"blue"}', role: "assistant" } }],
      });
      const base = visionRequest();
      const request = visionRequest({
        selection: { ...base.selection, model_id: modelId },
        inputs: [base.inputs[0]],
        response_format: "json",
      });
      await expect(adapter.analyze(request, new AbortController().signal))
        .resolves.toMatchObject({ response: { scene: "blue" }, response_format: "json" });
      expect(media.requests[0]).toMatchObject({
        path: "/compatible-mode/v1/chat/completions",
        json: { model: modelId, messages: [{ content: [
          { type: "text", text: expect.stringMatching(/json/iu) },
          { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/u) } },
        ] }] },
      });
      expect(media.requests[0]?.json).not.toHaveProperty("response_format");
      if (modelId === "qwen3.6-plus") expect(media.requests[0]?.json).toHaveProperty("enable_thinking", false);
      if (modelId.startsWith("kimi-")) expect(media.requests[0]?.json).not.toHaveProperty("temperature");
    },
  );

  it.each(["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", "glm-5.4", "kimi-k3.1-pro"])(
    "rejects mixed image and video input on %s before reading local resources",
    async modelId => {
      const resolve = vi.fn(resources.resolve);
      const { adapter, media } = adapterFor({ modelId, resources: { resolve } });
      const request = visionRequest({ selection: { ...visionRequest().selection, model_id: modelId } });
      await expect(adapter.analyze(request, new AbortController().signal))
        .rejects.toMatchObject({ failure: { code: "CAPABILITY_UNAVAILABLE", phase: "configure" } });
      expect(resolve).not.toHaveBeenCalled();
      expect(media.requests).toHaveLength(0);
    },
  );

  it.each(["qwen4-max", "deepseek-v4.1-flash", "glm-5.4", "kimi-k3.1-pro"])(
    "sends verified local images and the selected reasoning effort in %s Agent chat",
    async modelId => {
      const { text, chat, request } = chatAdapterFor(modelId);
      await expect(text.generateWithImages!(chat, new AbortController().signal)).resolves.toMatchObject({ response: "A square." });
      const wire = request.mock.calls[0]![0];
      expect(wire).toMatchObject({
        credential: { purpose: { provider_id: "aliyun-token-plan" } },
        redirectPolicy: "reject",
        target: { href: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions" },
      });
      const body = JSON.parse(new TextDecoder().decode(wire.body));
      expect(body).toMatchObject({ model: modelId, reasoning_effort: "high", max_completion_tokens: 128,
        messages: [{ content: [{ type: "text", text: chat.prompt }, { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/u) } }] }] });
      if (modelId === "kimi-k3.1-pro") expect(body).not.toHaveProperty("temperature");
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("omits the Agent image method on text-only models", () => {
    expect(chatAdapterFor("glm-5.2").text.generateWithImages).toBeUndefined();
  });

  it("rejects empty and oversized Agent image requests before reading their bytes or sending HTTP", async () => {
    const size = MAX_TEXT_GENERATION_TOTAL_IMAGE_BYTES + 1;
    const open = vi.fn(async function* () { yield new Uint8Array(1); });
    const grant = boundary.grantIssuer.issue({ kind: "image", content_type: "image/png", filename: "blue.png", byte_length: size, open });
    const { text, chat, request } = chatAdapterFor("qwen4-max", {
      resolve: async () => ({ content_type: grant.content_type, filename: grant.filename, grant, size }),
    });
    for (const images of [[], chat.images]) {
      await expect(text.generateWithImages!({ ...chat, images }, new AbortController().signal))
        .rejects.toBeInstanceOf(TextGenerationImagesUnavailableError);
    }
    expect(open).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps cancellation during local image resolution distinct from an unavailable image", async () => {
    const controller = new AbortController();
    const { text, chat, request } = chatAdapterFor("deepseek-v4.1-flash", {
      async resolve() {
        controller.abort();
        throw new Error("Aborted");
      },
    });
    await expect(text.generateWithImages!(chat, controller.signal))
      .rejects.toMatchObject({ failure: { code: "CANCELLED", phase: "cancel", provider_id: "aliyun-token-plan" } });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["unknown", "unsupported"] as const)("keeps structured vision output with %s native JSON support", async (status) => {
    const profile: SafeProviderProfileV4 = status === "unknown" ? UNPROBED_PROFILE : {
      ...PROFILE,
      models: PROFILE.models.map(model => ({
        ...model,
        capability_observations: model.capability_observations!.map(observation => ({
          ...observation,
          state: "unsupported" as const,
          reason: "unsupported-response-format" as const,
        })),
      })),
    };
    const { adapter, media } = adapterFor({ profile, modelId: "qwen3.6-flash" });
    media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content: '{"scene":"blue"}', role: "assistant" } }],
    });
    const request = visionRequest({
      response_format: "json",
      selection: { model_id: "qwen3.6-flash", profile_id: profile.profile_id, provider_id: profile.provider_id },
    });

    await expect(adapter.analyze(request, new AbortController().signal))
      .resolves.toMatchObject({ response: { scene: "blue" }, response_format: "json" });
    expect(media.requests).toHaveLength(1);
    expect(media.requests[0]?.json).not.toHaveProperty("response_format");
    expect(media.requests[0]?.json).toHaveProperty("enable_thinking", false);
    expect(media.requests[0]?.json).toMatchObject({
      messages: [{ content: [expect.objectContaining({ text: expect.stringMatching(/json/i) }), expect.anything(), expect.anything()] }],
    });
  });

  it("continues to validate model content when native JSON support is unknown", async () => {
    const { adapter, media } = adapterFor({ profile: UNPROBED_PROFILE });
    await expect(adapter.analyze(visionRequest({ response_format: "json" }), new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode", retryable: false } });
    expect(media.requests).toHaveLength(1);
    expect(media.requests[0]?.json).not.toHaveProperty("response_format");
  });

  it("honors verified native JSON on a discovered vision model with only a text declaration", async () => {
    const modelId = "fixture-vision";
    const catalog = new TextEncoder().encode(JSON.stringify({
      object: "list", data: [{ id: modelId, object: "model" }],
    }));
    const model = parseTokenPlanOpenAiModelCatalog(catalog).find(item => item.model_id === modelId)!;
    expect(model.output_modalities).toEqual(["text"]);
    const discovered = { ...UNPROBED_PROFILE, models: [model] };
    const request = visionRequest({
      response_format: "json",
      selection: { ...visionRequest().selection, model_id: model.model_id },
    });
    const candidate = adapterFor({ profile: discovered, modelId: model.model_id });
    await expect(candidate.adapter.analyze(request, new AbortController().signal))
      .rejects.toMatchObject({ failure: { code: "CAPABILITY_UNAVAILABLE" } });
    expect(candidate.media.requests).toHaveLength(0);

    const verified = adapterFor({ profile: withJsonObjectEvidence(discovered), modelId: model.model_id });
    verified.media.response = jsonResponse(200, {
      choices: [{ finish_reason: "stop", index: 0, message: { content: '{"scene":"blue"}', role: "assistant" } }],
    });
    await expect(verified.adapter.analyze(request, new AbortController().signal))
      .resolves.toMatchObject({ response: { scene: "blue" }, response_format: "json" });
    expect(verified.media.requests[0]?.json).toHaveProperty("response_format", { type: "json_object" });
    expect(verified.media.requests[0]?.json).not.toHaveProperty("enable_thinking");
  });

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
    expect(media.requests[0]?.json).toHaveProperty("response_format", { type: "json_object" });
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

  it.each(["qwen3.8-max", "qwen4-max", "qwen3.8-flash", "qwen3.6-plus"])("publishes oversized vision clips together in input order on %s", async modelId => {
    const size = 21 * 1024 * 1024;
    const grant = boundary.grantIssuer.issue({
      kind: "video", content_type: "video/mp4", filename: "clip.mp4", byte_length: size,
      async *open(): AsyncGenerator<Uint8Array> { throw new Error("Large videos must use the upload stream"); },
    });
    const urls = ["https://selected-video.beacon.host/video-1.mp4", "https://selected-video.beacon.host/video-2.mp4"];
    const request = visionRequest();
    let publishes = 0;
    const { adapter, media } = adapterFor({
      modelId,
      resources: { ...resources, resolveVideoUpload: async () => ({ content_type: grant.content_type, filename: grant.filename, grant, size }) },
      uploadTemporaryVideo: async inputs => {
        publishes++;
        expect(inputs.map(input => input.grant)).toEqual([grant, grant]);
        return urls;
      },
    });
    await adapter.analyze(visionRequest({
      selection: { ...request.selection, model_id: modelId },
      inputs: [...request.inputs, request.inputs[1]],
    }), new AbortController().signal);
    expect(publishes).toBe(1);
    expect(media.requests[0]?.json).toMatchObject({ messages: [{ content: [
      { type: "text" }, { type: "image_url" }, ...urls.map(url => ({type: "video_url", video_url: {url}})),
    ] }] });
  });

  it("reports beacon.host capacity failure before a vision request and preserves the provider identity", async () => {
    const size = 21 * 1024 * 1024;
    const grant = boundary.grantIssuer.issue({ kind:"video",content_type:"video/mp4",filename:"private.mp4",byte_length:size,
      async *open(): AsyncGenerator<Uint8Array> { throw new Error("Capacity response precedes opening the stream"); } });
    const {adapter,media} = adapterFor({
      resources:{...resources,resolveVideoUpload:async () => ({ content_type:grant.content_type, filename:grant.filename, grant, size })},
      uploadTemporaryVideo:async () => { throw new TemporaryVideoUploadError("capacity"); },
    });
    await expect(adapter.analyze(visionRequest(),new AbortController().signal)).rejects.toMatchObject({failure:{
      code:"QUOTA_EXCEEDED",phase:"connect",provider_id:"aliyun-token-plan",detail:expect.stringContaining("beacon.host"),retryable:false,
    }});
    expect(media.requests).toHaveLength(0);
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
