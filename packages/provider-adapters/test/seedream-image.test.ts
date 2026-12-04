import { describe, expect, it, vi } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  selectImageGenerationSize,
  type ImageGenerationRequest,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
  createVolcengineArkBindings as volcengineArkCatalog,
  createVolcengineArkRegistration,
  directMediaMaterializedResultSchema,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  seedreamImageParameterValidator,
  SeedreamImageAdapter,
  type DirectMediaResolvedResource,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  type ProviderHttpResponse,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";

const ADAPTER = { id: "volcengine-ark-media", version: "1.0.0" } as const;
const MODEL_ID = "doubao-seedream-5-0-260128";
const MODEL_VERSION = "260128";
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const PARAMETERS = createDirectMediaParameterValidator({
  guidance_scale: { kind: "number", minimum: 1, maximum: 10 },
  seed: { kind: "integer", minimum: -2_147_483_648, maximum: 2_147_483_647 },
  watermark: { default: false, kind: "boolean" },
});

const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["image"],
  input_modalities: ["text", "image"],
  model_id: MODEL_ID,
  output_modalities: ["image"],
  parameter_schema: PARAMETERS.parameter_schema,
  provider_id: "volcengine-ark",
  verified: true,
  version: MODEL_VERSION,
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER,
  alias: "volcengine-ark",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "Volcengine Ark",
  enabled: true,
  endpoint: { kind: "https", origin: "https://ark.cn-beijing.volces.com", proxy: null },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 100,
    idle_timeout_ms: 100,
    max_attempts: 4,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 100,
    total_timeout_ms: 1_000,
  },
  models: [MODEL],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "volcengine-ark",
  result_origins: [],
  template_id: "volcengine-ark-media",
  template_version: 1,
};

const REQUEST = imageGenerationRequestSchema.parse({
  correlation_id: CORRELATION_ID,
  height: 1080,
  inputs: [],
  parameters: { guidance_scale: 7.5, seed: 42, watermark: true },
  prompt: "ink landscape",
  selection: {
    model_id: MODEL_ID,
    profile_id: PROFILE.profile_id,
    provider_id: PROFILE.provider_id,
  },
  task_id: TASK_ID,
  width: 1920,
});

const MATERIALIZED = directMediaMaterializedResultSchema.parse({
  artifact: {
    digest: "f".repeat(64),
    id: "art_01j00000000000000000000000",
    kind: "image",
    schema_version: 1,
    task_id: TASK_ID,
  },
  height: 768,
  kind: "image",
  mime_type: "image/png",
  task_id: TASK_ID,
  width: 1365,
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #next = 1;

  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  fireNext(): void {
    const timer = this.timers.entries().next().value as [number, () => void] | undefined;
    if (timer === undefined) throw new Error("Expected timer");
    timer[1]();
  }
}

class ScriptedMediaHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly scripts: Array<ProviderHttpResponse | ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)>;

  constructor(...scripts: ScriptedMediaHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

const mediaBoundary = createProviderMediaHttpBoundary();

function binding(sourceModel = MODEL, overrides: Record<string, unknown> = {}) {
  return createDirectMediaModelBinding({
    model: sourceModel,
    parameters: PARAMETERS,
    profile_id: PROFILE.profile_id,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: sourceModel.model_id,
      model_version: sourceModel.version,
      operation: "ark-image",
      output_policy: "base64-only",
      protocol: "ark-image-v3-sync",
      provider_id: sourceModel.provider_id,
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
      ...overrides,
    } as never),
  });
}

function resource(index: number) {
  return {
    digest: index.toString(16).padStart(64, "0"),
    id: `res_01j000000000000000000000${index.toString(36).padStart(2, "0")}`,
    schema_version: 1 as const,
    task_id: TASK_ID,
  };
}

function requestWithInputs(count: number, parameters: ImageGenerationRequest["parameters"] = REQUEST.parameters) {
  return imageGenerationRequestSchema.parse({
    ...REQUEST,
    inputs: Array.from({ length: count }, (_value, index) => ({
      kind: "reference_image",
      resource: resource(index),
    })),
    parameters,
  });
}

