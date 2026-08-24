import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextGenerationRequest,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  listTokenPlanModelBindings,
  listTokenPlanReviewedModelDescriptors,
  ProviderConcurrencyRegistry,
  TOKEN_PLAN_ORIGIN,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpTransport,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";

const SNAPSHOT_ID = `provider_snapshot_${"8".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j80000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j80000000000000000000000" as const;
const fixture = JSON.parse(await readFile(
  new URL("./fixtures/token-plan-text.json", import.meta.url),
  "utf8",
)) as { readonly reasoning: unknown; readonly standard: unknown };

class Clock implements ProviderSemaphoreClock {
  now(): number {
    return 1_000;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }

  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class Http {
  readonly requests: ProviderHttpRequestInput[] = [];

  constructor(readonly responseBody: unknown, readonly status = 200) {}

  async request(
    input: ProviderHttpRequestInput,
    _signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    return {
      body: new TextEncoder().encode(JSON.stringify(this.responseBody)),
      headers: this.status === 429 ? { "retry-after": "1" } : {},
      status: this.status,
    };
  }
}

class SequencedHttp {
  readonly requests: ProviderHttpRequestInput[] = [];
  #index = 0;

  constructor(readonly responses: readonly unknown[]) {}

  async request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const response = this.responses[this.#index++];
    if (response === undefined) throw new Error("Unexpected catalog request");
    return {
      body: new TextEncoder().encode(JSON.stringify(response)),
      headers: {},
      status: 200,
    };
  }
}

const baseProfile = createProfileFromTemplate({
  alias: "My Token Plan",
  profile_id: PROFILE_ID,
  template_id: "aliyun-token-plan-personal",
});
const PROFILE = safeProviderProfileV4Schema.parse({
  ...baseProfile,
  credential_ref: CREDENTIAL_REF,
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
});
const MODEL = PROFILE.models.find(({ model_id }) => model_id === "qwen3.8-max")!;
const REQUEST: TextGenerationRequest = {
  correlation_id: "correlation_01j80000000000000000000000",
  max_output_tokens: 128,
  prompt: "Confirm the provider is ready.",
  response_format: "text",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: PROFILE.provider_id,
  },
  task_id: "task_01j80000000000000000000000",
  temperature: 0.2,
};

const UNUSED_VISION = {
  http: {
    async request(): Promise<ProviderHttpResponse> {
      throw new Error("Vision transport is outside this Text test");
    },
  } satisfies ProviderMediaHttpTransport,
  resources: {
    async resolve() {
      throw new Error("Vision resources are outside this Text test");
    },
  } satisfies DirectMediaResourceResolver,
};

function adapterFor(body: unknown, status = 200) {
  const clock = new Clock();
  const http = new Http(body, status);
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
    vision: UNUSED_VISION,
  });
  const createText = registration.createText;
  if (createText === undefined) throw new TypeError("Missing Token Plan Text adapter");
  const adapter = createText(MODEL, {
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
  });
  return { adapter, http, registration };
}

function registrationForCatalogHttp(http: SequencedHttp) {
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  return createTokenPlanRegistration({
    clock,
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile: PROFILE,
    snapshot_id: SNAPSHOT_ID,
    vision: UNUSED_VISION,
  });
}

function catalogProbe(registration: ReturnType<typeof registrationForCatalogHttp>) {
  if (registration.connection.mode !== "remote-safe") throw new TypeError();
  return registration.connection.probe(new AbortController().signal);
}

function catalogPage(
  pageNo: number,
  pageSize: number,
  total: number,
  modelIds: readonly string[],
) {
  return {
    output: {
      models: modelIds.map((modelId) => ({
        capabilities: ["TG"],
        features: [],
        inference_metadata: {
          request_modality: ["Text"],
          response_modality: ["Text"],
        },
        model: modelId,
      })),
      page_no: pageNo,
      page_size: pageSize,
      total,
    },
    success: true,
  };
}

describe("Token Plan Text adapter", () => {
  it("tests the credential with the authenticated model catalog instead of generation", async () => {
    const { http, registration } = adapterFor({
      code: null,
      message: null,
      output: {
        models: [{
          capabilities: ["TG"],
          features: ["structured-outputs"],
          inference_metadata: {
            request_modality: ["Text"],
            response_modality: ["Text"],
          },
          model: "future-text-model",
        }],
        page_no: 1,
        page_size: 100,
        total: 1,
      },
      request_id: "request-safe",
      success: true,
    });
    if (registration.connection.mode !== "remote-safe") throw new TypeError();

    await expect(registration.connection.probe(new AbortController().signal))
      .resolves.toBeUndefined();

    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      headers: { accept: "application/json" },
      method: "GET",
      operation: "read",
      origin: TOKEN_PLAN_ORIGIN,
      path: "/api/v1/models",
      query: { page_no: "1", page_size: "100" },
    });
    expect(http.requests[0]).not.toHaveProperty("body");
  });

  it("paginates using the provider-returned page size without truncating models", async () => {
    const http = new SequencedHttp([
      catalogPage(1, 1, 2, ["catalog-alpha"]),
      catalogPage(2, 1, 2, ["catalog-beta"]),
    ]);
    const registration = registrationForCatalogHttp(http);

    await expect(catalogProbe(registration)).resolves.toBeUndefined();

    expect(http.requests.map((request) =>
      "query" in request ? request.query?.page_no : undefined
    )).toEqual(["1", "2"]);
  });

  it("rejects overlapping catalog pages instead of persisting a partial list", async () => {
    const http = new SequencedHttp([
      catalogPage(1, 1, 2, ["catalog-alpha"]),
      catalogPage(2, 1, 2, ["catalog-alpha"]),
    ]);
    const registration = registrationForCatalogHttp(http);

    await expect(catalogProbe(registration))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
    expect(http.requests).toHaveLength(2);
  });

  it.each([
    [
      "changed total",
      [catalogPage(1, 1, 2, ["catalog-alpha"]), catalogPage(2, 1, 3, ["catalog-beta"])],
    ],
    [
      "premature empty page",
      [catalogPage(1, 1, 2, [])],
    ],
  ])("rejects %s catalog pagination", async (_label, pages) => {
    const http = new SequencedHttp(pages);
    const registration = registrationForCatalogHttp(http);

    await expect(catalogProbe(registration))
      .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
  });

  it("registers all eight Text models without construction-time I/O", () => {
    const { http, registration } = adapterFor(fixture.standard);

    expect(registration.models
      .filter(({ capabilities }) => capabilities.includes("text"))
      .map(({ model_id }) => model_id))
      .toEqual(listTokenPlanModelBindings()
        .filter(({ capabilities }) => capabilities.includes("text"))
        .map(({ model_id }) => model_id));
    expect(registration.descriptor).toMatchObject({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      capabilities: [
        "text",
        "vision",
        "image",
        "video",
        "speech",
        "transcription",
        "realtime-speech",
      ],
      provider_id: "aliyun-token-plan",
      transport_kinds: ["https"],
    });
    expect(http.requests).toHaveLength(0);
  });

  it("maps the fixed Chat Completions request and Bearer credential lease", async () => {
    const { adapter, http } = adapterFor(fixture.standard);

    await expect(adapter.generate(REQUEST, new AbortController().signal))
      .resolves.toEqual({
        adapter: { id: "aliyun-token-plan", version: "1.0.0" },
        diagnostics: [],
        response: "Token Plan ready.",
        response_format: "text",
        usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
      });

    expect(http.requests[0]).toMatchObject({
      credential: {
        credential_ref: CREDENTIAL_REF,
        placements: [{ kind: "bearer" }],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: PROFILE_ID,
          provider_id: "aliyun-token-plan",
        },
      },
      headers: { accept: "application/json", "content-type": "application/json" },
      method: "POST",
      operation: "non-idempotent-submit",
      redirectPolicy: "reject",
    });
    expect(http.requests[0] !== undefined && "target" in http.requests[0]
      ? http.requests[0].target.href
      : undefined).toBe(
      `${TOKEN_PLAN_ORIGIN}/compatible-mode/v1/chat/completions`,
    );
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body))).toEqual({
      max_completion_tokens: 128,
      messages: [{ content: REQUEST.prompt, role: "user" }],
      model: "qwen3.8-max",
      n: 1,
      stream: false,
      temperature: 0.2,
    });
  });

  it("accepts the documented reasoning response without exposing reasoning text", async () => {
    const deepSeek = PROFILE.models.find(
      ({ model_id }) => model_id === "deepseek-v4-pro-0813",
    )!;
    const clock = new Clock();
    const http = new Http(fixture.reasoning);
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createTokenPlanRegistration({
      clock,
      concurrency,
      http: http as unknown as ProviderHttpTransport,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
      vision: UNUSED_VISION,
    });
    const adapter = registration.createText!(deepSeek, {
      concurrency,
      http: http as unknown as ProviderHttpTransport,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    });

    const result = await adapter.generate({
      ...REQUEST,
      selection: { ...REQUEST.selection, model_id: deepSeek.model_id },
    }, new AbortController().signal);

    expect(result).toMatchObject({
      response: "9.9 is greater.",
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    expect(JSON.stringify(result)).not.toContain("Compare the tenths");
  });

  it("maps JSON-object responses through the strict JSON result contract", async () => {
    const response = structuredClone(fixture.standard) as Record<string, any>;
    response.choices[0].message.content = '{"ready":true}';
    const { adapter } = adapterFor(response);

    await expect(adapter.generate(
      { ...REQUEST, response_format: "json" },
      new AbortController().signal,
    )).resolves.toMatchObject({ response: { ready: true }, response_format: "json" });
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i safely", async (status, code, retryable) => {
    const { adapter } = adapterFor({ authorization: "Bearer hidden" }, status);
    const error = await adapter.generate(REQUEST, new AbortController().signal).then(
      () => undefined,
      (value: unknown) => value,
    );

    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(error).toMatchObject({ failure: { code, retryable } });
    expect(JSON.stringify(error)).not.toContain("Bearer hidden");
  });

  it("rejects a forged endpoint before credential acquisition", () => {
    const clock = new Clock();
    const http = new Http(fixture.standard);
    const concurrency = new ProviderConcurrencyRegistry(clock);

    expect(() => createTokenPlanRegistration({
      clock,
      concurrency,
      http,
      profile: {
        ...PROFILE,
        endpoint: { ...PROFILE.endpoint, origin: "https://example.invalid" },
      } as unknown as SafeProviderProfileV4,
      snapshot_id: SNAPSHOT_ID,
      vision: UNUSED_VISION,
    })).toThrowError(new TypeError("Token Plan registration is invalid"));
    expect(http.requests).toHaveLength(0);
  });

  it("rejects duplicate-key and oversized provider JSON", async () => {
    const clock = new Clock();
    const responses = [
      new TextEncoder().encode('{"choices":[],"choices":[]}'),
      new Uint8Array(1024 * 1024 + 1),
    ];
    for (const body of responses) {
      const http = {
        async request(): Promise<ProviderHttpResponse> {
          return { body, headers: {}, status: 200 };
        },
      };
      const concurrency = new ProviderConcurrencyRegistry(clock);
      const registration = createTokenPlanRegistration({
        clock,
        concurrency,
        http: http as unknown as ProviderHttpTransport,
        profile: PROFILE,
        snapshot_id: SNAPSHOT_ID,
        vision: UNUSED_VISION,
      });
      const adapter = registration.createText!(MODEL, {
        concurrency,
        http: http as unknown as ProviderHttpTransport,
        profile: PROFILE,
        snapshot_id: SNAPSHOT_ID,
      });
      await expect(adapter.generate(REQUEST, new AbortController().signal))
        .rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
    }
  });
});
