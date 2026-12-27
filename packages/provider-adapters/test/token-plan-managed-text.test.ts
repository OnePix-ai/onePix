import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";
import { describe, expect, it } from "vitest";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ManagedTextGenerationRequest,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  listTokenPlanReviewedModelDescriptors,
  ProviderConcurrencyRegistry,
  TOKEN_PLAN_ORIGIN,
  type DirectMediaResourceResolver,
  type ProviderSemaphoreClock,
} from "../src/index.js";
import { snapshotProviderHttpRequest } from "../src/node/http-transport.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpTransport,
  ProviderMediaHttpTransport,
} from "../src/node/index.js";

const SNAPSHOT_ID = `provider_snapshot_${"5".repeat(64)}` as ProviderSnapshotId;
const PROFILE_ID = "provider_profile_01j80000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j80000000000000000000000" as const;

class Clock implements ProviderSemaphoreClock {
  now(): number { return 1_000; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

class Http {
  readonly requests: ProviderHttpRequestInput[] = [];
  readonly responses: ProviderHttpResponse[];

  constructor(...responses: ProviderHttpResponse[]) {
    this.responses = [...responses];
  }

  async request(input: ProviderHttpRequestInput): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const response = this.responses.shift();
    if (response === undefined) throw new Error("Missing fixture response");
    return response;
  }
}

function jsonResponse(body: unknown, status = 200): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers: status === 429 ? { "retry-after": "0" } : {},
    status,
  };
}

const baseProfile = createProfileFromTemplate({
  alias: "My Token Plan",
  profile_id: PROFILE_ID,
  template_id: "aliyun-token-plan-personal",
});
const PROFILE = withJsonObjectEvidence(safeProviderProfileV4Schema.parse({
  ...baseProfile,
  credential_ref: CREDENTIAL_REF,
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
}), { schema_version: 1, protocol: "responses", response_format: "json" });
const MODEL = PROFILE.models.find(({ model_id }) => model_id === "qwen3.8-max")!;
const REQUEST: ManagedTextGenerationRequest = {
  correlation_id: `correlation_${"m".repeat(26)}`,
  managed_tool_budget: { max_calls: 2 },
  managed_tools: ["web_search"],
  max_output_tokens: 256,
  prompt: "Use official sources only.",
  response_format: "json",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: PROFILE.provider_id,
  },
  task_id: "task_token_plan_managed_text",
  temperature: 0,
};
const SUCCESS = {
  model: MODEL.model_id,
  object: "response",
  output: [
    {
      action: {
        sources: [{
          type: "url",
          url: "https://help.aliyun.com/zh/model-studio/token-plan-harness-tool",
        }],
        type: "search",
      },
      id: "provider-tool-id",
      status: "completed",
      type: "web_search_call",
    },
    {
      content: [{ annotations: [], text: "{\"ready\":true}", type: "output_text" }],
      id: "provider-message-id",
      role: "assistant",
      status: "completed",
      type: "message",
    },
  ],
  status: "completed",
  usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
};
const UNUSED_VISION = {
  http: {
    async request(): Promise<ProviderHttpResponse> {
      throw new Error("Media transport is outside this Harness test");
    },
  } satisfies ProviderMediaHttpTransport,
  resources: {
    async resolve() {
      throw new Error("Media resources are outside this Harness test");
    },
  } satisfies DirectMediaResourceResolver,
};

function adapterFor(http: Http, profile: SafeProviderProfileV4 = PROFILE) {
  const selectedModel = profile.models.find(({ model_id }) => model_id === MODEL.model_id)!;
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: http as unknown as ProviderHttpTransport,
    profile,
    snapshot_id: SNAPSHOT_ID,
    vision: UNUSED_VISION,
  });
  const createManagedText = registration.createManagedText;
  if (createManagedText === undefined) throw new TypeError("Missing managed Text adapter");
  return {
    adapter: createManagedText(selectedModel, {
      concurrency,
      http: http as unknown as ProviderHttpTransport,
      profile,
      snapshot_id: SNAPSHOT_ID,
    }),
    registration,
  };
}