function resolvedImage(index: number): { readonly bytes: Uint8Array; readonly resolved: DirectMediaResolvedResource } {
  const bytes = new TextEncoder().encode(`seedream-image-${index}`);
  const contentType = index % 2 === 0 ? "image/png" : "image/jpeg";
  const filename = `reference-${index}.${contentType === "image/png" ? "png" : "jpg"}`;
  const grant = mediaBoundary.grantIssuer.issue({
    byte_length: bytes.byteLength,
    content_type: contentType,
    filename,
    kind: "image",
    async *open() { yield bytes; },
  });
  return { bytes, resolved: { content_type: contentType, filename, grant, size: bytes.byteLength } };
}

function resourceResolver() {
  const calls: Array<{ readonly expected_kind: string; readonly id: string; readonly task_id: string }> = [];
  const resources: DirectMediaResourceResolver = {
    async resolve(input) {
      calls.push({ expected_kind: input.expected_kind, id: input.resource.id, task_id: input.task_id });
      return resolvedImage(Number.parseInt(input.resource.id.slice(-2), 36)).resolved;
    },
  };
  return { calls, resources };
}

function materializer() {
  const calls: Array<Parameters<DirectMediaResultMaterializer["materialize"]>[0]> = [];
  const value: DirectMediaResultMaterializer = {
    async materialize(input) { calls.push(input); return MATERIALIZED; },
  };
  return { calls, value };
}

function reply(body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ProviderHttpResponse {
  return { body: new TextEncoder().encode(JSON.stringify(body)), headers, status };
}

function rawReply(body: string | Uint8Array, status = 200): ProviderHttpResponse {
  return { body: typeof body === "string" ? new TextEncoder().encode(body) : body, headers: {}, status };
}

function imageReply(base64 = PNG_BASE64): ProviderHttpResponse {
  return reply({ created: 1_775_000_000, data: [{ b64_json: base64, size: "1920x1080" }], model: MODEL_ID });
}

function adapterFor(http: ProviderMediaHttpTransport, options: {
  readonly clock?: ManualClock;
  readonly concurrency?: ProviderConcurrencyRegistry;
  readonly materializer?: DirectMediaResultMaterializer;
  readonly model?: ModelDescriptor;
  readonly profile?: SafeProviderProfileV4;
  readonly protocol?: ReturnType<typeof binding>;
  readonly resources?: DirectMediaResourceResolver;
} = {}) {
  const clock = options.clock ?? new ManualClock();
  const resourceState = resourceResolver();
  const materializerState = materializer();
  const adapter = new SeedreamImageAdapter(
    options.profile ?? PROFILE,
    options.model ?? MODEL,
    options.protocol ?? binding(),
    {
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      materializer: options.materializer ?? materializerState.value,
      media: http,
      resources: options.resources ?? resourceState.resources,
      snapshot_id: SNAPSHOT_ID,
    },
  );
  return { adapter, clock, materializerState, resourceState };
}

async function expectFailure(promise: Promise<unknown>, code: string, retryable: boolean): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, retryable } });
  return error as ProviderOperationError;
}

