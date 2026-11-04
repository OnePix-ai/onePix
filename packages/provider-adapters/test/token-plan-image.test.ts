import { createHash } from "node:crypto";
import * as adapters from "../src/index.js";
import { canonicalProviderJson } from "../src/core/canonical-json.js";
import { describe, expect, it, vi } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
  DashScopeImageAdapter,
  directMediaMaterializedResultSchema,
  ProviderConcurrencyRegistry,
  tokenPlanImageParameterValidator,
  type DirectMediaMaterializationRequest,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindingStore,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import type {
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";
import { createProviderMediaHttpBoundary } from
  "../src/node/utility-media-http-boundary.js";

const ADAPTER = { id: "aliyun-token-plan", version: "1.0.0" } as const;
const PROFILE_ID = "provider_profile_01ji0000000000000000000000" as const;
const TASK_ID = "task_01ji0000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01ji0000000000000000000000" as const;
const VERSION = "2026-08-23";
const materializationRequests: DirectMediaMaterializationRequest[] = [];

class Clock implements ProviderSemaphoreClock {
  now(): number { return 0; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class Http implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly #qwen: boolean;

  constructor(qwen: boolean) {
    this.#qwen = qwen;
  }

  async request(input: ProviderMediaHttpRequest): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    return {
      body: new TextEncoder().encode(JSON.stringify(this.#qwen ? {
        output: {
          choices: [{
            finish_reason: "stop",
            message: {
              content: [{
                image: "http://result-tokenplan.oss-cn-beijing.aliyuncs.com/image.png",
                type: "image",
              }],
              role: "assistant",
            },
          }],
        },
        request_id: "request-token-plan-qwen-image",
        usage: {
          input_image_count: 0,
          input_image_type: "qima_input_1k",
          output_height: 1024,
          output_image_count: 1,
          output_image_type: "qima_output_1k",
          output_width: 1024,
        },
      } : {
        output: {
          choices: [{
            finish_reason: "stop",
            message: {
              content: [{
                image: "https://result-tokenplan.oss-cn-beijing.aliyuncs.com/image.png",
                type: "image",
              }],
              role: "assistant",
            },
          }],
          finished: true,
        },
        request_id: "request-token-plan-image",
        usage: {
          image_count: 1,
          input_tokens: 8,
          output_tokens: 2,
          size: "1024*1024",
          total_tokens: 10,
        },
      })),
      headers: {},
      status: 200,
    };
  }
}

function model(modelId: "qwen-image-3.0-pro" | "wan2.7-image"): ModelDescriptor {
  const parameters = tokenPlanImageParameterValidator(modelId);
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: ["text", "image"],
    model_id: modelId,
    output_modalities: ["image"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "aliyun-token-plan",
    verified: true,
    version: VERSION,
  };
}

function profile(selected: ModelDescriptor): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "Token Plan",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "Alibaba Cloud Model Studio Token Plan Personal",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      proxy: null,
    },
    limits: {
      concurrency: 2,
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      max_attempts: 2,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 10,
      total_timeout_ms: 1_000,
    },
    models: [selected],
    profile_id: PROFILE_ID,
    provider_id: "aliyun-token-plan",
    result_origins: [
      "https://result-tokenplan.oss-cn-beijing.aliyuncs.com",
    ],
    template_id: "aliyun-token-plan-personal",
    template_version: 1,
  };
}

function snapshot(selected: SafeProviderProfileV4): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    agent_defaults: {},
    defaults: {},
    profiles: [selected],
    revision: 1,
    schema_version: 6,
  });
}