describe("Token Plan managed Text adapter", () => {
  it("rejects structured managed generation without applicable capability evidence", async () => {
    const unproven = { ...PROFILE, models: PROFILE.models.map(({ capability_observations: _proof, ...model }) => model) };
    const http = new Http(jsonResponse(SUCCESS)); const { adapter } = adapterFor(http, unproven);
    await expect(adapter.generateManaged(REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(http.requests).toHaveLength(0);
  });

  it("posts one stateless Bearer request to the exact Responses endpoint", async () => {
    const http = new Http(jsonResponse(SUCCESS));
    const { adapter } = adapterFor(http);

    await expect(adapter.generateManaged(REQUEST, new AbortController().signal))
      .resolves.toMatchObject({
        managed_tool_trace: [{ tool: "web_search" }],
        response: { ready: true },
        usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
      });
    expect(http.requests).toHaveLength(1);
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
      : undefined).toBe(`${TOKEN_PLAN_ORIGIN}/compatible-mode/v1/responses`);
    expect(snapshotProviderHttpRequest(http.requests[0]!)).toMatchObject({
      method: "POST",
      origin: TOKEN_PLAN_ORIGIN,
      path: "/compatible-mode/v1/responses",
    });
    expect(JSON.parse(new TextDecoder().decode(http.requests[0]?.body))).toEqual({
      input: REQUEST.prompt,
      max_output_tokens: 256,
      model: "qwen3.8-max",
      parallel_tool_calls: false,
      store: false,
      text: { format: { type: "json_object" } },
      temperature: 0,
      tools: [{ type: "web_search" }],
    });
  });

  it("retries reviewed 429 and 5xx responses and never accepts caller store authority", async () => {
    const http = new Http(
      jsonResponse({ authorization: "Bearer hidden" }, 429),
      jsonResponse(SUCCESS),
    );
    const { adapter } = adapterFor(http);

    await expect(adapter.generateManaged(REQUEST, new AbortController().signal))
      .resolves.toMatchObject({ response: { ready: true } });
    expect(http.requests).toHaveLength(2);
    await expect(adapter.generateManaged({
      ...REQUEST,
      store: true,
    } as never, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(http.requests).toHaveLength(2);
  });

  it("fails closed for unsupported models and redacts provider payloads", async () => {
    const http = new Http(jsonResponse({
      authorization: "Bearer secret",
      prompt: "private prompt",
      url: "https://example.com/?signature=secret",
    }, 400));
    const { adapter, registration } = adapterFor(http);
    const unsupported = PROFILE.models.find(({ model_id }) => model_id === "qwen3.6-flash")!;
    expect(() => registration.createManagedText!(unsupported, {
      concurrency: new ProviderConcurrencyRegistry(new Clock()),
      http: http as unknown as ProviderHttpTransport,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(new TypeError("Token Plan registration is invalid"));
    expect(http.requests).toHaveLength(0);

    const error = await adapter.generateManaged(REQUEST, new AbortController().signal)
      .then(() => undefined, (value: unknown) => value);
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect(error).toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    expect(JSON.stringify(error)).not.toMatch(
      /Bearer secret|private prompt|signature=secret/iu,
    );
  });

  it("performs no construction-time I/O", () => {
    const http = new Http(jsonResponse(SUCCESS));
    adapterFor(http);
    expect(http.requests).toHaveLength(0);
  });
});

it("does not automatically retry a 429 quota refusal from Token Plan Responses", async () => {
  const http = new Http(jsonResponse({ error: { code: "insufficient_quota" } }, 429), jsonResponse(SUCCESS));
  const { adapter } = adapterFor(http);
  await expect(adapter.generateManaged(REQUEST, new AbortController().signal)).rejects.toMatchObject({
    failure: { code: "RATE_LIMITED", model_id: MODEL.model_id, retryable: false, retry_after_ms: 0,
      rate_limit_diagnostic: { reason: "quota" } },
  });
  expect(http.requests).toHaveLength(1);
});

it("classifies an explicit Token Plan Responses context-window rejection", async () => {
  const http = new Http(jsonResponse({ error: { code: "context_length_exceeded", message: "private prompt" } }, 413));
  const { adapter } = adapterFor(http);
  await expect(adapter.generateManaged(REQUEST, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_REJECTED", detail: "context_window_exceeded", retryable: false } });
  expect(http.requests).toHaveLength(1);
});


it("retains exact wire bytes and explicit output limit through managed adapter decoding",async()=>{
  const wire=jsonResponse({object:"response",model:MODEL.model_id,status:"incomplete",incomplete_details:{reason:"max_output_tokens"},output:[{type:"reasoning",summary:"private thought"}]});
  const http=new Http(wire),{adapter}=adapterFor(http);
  const failure=await adapter.generateManaged(REQUEST,new AbortController().signal).catch(error=>error);
  expect(failure).toMatchObject({failure:{code:"OUTPUT_INVALID",phase:"decode",output_diagnostic:{schema_version:1,boundary:"response",classification:"truncated",completion_reason:"max_output_tokens",requested_output_tokens:256,response_bytes:wire.body.byteLength}}});
  expect(JSON.stringify(failure)).not.toContain("private thought");expect(http.requests).toHaveLength(1);
});