describe("Seedream Image registration", () => {
  it("pins one exact local-validation Ark image binding", () => {
    expect(seedreamImageParameterValidator.parameter_schema).toEqual(PARAMETERS.parameter_schema);
    const state = resourceResolver();
    const registration = createVolcengineArkRegistration(PROFILE, [binding()], {
      clock: new ManualClock(), materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()), resources: state.resources,
    });
    expect(registration.connection).toEqual({ mode: "local-validation" });
    expect(registration.descriptor).toEqual({
      adapter: ADAPTER,
      capabilities: ["image"],
      config_schema_version: 1,
      display_name: PROFILE.display_name,
      provider_id: PROFILE.provider_id,
      transport_kinds: ["https"],
    });
    expect(registration.directMediaBindings?.[0]?.protocol).toMatchObject({
      capability: "image", model_id: MODEL_ID, model_version: MODEL_VERSION,
      operation: "ark-image", output_policy: "base64-only",
      protocol: "ark-image-v3-sync", submission: "synchronous",
      supports_cancel: false, version: "1.0.0",
    });
  });

  it("rejects aliases, provider/profile drift, and protocol tampering", () => {
    const dependencies = {
      clock: new ManualClock(), materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()), resources: resourceResolver().resources,
    };
    const aliasModel = { ...MODEL, model_id: "doubao-seedream-5-0" } as ModelDescriptor;
    const cases: Array<readonly [SafeProviderProfileV4, ReturnType<typeof binding>]> = [
      [{ ...PROFILE, provider_id: "seedream" }, binding()],
      [{ ...PROFILE, credential_kind: "none", credential_ref: undefined } as unknown as SafeProviderProfileV4, binding()],
      [{ ...PROFILE, models: [aliasModel] }, binding(aliasModel)],
      [PROFILE, binding(MODEL, { protocol: "ark-image-v4-sync" })],
      [PROFILE, binding(MODEL, { version: "2.0.0" })],
      [PROFILE, binding(MODEL, { output_policy: "ark-managed" })],
      [PROFILE, binding(MODEL, { supports_cancel: true, submission: "async-task" })],
    ];
    for (const [profile, exactBinding] of cases) {
      expect(() => createVolcengineArkRegistration(profile, [exactBinding], dependencies)).toThrowError(TypeError);
    }
    expect(() => createVolcengineArkRegistration(PROFILE, [], dependencies)).toThrowError(TypeError);
  });

  it("rejects modality and parameter-schema tampering", () => {
    const dependencies = {
      clock: new ManualClock(), materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()), resources: resourceResolver().resources,
    };
    const otherParameters = createDirectMediaParameterValidator({ watermark: { kind: "boolean" } });
    const models = [
      { ...MODEL, input_modalities: ["image", "text"] },
      { ...MODEL, output_modalities: ["image", "text"] },
      { ...MODEL, parameter_schema: otherParameters.parameter_schema },
    ] as ModelDescriptor[];
    for (const model of models) {
      const { digest: _digest, ...protocol } = binding().protocol;
      const exactBinding = createDirectMediaModelBinding({
        model,
        parameters: model === models[2] ? otherParameters : PARAMETERS,
        profile_id: PROFILE.profile_id,
        protocol: createDirectMediaProtocolBinding({ ...protocol, model_id: model.model_id }),
      });
      expect(() => createVolcengineArkRegistration({ ...PROFILE, models: [model] }, [exactBinding], dependencies)).toThrowError(TypeError);
    }
  });

  it("pins caller-owned values and chooses a supported native size through the immutable registry", async () => {
    const callerProfile = structuredClone(PROFILE);
    const callerBinding = { ...binding() };
    const clock = new ManualClock();
    const http = new ScriptedMediaHttp(imageReply());
    const registration = createVolcengineArkRegistration(callerProfile, [callerBinding], {
      clock, materializer: materializer().value,
      media: http, resources: resourceResolver().resources,
    });
    (callerProfile as unknown as { display_name: string }).display_name = "tampered";
    callerBinding.protocol = { ...callerBinding.protocol, protocol: "tampered" } as never;
    expect(registration.descriptor.display_name).toBe("Volcengine Ark");
    expect(registration.directMediaBindings?.[0]?.protocol.protocol).toBe("ark-image-v3-sync");

    const snapshot = createProviderConfigSnapshot({
      defaults: { image: {
        model_id: MODEL_ID,
        profile_id: PROFILE.profile_id,
        provider_id: PROFILE.provider_id,
      } },
      agent_defaults: {}, profiles: [PROFILE], revision: 1, schema_version: 6,
    });
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency: new ProviderConcurrencyRegistry(clock), http: {} as never,
      invocation_scopes_by_profile: Object.freeze({
        [snapshot.profiles[0]!.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
      registrations: [registration], snapshot,
    });
    const adapter = registry.resolveImage(REQUEST.selection);
    expect(adapter).toBeInstanceOf(SeedreamImageAdapter);
    const constraints = registry.imageConfiguration(REQUEST.selection);
    const canvas = { width: 1280, height: 720 };
    const nativeSize = selectImageGenerationSize(canvas, constraints);
    expect(nativeSize).toMatchObject({ width: 1920, height: 1080 });
    expect(selectImageGenerationSize({ width: 1920, height: 1080 }, constraints)).toEqual({ width: 1920, height: 1080 });
    expect(() => selectImageGenerationSize(canvas, constraints, canvas)).toThrow("image_generation_dimensions_unavailable");
    await adapter.generate({ ...REQUEST, ...nativeSize }, new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({ size: "1920x1080" });
  });
});