const boundary = createProviderMediaHttpBoundary();
const resources: DirectMediaResourceResolver = {
  async resolve({ resource, task_id }) {
    if (resource.task_id !== task_id) throw new Error("wrong owner");
    const bytes = new TextEncoder().encode("reference");
    return {
      content_type: "image/png",
      filename: "reference.png",
      grant: boundary.grantIssuer.issue({
        byte_length: bytes.byteLength,
        content_type: "image/png",
        filename: "reference.png",
        kind: "image",
        async *open() { yield bytes; },
      }),
      size: bytes.byteLength,
    };
  },
};
const materializer: DirectMediaResultMaterializer = {
  async materialize(input: DirectMediaMaterializationRequest) {
    materializationRequests.push(input);
    return directMediaMaterializedResultSchema.parse({
      artifact: {
        digest: "d".repeat(64),
        id: "art_01ji0000000000000000000000",
        kind: "image",
        schema_version: 1,
        task_id: input.task_id,
      },
      height: 1024,
      kind: "image",
      mime_type: "image/png",
      task_id: input.task_id,
      width: 1024,
    });
  },
};
const store = {
  async bind() { throw new Error("sync only"); },
  async complete() { throw new Error("sync only"); },
  async require() { throw new Error("sync only"); },
  async transition() { throw new Error("sync only"); },
} satisfies DirectMediaTaskBindingStore;

function adapterFor(selectedModel: ModelDescriptor) {
  const selectedProfile = profile(selectedModel);
  const clock = new Clock();
  const parameters = tokenPlanImageParameterValidator(selectedModel.model_id);
  const qwen = selectedModel.model_id === "qwen-image-3.0-pro";
  const http = new Http(qwen);
  const binding = createDirectMediaModelBinding({
    model: selectedModel,
    parameters,
    profile_id: PROFILE_ID,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: "token-plan-image",
      output_policy: "dashscope-managed",
      protocol: qwen
        ? "token-plan-qwen-image-sync"
        : "token-plan-wan-image-sync",
      provider_id: "aliyun-token-plan",
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
    }),
  });
  return {
    adapter: new DashScopeImageAdapter(
      selectedProfile,
      selectedModel,
      binding,
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        control: http,
        materializer,
        media: http,
        observe_failure: vi.fn(),
        poll_interval_ms: 15_000,
        resources,
        sleeper: { async sleep() {} },
        snapshot: snapshot(selectedProfile),
        store,
      },
    ),
    http,
  };
}

describe("Token Plan Image adapter", () => {
  it("sends qwen-image to the fixed synchronous Token Plan authority", async () => {
    const selected = model("qwen-image-3.0-pro");
    const { adapter, http } = adapterFor(selected);
    const request = imageGenerationRequestSchema.parse({
      correlation_id: "correlation_01ji0000000000000000000000",
      height: 1024,
      inputs: [],
      parameters: {},
      prompt: "A paper-cut mountain.",
      selection: {
        model_id: selected.model_id,
        profile_id: PROFILE_ID,
        provider_id: selected.provider_id,
      },
      task_id: TASK_ID,
      width: 1024,
    });

    await expect(adapter.generate(request, new AbortController().signal))
      .resolves.toMatchObject({ task_id: TASK_ID, width: 1024 });
    expect(materializationRequests.at(-1)?.source).toEqual({
      kind: "url",
      url: "https://result-tokenplan.oss-cn-beijing.aliyuncs.com/image.png",
    });
    expect(http.requests[0]).toMatchObject({
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      redirectPolicy: "reject",
    });
    expect(http.requests[0]?.json).toEqual({
      input: {
        messages: [{ content: [{ text: "A paper-cut mountain." }], role: "user" }],
      },
      model: "qwen-image-3.0-pro",
      parameters: {
        n: 1,
        prompt_extend: true,
        size: "1024*1024",
        watermark: false,
      },
    });
  });

  it("resolves a task-owned reference before wan image editing", async () => {
    const selected = model("wan2.7-image");
    const { adapter, http } = adapterFor(selected);
    await adapter.generate(imageGenerationRequestSchema.parse({
      correlation_id: "correlation_01ji0000000000000000000000",
      height: 1024,
      inputs: [{
        kind: "reference_image",
        resource: {
          digest: "a".repeat(64),
          id: "res_01ji0000000000000000000000",
          schema_version: 1,
          task_id: TASK_ID,
        },
      }],
      parameters: {},
      prompt: "Edit the lighting.",
      selection: {
        model_id: selected.model_id,
        profile_id: PROFILE_ID,
        provider_id: selected.provider_id,
      },
      task_id: TASK_ID,
      width: 1024,
    }), new AbortController().signal);

    expect(JSON.stringify(http.requests[0]?.json)).toContain(
      "data:image/png;base64,cmVmZXJlbmNl",
    );
    expect(JSON.stringify(http.requests[0]?.json)).not.toContain("res_01ji");
  });
});