describe("Volcengine Ark Image binding catalog", () => {
  it("builds the exact frozen Seedream binding from provider metadata", () => {
    const catalog = volcengineArkCatalog(PROFILE);

    expect(Object.isFrozen(catalog)).toBe(true);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.parameters).toBe(seedreamImageParameterValidator);
    expect(catalog[0]?.protocol).toMatchObject({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: MODEL_ID,
      model_version: MODEL_VERSION,
      operation: "ark-image",
      output_policy: "base64-only",
      protocol: "ark-image-v3-sync",
      provider_id: "volcengine-ark",
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
    });
  });

  it("rejects Seedream schema, version, and modality drift", () => {
    const invalidProfiles: SafeProviderProfileV4[] = [
      { ...PROFILE, models: [{ ...MODEL, parameter_schema: {} }] },
      { ...PROFILE, models: [{ ...MODEL, version: "260129" }] },
      { ...PROFILE, models: [{ ...MODEL, input_modalities: ["text"] }] },
    ];
    for (const invalid of invalidProfiles) {
      expect(() => volcengineArkCatalog(invalid)).toThrow(TypeError);
    }
  });

  it("builds a disabled Seedream catalog without a credential reference", () => {
    const { credential_ref: _credentialRef, ...profile } = PROFILE;

    expect(volcengineArkCatalog({ ...profile, enabled: false })).toHaveLength(1);
  });
});

describe("Seedream Image request mapping", () => {
  it("sends one exact synchronous JSON request and materializes its Base64 result", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter, materializerState } = adapterFor(http);
    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      reported_model_id: MODEL_ID,
      artifact: MATERIALIZED.artifact,
      diagnostics: [],
      height: MATERIALIZED.height,
      mime_type: MATERIALIZED.mime_type,
      task_id: TASK_ID,
      width: MATERIALIZED.width,
    });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      credential: {
        credential_ref: PROFILE.credential_ref,
        placements: [{ kind: "bearer" }],
      },
      headers: { accept: "application/json" },
      json: {
        guidance_scale: 7.5,
        image: [],
        model: MODEL_ID,
        prompt: REQUEST.prompt,
        response_format: "b64_json",
        seed: 42,
        sequential_image_generation: "disabled",
        size: "1920x1080",
        stream: false,
        watermark: true,
      },
      method: "POST",
      operation: "non-idempotent-submit",
      origin: PROFILE.endpoint.origin,
      path: "/api/v3/images/generations",
      redirectPolicy: "reject",
    });
    expect(materializerState.calls).toEqual([{
      expected_kind: "image", source: { data: PNG_BASE64, kind: "base64" }, task_id: TASK_ID,
    }]);
  });

  it.each([1, 6])("preserves %i ordered task-owned reference image(s) as bounded data URLs", async (count) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter, resourceState } = adapterFor(http);
    const request = requestWithInputs(count);
    await adapter.generate(request, new AbortController().signal);
    const expected = Array.from({ length: count }, (_value, index) => {
      const item = resolvedImage(index);
      return `data:${item.resolved.content_type};base64,${Buffer.from(item.bytes).toString("base64")}`;
    });
    expect(http.requests[0]?.json?.image).toEqual(expected);
    expect(resourceState.calls.map(({ id }) => id)).toEqual(request.inputs.map(({ resource }) => resource.id));
  });

  it("accepts zero inputs without invoking the resolver", async () => {
    let resolves = 0;
    const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), {
      resources: { async resolve() { resolves += 1; throw new Error("unreachable"); } },
    });
    await adapter.generate(REQUEST, new AbortController().signal);
    expect(resolves).toBe(0);
  });

  it("applies only the declared watermark default when parameters are empty", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await adapter.generate({ ...REQUEST, parameters: {} }, new AbortController().signal);
    expect(http.requests[0]?.json).toMatchObject({ watermark: false });
    expect(http.requests[0]?.json).not.toHaveProperty("guidance_scale");
    expect(http.requests[0]?.json).not.toHaveProperty("seed");
    expect(http.requests[0]?.json).not.toHaveProperty("quality");
    expect(http.requests[0]?.json).not.toHaveProperty("style");
  });

  it("rejects seven inputs before resource resolution or network", async () => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, {
      resources: { async resolve() { resolves += 1; throw new Error("unreachable"); } },
    });
    await expectFailure(adapter.generate(requestWithInputs(7), new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects aggregate data URL JSON over budget before opening grants or networking", async () => {
    let opens = 0;
    const resources: DirectMediaResourceResolver = {
      async resolve(input) {
        const grant = mediaBoundary.grantIssuer.issue({
          byte_length: MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
          content_type: "image/png",
          filename: `${input.resource.id}.png`,
          kind: "image",
          async *open() { opens += 1; yield Uint8Array.of(1); },
        });
        return {
          content_type: grant.content_type,
          filename: grant.filename,
          grant,
          size: grant.byte_length,
        };
      },
    };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources });
    await expectFailure(adapter.generate(requestWithInputs(3), new AbortController().signal), "CONFIG_INVALID", false);
    expect(opens).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects resolver MIME, filename, size, and grant disagreement before network", async () => {
    const item = resolvedImage(0).resolved;
    const cases: DirectMediaResolvedResource[] = [
      { ...item, content_type: "application/octet-stream" },
      { ...item, content_type: "image/jpeg" },
      { ...item, filename: "other.png" },
      { ...item, size: item.size + 1 },
    ];
    for (const resolved of cases) {
      const http = new ScriptedMediaHttp(imageReply());
      const { adapter } = adapterFor(http, { resources: { resolve: async () => resolved } });
      await expectFailure(adapter.generate(requestWithInputs(1), new AbortController().signal), "CONFIG_INVALID", false);
      expect(http.requests).toHaveLength(0);
    }
  });

  it.each([[1920, 1080], [1080, 1920], [2048, 2048]])("accepts exact binding dimensions %ix%i", async (width, height) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await adapter.generate({ ...REQUEST, width, height }, new AbortController().signal);
    expect(http.requests[0]?.json?.size).toBe(`${width}x${height}`);
  });

  it.each([[1024, 1024], [1919, 1080], [3840, 2160]])("rejects unsupported dimensions %ix%i without upscaling or I/O", async (width, height) => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources: { async resolve() { resolves += 1; throw new Error(); } } });
    await expectFailure(adapter.generate({ ...requestWithInputs(1), width, height }, new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    [{ seed: -2_147_483_649 }, "seed below int32"],
    [{ seed: 2_147_483_648 }, "seed above int32"],
    [{ seed: 1.5 }, "non-integer seed"],
    [{ guidance_scale: 0.99 }, "guidance below one"],
    [{ guidance_scale: 10.01 }, "guidance above ten"],
    [{ quality: "high" }, "undeclared quality"],
    [{ style: "anime" }, "undeclared style"],
    [{ response_format: "url" }, "fixed response format override"],
    [{ sequential_image_generation: "auto" }, "fixed sequential mode override"],
    [{ stream: true }, "fixed stream override"],
    [{ model: "other" }, "fixed model override"],
    [{ image: [] }, "fixed image override"],
    [{ size: "1024x1024" }, "fixed size override"],
  ])("rejects %s (%s) before resource or network I/O", async (parameters, _label) => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources: { async resolve() { resolves += 1; throw new Error(); } } });
    await expectFailure(adapter.generate({ ...requestWithInputs(1), parameters } as never, new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects model aliases and provider selection tampering before I/O", async () => {
    let resolves = 0;
    const resources: DirectMediaResourceResolver = { async resolve() { resolves += 1; throw new Error(); } };
    for (const selection of [
      {
        model_id: "doubao-seedream-5-0",
        profile_id: PROFILE.profile_id,
        provider_id: PROFILE.provider_id,
      },
      {
        model_id: MODEL_ID,
        profile_id: PROFILE.profile_id,
        provider_id: "seedream",
      },
    ]) {
      const http = new ScriptedMediaHttp(imageReply());
      const { adapter } = adapterFor(http, { resources });
      await expectFailure(adapter.generate({ ...requestWithInputs(1), selection } as never, new AbortController().signal), "CAPABILITY_UNAVAILABLE", false);
      expect(http.requests).toHaveLength(0);
    }
    expect(resolves).toBe(0);
  });
});