describe("local image request refusals", () => {
  function readProof(error: unknown, request: unknown): unknown {
    const read = Reflect.get(adapters, "readDashScopeImageLocalRejection");
    expect(read).toBeTypeOf("function");
    return read(error, request);
  }

  function requestFor(selected: ModelDescriptor) {
    return imageGenerationRequestSchema.parse({
      task_id: TASK_ID,
      correlation_id: "correlation_01ji0000000000000000000000",
      selection: { profile_id: PROFILE_ID, provider_id: selected.provider_id, model_id: selected.model_id },
      width: 1024, height: 1024, parameters: {}, inputs: [], prompt: "x".repeat(5001),
    });
  }

  it("authenticates a retained request rejected by the adapter before transport", async () => {
    const selected = model("wan2.7-image");
    const { adapter, http } = adapterFor(selected);
    const request = requestFor(selected);
    const error = await adapter.generate(request, new AbortController().signal).catch((reason: unknown) => reason);
    expect(http.requests).toHaveLength(0);
    expect(error).toBeInstanceOf(ProviderOperationError);
    if (!(error instanceof ProviderOperationError)) throw Error("Expected the original provider error");
    expect(readProof(error, structuredClone(request))).toEqual({
      schema_version: 1, kind: "dashscope-image-local-rejection",
      request_digest: createHash("sha256").update(canonicalProviderJson(request)).digest("hex"),
      task_id: request.task_id, profile_id: PROFILE_ID, provider_id: selected.provider_id,
      model_id: selected.model_id, correlation_id: request.correlation_id, adapter: ADAPTER,
      code: "CONFIG_INVALID", phase: "configure", retryable: false,
    });
    expect(readProof(new ProviderOperationError(error.failure), request)).toBeUndefined();
    for (const changed of [
      { ...request, prompt: request.prompt + "x" },
      { ...request, task_id: "task_" + "a".repeat(26) },
      { ...request, correlation_id: "correlation_" + "b".repeat(26) },
      { ...request, selection: { ...request.selection, profile_id: "provider_profile_" + "c".repeat(26) } },
      { ...request, selection: { ...request.selection, model_id: "qwen-image-3.0-pro" } },
    ]) expect(readProof(error, changed)).toBeUndefined();
    Object.assign(error, { failure: { ...error.failure, phase: "submit" } });
    expect(readProof(error, request)).toBeUndefined();
  });

  it("does not turn a transport error with the same public code and phase into a local refusal", async () => {
    const selected = model("wan2.7-image");
    const { adapter, http } = adapterFor(selected);
    const request = { ...requestFor(selected), prompt: "A valid image request." };
    const failure = new ProviderOperationError({
      adapter: ADAPTER, provider_id: selected.provider_id, model_id: selected.model_id,
      correlation_id: request.correlation_id, code: "CONFIG_INVALID", phase: "configure",
      retryable: false, detail: "Image operation failed",
    });
    const transport = vi.spyOn(http, "request").mockRejectedValueOnce(failure);
    const error = await adapter.generate(request, new AbortController().signal).catch((reason: unknown) => reason);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(readProof(error, request)).toBeUndefined();
  });

  it("does not certify request-parameter errors before exact request validation", async () => {
    const selected = model("wan2.7-image");
    const { adapter, http } = adapterFor(selected);
    const request = { ...requestFor(selected), prompt: "A valid image request.", parameters: { unknown: true } };
    const error = await adapter.generate(request, new AbortController().signal).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(readProof(error, request)).toBeUndefined();
    expect(http.requests).toHaveLength(0);
  });
});