describe("Seedream Image output and failure boundaries", () => {
  it("accepts strict official usage metadata without trusting it for the returned artifact", async () => {
    const http = new ScriptedMediaHttp(reply({
      created: 1_775_000_000,
      data: [{ b64_json: PNG_BASE64, size: "4096x4096" }],
      model: MODEL_ID,
      usage: { generated_images: 1, output_tokens: 4096, total_tokens: 4096 },
    }));
    const { adapter, materializerState } = adapterFor(http);

    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      reported_model_id: MODEL_ID,
      artifact: MATERIALIZED.artifact,
      diagnostics: [],
      height: MATERIALIZED.height,
      mime_type: MATERIALIZED.mime_type,
      task_id: TASK_ID,
      width: MATERIALIZED.width,
    });
    expect(materializerState.calls).toEqual([{
      expected_kind: "image",
      source: { data: PNG_BASE64, kind: "base64" },
      task_id: TASK_ID,
    }]);
  });

  it.each([
    ["missing generated_images", { output_tokens: 4096, total_tokens: 4096 }],
    ["missing output_tokens", { generated_images: 1, total_tokens: 4096 }],
    ["missing total_tokens", { generated_images: 1, output_tokens: 4096 }],
    ["negative generated_images", { generated_images: -1, output_tokens: 4096, total_tokens: 4096 }],
    ["negative output_tokens", { generated_images: 1, output_tokens: -1, total_tokens: 4096 }],
    ["negative total_tokens", { generated_images: 1, output_tokens: 4096, total_tokens: -1 }],
    ["non-integer generated_images", { generated_images: 1.5, output_tokens: 4096, total_tokens: 4096 }],
    ["non-integer output_tokens", { generated_images: 1, output_tokens: 4096.5, total_tokens: 4096 }],
    ["non-integer total_tokens", { generated_images: 1, output_tokens: 4096, total_tokens: 4096.5 }],
    ["unknown nested field", { generated_images: 1, output_tokens: 4096, secret_tokens: 1, total_tokens: 4096 }],
  ])("decodes the image independent of optional usage with %s", async (_label, usage) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      data: [{ b64_json: PNG_BASE64 }],
      model: MODEL_ID,
      usage,
    })));
    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({ artifact: MATERIALIZED.artifact });
  });

  it("accepts only the strict single Base64 result and ignores provider size metadata", async () => {
    const http = new ScriptedMediaHttp(reply({
      created: 1_775_000_000,
      data: [{ b64_json: PNG_BASE64, size: "4096x4096" }],
      model: MODEL_ID,
    }));
    const { adapter } = adapterFor(http);
    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({
      height: MATERIALIZED.height, mime_type: MATERIALIZED.mime_type, width: MATERIALIZED.width,
    });
  });

  it.each([
    ["release", "provider-routed-image-v4", "provider-routed-image-v4"],
    ["absent", undefined, undefined],
    ["unusable", { opaque: true }, undefined],
  ] as const)("accepts valid images with %s reported model metadata", async (_label, model, expected) => {
    const body = { created: 1, model, data: [{ b64_json: PNG_BASE64 }] };
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply(body)));
    const result = await adapter.generate(REQUEST, new AbortController().signal);
    expect(result.artifact.kind).toBe("image");
    expect(Reflect.get(result, "reported_model_id")).toBe(expected);
  });

  it.each([
    ["empty data", { created: 1, data: [], model: MODEL_ID }],
    ["multiple data", { created: 1, data: [{ b64_json: PNG_BASE64 }, { b64_json: PNG_BASE64 }], model: MODEL_ID }],
    ["URL output", { created: 1, data: [{ url: "https://secret.invalid/output.png" }], model: MODEL_ID }],
    ["mixed URL and Base64", { created: 1, data: [{ b64_json: PNG_BASE64, url: "https://secret.invalid/output.png" }], model: MODEL_ID }],
    ["refusal with image", { data: [{ b64_json: PNG_BASE64, refusal: "request denied" }] }],
    ["alternate content with image", { data: [{ b64_json: PNG_BASE64, text: "different content" }] }],
    ["error with image", { error: { code: "refused" }, data: [{ b64_json: PNG_BASE64 }] }],
    ["item error with image", { data: [{ error: { code: "refused" }, b64_json: PNG_BASE64 }] }],
    ["malformed Base64", { created: 1, data: [{ b64_json: "not-base64" }], model: MODEL_ID }],
  ])("rejects %s as redacted OUTPUT_INVALID", async (_label, body) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply(body)));
    const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain("secret.invalid");
    expect(serialized).not.toContain(PNG_BASE64);
  });

  it.each([
    ["duplicate keys", `{"model":"${MODEL_ID}","created":1,"data":[{"b64_json":"${PNG_BASE64}"}],"data":[]}`],
    ["invalid UTF-8", Uint8Array.of(0xff, 0xfe)],
    ["excessive nesting", `${"[".repeat(65)}0${"]".repeat(65)}`],
  ])("rejects hostile %s JSON", async (_label, body) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(rawReply(body)));
    await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
  });

  it("rejects oversized Base64 before materialization", async () => {
    let materializations = 0;
    const oversized = "A".repeat(64 * 1024 * 1024 + 4);
    const http = new ScriptedMediaHttp(reply({
      created: 1,
      data: [{ b64_json: oversized }],
      model: MODEL_ID,
    }));
    const { adapter } = adapterFor(http, {
      materializer: { async materialize() { materializations += 1; return MATERIALIZED; } },
    });
    await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(materializations).toBe(0);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i safely and never retries the non-idempotent POST", async (status, code, retryable) => {
    const http = new ScriptedMediaHttp(reply({ error: `secret ${REQUEST.prompt} ${PNG_BASE64}` }, status));
    const { adapter } = adapterFor(http);
    const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), code, retryable);
    expect(http.requests).toHaveLength(1);
    expect(JSON.stringify(error)).not.toContain(REQUEST.prompt);
    expect(JSON.stringify(error)).not.toContain(PNG_BASE64);
  });

  it("maps abort while HTTP ignores its signal and rejects late success", async () => {
    const controller = new AbortController();
    let settle!: (response: ProviderHttpResponse) => void;
    const held = new Promise<ProviderHttpResponse>((resolve) => { settle = resolve; });
    const http = new ScriptedMediaHttp(async () => held);
    const { adapter, materializerState } = adapterFor(http);
    const pending = adapter.generate(REQUEST, controller.signal);
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
    settle(imageReply());
    await Promise.resolve();
    expect(materializerState.calls).toHaveLength(0);
  });

  it("maps a stalled resolver abort before network", async () => {
    const controller = new AbortController();
    let childSignal: AbortSignal | undefined;
    const resources: DirectMediaResourceResolver = {
      async resolve(_input, signal) { childSignal = signal; return new Promise(() => undefined); },
    };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources });
    const pending = adapter.generate(requestWithInputs(1), controller.signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
  });

  it("maps a deadline while HTTP ignores its signal", async () => {
    const clock = new ManualClock();
    let childSignal: AbortSignal | undefined;
    const http = new ScriptedMediaHttp(async (_input, signal) => {
      childSignal = signal;
      return new Promise(() => undefined);
    });
    const { adapter } = adapterFor(http, { clock });
    const pending = adapter.generate(REQUEST, new AbortController().signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    clock.fireNext();
    await expectFailure(pending, "TIMEOUT", true);
    expect(childSignal?.aborted).toBe(true);
  });

  it("does not inspect hostile request or resolver getters after an early abort", async () => {
    const controller = new AbortController();
    controller.abort();
    let correlationReads = 0;
    let resolverReads = 0;
    const untrusted = { ...REQUEST } as Record<string, unknown>;
    Object.defineProperty(untrusted, "correlation_id", { enumerable: true, get() { correlationReads += 1; throw new Error(); } });
    const resources = {} as DirectMediaResourceResolver;
    Object.defineProperty(resources, "resolve", { get() { resolverReads += 1; throw new Error(); } });
    const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), { resources });
    await expectFailure(adapter.generate(untrusted as never, controller.signal), "CANCELLED", false);
    expect(correlationReads).toBe(0);
    expect(resolverReads).toBe(0);
  });

  it("maps materializer rejection and task mismatch without leaking output", async () => {
    for (const value of [
      { materialize: async () => ({ ...MATERIALIZED, task_id: "task_01j00000000000000000000001" }) } as never,
      { materialize: async () => { throw new Error(PNG_BASE64); } } as DirectMediaResultMaterializer,
    ]) {
      const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), { materializer: value });
      const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
      expect(JSON.stringify(error)).not.toContain(PNG_BASE64);
    }
  });
});
