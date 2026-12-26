import {openAiImageConfiguration, openAiImageConfigurationFor} from "../src/openai-image/configuration.js";
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  imageGenerationRequestSchema,
  ProviderOperationError,
  type ImageGenerationRequest,
  type ModelDescriptor,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createOpenAiImageBindings as openAiImageCatalog,
  createOpenAiImageRegistration,
  createProviderConfigSnapshot,
  directMediaMaterializedResultSchema,
  hasLegacyOpenAiImageMultipartPromptOverflow,
  ImmutableProviderRegistrySnapshot,
  OpenAiImageAdapter,
  openAiImageParameterValidator,
  probeOpenAiImageModel,
  readOpenAiImageLocalRejection,
  ProviderConcurrencyRegistry,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import {
  MAX_PROVIDER_RESPONSE_BODY_BYTES,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
  type ProviderHttpRequest,
  type ProviderHttpResponse,
  type ProviderMediaHttpRequest,
  type ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";

const ADAPTER = { id: "openai-image", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const PARAMETERS = createDirectMediaParameterValidator({
  background: { kind: "enum", values: ["auto", "opaque"] },
  moderation: { kind: "enum", values: ["auto", "low"] },
  output_compression: { kind: "integer", minimum: 0, maximum: 100 },
  output_format: { kind: "enum", values: ["png", "jpeg", "webp"] },
  quality: { kind: "enum", values: ["auto", "low", "medium", "high"] },
});

const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["image"],
  input_modalities: ["text", "image"],
  model_id: "gpt-image-2",
  output_modalities: ["image"],
  parameter_schema: PARAMETERS.parameter_schema,
  provider_id: "openai-image",
  verified: true,
  version: "2026-04-21",
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER,
  alias: "openai-image",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "OpenAI Image",
  enabled: true,
  endpoint: { kind: "https", origin: "https://api.openai.com", proxy: null },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 100,
    idle_timeout_ms: 100,
    max_attempts: 1,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 100,
    total_timeout_ms: 1_000,
  },
  models: [MODEL],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "openai-image",
  result_origins: [],
  template_id: "openai-image",
  template_version: 1,
};

const REQUEST = imageGenerationRequestSchema.parse({
  correlation_id: CORRELATION_ID,
  height: 1024,
  inputs: [],
  parameters: { quality: "high" },
  prompt: "paper collage",
  selection: {
    model_id: MODEL.model_id,
    profile_id: PROFILE.profile_id,
    provider_id: MODEL.provider_id,
  },
  task_id: TASK_ID,
  width: 1024,
});

const MATERIALIZED = directMediaMaterializedResultSchema.parse({
  artifact: {
    digest: "f".repeat(64),
    id: "art_01j00000000000000000000000",
    kind: "image" as const,
    schema_version: 1 as const,
    task_id: TASK_ID,
  },
  height: 480,
  kind: "image" as const,
  mime_type: "image/webp",
  task_id: TASK_ID,
  width: 640,
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  readonly timers = new Map<number, () => void>();
  #nextHandle = 1;

  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#nextHandle++;
    this.timers.set(handle, callback);
    return handle;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  fireNext(): void {
    const next = this.timers.entries().next().value as [number, () => void] | undefined;
    if (next === undefined) throw new Error("Expected a timer");
    next[1]();
  }
}

class ScriptedMediaHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly scripts: Array<
    ProviderHttpResponse |
    ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)
  >;

  constructor(...scripts: ScriptedMediaHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

class ScriptedControlHttp implements Pick<ProviderHttpTransport, "request"> {
  readonly requests: ProviderHttpRequest[] = [];
  readonly scripts: Array<
    ProviderHttpResponse |
    ((input: ProviderHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)
  >;

  constructor(...scripts: ScriptedControlHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(input: ProviderHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

const mediaBoundary = createProviderMediaHttpBoundary();

function binding(sourceModel = MODEL, protocolVersion = "1.0.0") {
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
      operation: "openai-image",
      output_policy: "base64-only",
      protocol: "openai-image-v1-sync",
      provider_id: sourceModel.provider_id,
      submission: "synchronous",
      supports_cancel: false,
      version: protocolVersion,
    }),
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

function editRequest(count = 1, parameters: ImageGenerationRequest["parameters"] = REQUEST.parameters) {
  return imageGenerationRequestSchema.parse({
    ...REQUEST,
    inputs: Array.from({ length: count }, (_value, index) => ({
      kind: "reference_image",
      resource: resource(index),
    })),
    parameters,
  });
}

function resolvedImage(index: number) {
  const bytes = new TextEncoder().encode(`image-${index}`);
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
  const resources = new Map<string, ReturnType<typeof resolvedImage>>();
  const resolver: DirectMediaResourceResolver = {
    async resolve(input) {
      calls.push({ expected_kind: input.expected_kind, id: input.resource.id, task_id: input.task_id });
      const index = Number.parseInt(input.resource.id.slice(-2), 36);
      const item = resolvedImage(index);
      resources.set(input.resource.id, item);
      return item.resolved;
    },
  };
  return { calls, resolver, resources };
}

function materializer() {
  const calls: Array<Parameters<DirectMediaResultMaterializer["materialize"]>[0]> = [];
  const value: DirectMediaResultMaterializer = {
    async materialize(input) {
      calls.push(input);
      return MATERIALIZED;
    },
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
  return reply({ created: 1_775_000_000, data: [{ b64_json: base64 }] });
}

function adapterFor(
  http: ProviderMediaHttpTransport,
  options: {
    readonly clock?: ManualClock;
    readonly concurrency?: ProviderConcurrencyRegistry;
    readonly model?: ModelDescriptor;
    readonly profile?: SafeProviderProfileV4;
    readonly protocol?: ReturnType<typeof binding>;
    readonly resources?: DirectMediaResourceResolver;
    readonly resultMaterializer?: DirectMediaResultMaterializer;
    readonly snapshot_id?: typeof SNAPSHOT_ID;
  } = {},
) {
  const clock = options.clock ?? new ManualClock();
  const resourceState = resourceResolver();
  const materializerState = materializer();
  const adapter = new OpenAiImageAdapter(
    options.profile ?? PROFILE,
    options.model ?? MODEL,
    options.protocol ?? binding(),
    {
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      materializer: options.resultMaterializer ?? materializerState.value,
      media: http,
      resources: options.resources ?? resourceState.resolver,
      snapshot_id: options.snapshot_id ?? SNAPSHOT_ID,
    },
  );
  return { adapter, clock, materializerState, resourceState };
}

async function expectFailure(
  promise: Promise<unknown>,
  code: string,
  retryable: boolean,
): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code, retryable } });
  return error as ProviderOperationError;
}

describe("OpenAI Image binding catalog", () => {
  it("builds the exact frozen gpt-image-2 binding from provider-owned metadata", () => {
    const catalog = openAiImageCatalog(PROFILE);

    expect(Object.isFrozen(catalog)).toBe(true);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.parameters).toBe(openAiImageParameterValidator);
    expect(catalog[0]?.protocol).toMatchObject({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: "gpt-image-2",
      model_version: "2026-04-21",
      operation: "openai-image",
      output_policy: "base64-only",
      protocol: "openai-image-v1-sync",
      provider_id: "openai-image",
      submission: "synchronous",
      supports_cancel: false,
      version: "1.0.0",
    });
    expect(Object.isFrozen(catalog[0])).toBe(true);
    expect(Object.isFrozen(catalog[0]?.protocol.input_roles)).toBe(true);
  });

  it("rejects model schema, version, modality, identity, and duplicate drift", () => {
    const invalidProfiles: SafeProviderProfileV4[] = [
      { ...PROFILE, models: [{ ...MODEL, parameter_schema: {} }] },
      { ...PROFILE, models: [{ ...MODEL, version: "2026-04-22" }] },
      { ...PROFILE, models: [{ ...MODEL, input_modalities: ["text"] }] },
      { ...PROFILE, models: [{ ...MODEL, model_id: "../gpt-image-2" }] },
      { ...PROFILE, models: [MODEL, MODEL] },
      { ...PROFILE, adapter: { id: "openai-compatible", version: "1.0.0" } },
      { ...PROFILE, provider_id: "openai" },
    ];

    for (const invalid of invalidProfiles) {
      expect(() => openAiImageCatalog(invalid)).toThrow(TypeError);
    }
  });

  it("builds a disabled catalog without a credential reference", () => {
    const { credential_ref: _credentialRef, ...profile } = PROFILE;

    expect(openAiImageCatalog({ ...profile, enabled: false })).toHaveLength(1);
  });
});

describe("OpenAI Image registration", () => {
  it("probes a configured model ID as one encoded path segment", async () => {
    const modelId = "example/custom-image";
    const profile = { ...PROFILE, models: [MODEL, { ...MODEL, model_id: modelId }] };
    const control = new ScriptedControlHttp(reply({ id: modelId, object: "model", shutdown_date: "2027-04-01T00:00:00Z", owned_by: null, capabilities: ["video"] }));

    await expect(probeOpenAiImageModel(profile, modelId, {
      clock: new ManualClock(), control,
    }, new AbortController().signal)).resolves.toBeUndefined();

    expect(control.requests).toHaveLength(1);
    expect(control.requests[0]).toMatchObject({
      method: "GET",
      operation: "read",
      path: "/v1/models/example%2Fcustom-image",
      redirectPolicy: "reject",
    });
  });

  it("rejects probing an ID outside the configured profile before network", async () => {
    const control = new ScriptedControlHttp(reply({ id: "chatgpt-image-latest", object: "model" }));

    await expectFailure(probeOpenAiImageModel(PROFILE, "chatgpt-image-latest", {
      clock: new ManualClock(), control,
    }, new AbortController().signal), "CONFIG_INVALID", false);
    expect(control.requests).toHaveLength(0);
  });

  it("rejects explicit model lookup failure even if an ID is returned", async () => {
    const control = new ScriptedControlHttp(reply({ id: MODEL.model_id, error: { code: "unavailable" } }));
    await expectFailure(probeOpenAiImageModel(PROFILE, MODEL.model_id, {
      clock: new ManualClock(), control,
    }, new AbortController().signal), "OUTPUT_INVALID", false);
  });

  it("keeps the model probe on the ordinary eight MiB control boundary", async () => {
    const control = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      clock: { now: () => 0 },
      credentialResolver: {
        async resolve() {
          return {
            async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
              const secret = new TextEncoder().encode("sk-test-not-real-secret");
              try { return await consumer(secret); }
              finally { secret.fill(0); }
            },
          };
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
      }),
    }, async () => ({
      body: (async function* () {
        yield new Uint8Array(MAX_PROVIDER_RESPONSE_BODY_BYTES + 1);
      })(),
      headers: {},
      statusCode: 200,
    } as never)));
    const registration = createOpenAiImageRegistration(PROFILE, [binding()], {
      clock: new ManualClock(),
      control,
      materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe probe");

    await expectFailure(
      registration.connection.probe(new AbortController().signal),
      "UPSTREAM_REJECTED",
      false,
    );
  });

  it("pins the exact gpt-image-2 synchronous base64 binding", () => {
    const registration = createOpenAiImageRegistration(PROFILE, [binding()], {
      clock: new ManualClock(),
      control: new ScriptedControlHttp(reply({ id: MODEL.model_id })),
      materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });

    expect(registration.descriptor).toEqual({
      adapter: ADAPTER,
      capabilities: ["image"],
      config_schema_version: 1,
      display_name: PROFILE.display_name,
      provider_id: PROFILE.provider_id,
      transport_kinds: ["https"],
    });
    expect(registration.directMediaBindings).toEqual([binding()]);
    expect(registration.directMediaBindings?.[0]?.protocol).toMatchObject({
      capability: "image",
      model_id: "gpt-image-2",
      model_version: "2026-04-21",
      operation: "openai-image",
      output_policy: "base64-only",
      protocol: "openai-image-v1-sync",
      submission: "synchronous",
      supports_cancel: false,
    });
  });

  it("performs one remote-safe non-generative exact model GET", async () => {
    const control = new ScriptedControlHttp(reply({
      created: 1_775_000_000,
      id: MODEL.model_id,
      object: "model",
      owned_by: "openai",
    }));
    const registration = createOpenAiImageRegistration(PROFILE, [binding()], {
      clock: new ManualClock(), control, materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });

    expect(registration.connection.mode).toBe("remote-safe");
    expect(Object.isFrozen(registration.connection)).toBe(true);
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe probe");
    await expect(registration.connection.probe(new AbortController().signal)).resolves.toBeUndefined();

    expect(control.requests).toHaveLength(1);
    expect(control.requests[0]).toMatchObject({
      credential: { credential_ref: PROFILE.credential_ref, placements: [{ kind: "bearer" }] },
      headers: { accept: "application/json" },
      method: "GET",
      operation: "read",
      origin: PROFILE.endpoint.origin,
      path: "/v1/models/gpt-image-2",
      proxy: null,
      redirectPolicy: "reject",
    });
    expect(control.requests[0]).not.toHaveProperty("json");
    expect(control.requests[0]).not.toHaveProperty("multipart");
    expect(control.requests.some(({ path }) => path.includes("/images/"))).toBe(false);
  });

  it("rejects a model probe response with a different exact ID", async () => {
    const control = new ScriptedControlHttp(reply({ id: "gpt-image-1", object: "model" }));
    const registration = createOpenAiImageRegistration(PROFILE, [binding()], {
      clock: new ManualClock(), control, materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe probe");
    await expectFailure(registration.connection.probe(new AbortController().signal), "OUTPUT_INVALID", false);
    expect(control.requests).toHaveLength(1);
  });

  it("binds and probes each manually configured image model by its exact ID", async () => {
    const models = [
      { ...MODEL, model_id: "chatgpt-image-latest" },
      { ...MODEL, model_id: "gpt-image-2.6-sunburst" },
      { ...MODEL, model_id: "gpt-image-2.6-preview" },
    ];
    const profile = { ...PROFILE, models };
    const control = new ScriptedControlHttp(
      reply({ id: "chatgpt-image-latest", object: "model" }),
      reply({ id: "gpt-image-2.6-sunburst", object: "model" }),
      reply({ id: "gpt-image-2.6-preview", object: "model" }),
    );
    const bindings = openAiImageCatalog(profile);
    const registration = createOpenAiImageRegistration(profile, bindings, {
      clock: new ManualClock(), control, materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });

    expect(registration.directMediaBindings?.map(({ protocol }) => protocol.model_id)).toEqual([
      "chatgpt-image-latest", "gpt-image-2.6-sunburst", "gpt-image-2.6-preview",
    ]);
    expect(registration.production_capabilities?.["gpt-image-2.6-preview"]).toBeUndefined();
    expect(registration.image_configurations?.["gpt-image-2.6-preview"]?.dimensions).toEqual({
      kind: "sizes",
      sizes: [{ width: 1024, height: 1024 }, { width: 1536, height: 1024 }, { width: 1024, height: 1536 }],
    });
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe probe");
    await registration.connection.probe(new AbortController().signal);

    expect(control.requests.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "GET", path: "/v1/models/chatgpt-image-latest" },
      { method: "GET", path: "/v1/models/gpt-image-2.6-sunburst" },
      { method: "GET", path: "/v1/models/gpt-image-2.6-preview" },
    ]);
  });

  it("rejects an unrelated or repeated binding when another configured model has no binding", () => {
    const manualModel = { ...MODEL, model_id: "chatgpt-image-latest" };
    const profile = { ...PROFILE, models: [MODEL, manualModel] };
    const dependencies = {
      clock: new ManualClock(), control: new ScriptedControlHttp(),
      materializer: materializer().value, media: new ScriptedMediaHttp(),
      resources: resourceResolver().resolver,
    };
    const unrelated = { ...MODEL, model_id: "gpt-image-2.6-sunburst" };

    expect(() => createOpenAiImageRegistration(profile, [binding(), binding(unrelated)], dependencies))
      .toThrow(TypeError);
    expect(() => createOpenAiImageRegistration(profile, [binding(), binding()], dependencies))
      .toThrow(TypeError);
  });

  it("rejects profile, model, binding, and protocol tampering", () => {
    const dependencies = {
      clock: new ManualClock(), control: new ScriptedControlHttp(imageReply()),
      media: new ScriptedMediaHttp(imageReply()),
      materializer: materializer().value, resources: resourceResolver().resolver,
    };
    const { credential_ref: _credentialRef, ...profileWithoutCredential } = PROFILE;
    const cases: Array<readonly [SafeProviderProfileV4, ReturnType<typeof binding>]> = [
      [{ ...PROFILE, provider_id: "openai" }, binding()],
      [{ ...profileWithoutCredential, credential_kind: "none" }, binding()],
      [PROFILE, { ...binding(), protocol: { ...binding().protocol, output_policy: "same-origin" } } as never],
      [PROFILE, { ...binding(), protocol: { ...binding().protocol, protocol: "other" } } as never],
    ];
    for (const [profile, exactBinding] of cases) {
      expect(() => createOpenAiImageRegistration(profile, [exactBinding], dependencies)).toThrowError(TypeError);
    }
    expect(() => createOpenAiImageRegistration(PROFILE, [], dependencies)).toThrowError(TypeError);
  });

  it.each([
    ["reordered inputs", { ...MODEL, input_modalities: ["image", "text"] }],
    ["missing image input", { ...MODEL, input_modalities: ["text"] }],
    ["extra video input", { ...MODEL, input_modalities: ["text", "image", "video"] }],
    ["video output", { ...MODEL, output_modalities: ["video"] }],
    ["extra video output", { ...MODEL, output_modalities: ["image", "video"] }],
  ] as const)("rejects %s model modalities before resources or network", (_label, model) => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const resources: DirectMediaResourceResolver = {
      async resolve() { resolves += 1; throw new Error("unreachable"); },
    };
    const profile = { ...PROFILE, models: [model] } as SafeProviderProfileV4;
    const exactBinding = binding(model as ModelDescriptor);
    const dependencies = {
      clock: new ManualClock(), control: new ScriptedControlHttp(imageReply()),
      materializer: materializer().value, media: http, resources,
    };
    expect(() => createOpenAiImageRegistration(profile, [exactBinding], dependencies))
      .toThrowError(TypeError);
    expect(() => new OpenAiImageAdapter(profile, model as ModelDescriptor, exactBinding, {
      ...dependencies,
      concurrency: new ProviderConcurrencyRegistry(dependencies.clock),
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(TypeError);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects direct-media protocol version 2.0.0 before resources or network", () => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const resources: DirectMediaResourceResolver = {
      async resolve() { resolves += 1; throw new Error("unreachable"); },
    };
    const exactBinding = binding(MODEL, "2.0.0");
    const dependencies = {
      clock: new ManualClock(), control: new ScriptedControlHttp(imageReply()),
      materializer: materializer().value, media: http, resources,
    };
    expect(() => createOpenAiImageRegistration(PROFILE, [exactBinding], dependencies))
      .toThrowError(TypeError);
    expect(() => new OpenAiImageAdapter(PROFILE, MODEL, exactBinding, {
      ...dependencies,
      concurrency: new ProviderConcurrencyRegistry(dependencies.clock),
      snapshot_id: SNAPSHOT_ID,
    })).toThrowError(TypeError);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("pins caller-owned profile and binding values", () => {
    const callerProfile = structuredClone(PROFILE);
    const callerBinding = { ...binding() };
    const registration = createOpenAiImageRegistration(callerProfile, [callerBinding], {
      clock: new ManualClock(), control: new ScriptedControlHttp(imageReply()),
      materializer: materializer().value, media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });
    (callerProfile as unknown as { display_name: string }).display_name = "tampered";
    callerBinding.protocol = { ...callerBinding.protocol, protocol: "tampered" } as never;
    expect(registration.descriptor.display_name).toBe("OpenAI Image");
    expect(registration.directMediaBindings?.[0]?.protocol.protocol).toBe("openai-image-v1-sync");
  });

  it("resolves the exact image port through the immutable registry", () => {
    const clock = new ManualClock();
    const registration = createOpenAiImageRegistration(PROFILE, [binding()], {
      clock, control: new ScriptedControlHttp(imageReply()), materializer: materializer().value,
      media: new ScriptedMediaHttp(imageReply()),
      resources: resourceResolver().resolver,
    });
    const snapshot = createProviderConfigSnapshot({
      defaults: { image: {
        model_id: MODEL.model_id,
        profile_id: PROFILE.profile_id,
        provider_id: MODEL.provider_id,
      } },
      profiles: [PROFILE],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: {} as never,
      invocation_scopes_by_profile: Object.freeze({
        [snapshot.profiles[0]!.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
      registrations: [registration],
      snapshot,
    });
    expect(registry.resolveImage(REQUEST.selection)).toBeInstanceOf(OpenAiImageAdapter);
    expect(registry.productionCapabilities(REQUEST.selection,"image")?.routes[0]?.inputs[0]?.max).toBe(16);
    const lease=registry.retain();expect(lease.productionCapabilities?.(REQUEST.selection,"image")).toEqual(registry.productionCapabilities(REQUEST.selection,"image"));lease.release();
    expect(()=>lease.productionCapabilities?.(REQUEST.selection,"image")).toThrow();
  });
});

async function consumeTransportBody(
  body: AsyncIterable<Uint8Array> | undefined,
): Promise<Uint8Array> {
  if (body === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    bytes += chunk.byteLength;
  }
  return new Uint8Array(Buffer.concat(chunks, bytes));
}

describe("OpenAI Image generation", () => {
  it.each([
    ["chatgpt-image-latest", 1536, 1024, "1536x1024"],
    ["gpt-image-2.6-sunburst", 1536, 864, "1536x864"],
    ["gpt-image-2.6-flare", 864, 1536, "864x1536"],
  ] as const)(
    "sends the exact %s model and the selected size",
    async (modelId, width, height, size) => {
      const model = { ...MODEL, model_id: modelId };
      const profile = { ...PROFILE, models: [MODEL, model] };
      const http = new ScriptedMediaHttp(imageReply());
      const { adapter } = adapterFor(http, { model, profile, protocol: binding(model) });

      await adapter.generate({
        ...REQUEST,
        width,
        height,
        parameters: { background: "auto", moderation: "auto", output_format: "png", quality: "auto" },
        selection: { ...REQUEST.selection, model_id: modelId },
      }, new AbortController().signal);

      expect(http.requests).toHaveLength(1);
      expect(http.requests[0]).toMatchObject({
        method: "POST",
        path: "/v1/images/generations",
      });
      expect(http.requests[0]?.json).toEqual({
        background: "auto",
        model: modelId,
        moderation: "auto",
        n: 1,
        output_format: "png",
        prompt: REQUEST.prompt,
        quality: "auto",
        size,
      });
    },
  );

  it("omits unsupported response_format from the generation wire request", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    const outcome = adapter.generate(REQUEST, new AbortController().signal).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ reason, status: "rejected" as const }),
    );

    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    expect(http.requests[0]?.json).not.toHaveProperty("response_format");
    expect(await outcome).toMatchObject({ status: "fulfilled" });
  });

  it("sends the exact strict JSON payload and materializes one base64 image", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter, materializerState } = adapterFor(http);

    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toEqual({
      adapter: ADAPTER,
      artifact: MATERIALIZED.artifact,
      diagnostics: [],
      height: MATERIALIZED.height,
      mime_type: MATERIALIZED.mime_type,
      task_id: TASK_ID,
      width: MATERIALIZED.width,
    });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
      origin: PROFILE.endpoint.origin,
      path: "/v1/images/generations",
      redirectPolicy: "reject",
    });
    expect(http.requests[0]?.json).toEqual({
      model: "gpt-image-2",
      n: 1,
      prompt: "paper collage",
      quality: "high",
      size: "1024x1024",
    });
    expect(http.requests[0]?.json).not.toHaveProperty("response_format");
    expect(http.requests[0]).not.toHaveProperty("multipart");
    expect(materializerState.calls).toEqual([{
      expected_kind: "image",
      source: { data: PNG_BASE64, kind: "base64" },
      task_id: TASK_ID,
    }]);
  });

  it("maps every supported parameter without arbitrary relay fields", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    const request = imageGenerationRequestSchema.parse({
      ...REQUEST,
      parameters: {
        background: "opaque",
        moderation: "low",
        output_compression: 73,
        output_format: "webp",
        quality: "medium",
      },
    });
    await adapter.generate(request, new AbortController().signal);
    expect(http.requests[0]?.json).toEqual({
      background: "opaque",
      model: "gpt-image-2",
      moderation: "low",
      n: 1,
      output_compression: 73,
      output_format: "webp",
      prompt: REQUEST.prompt,
      quality: "medium",
      size: "1024x1024",
    });
    expect(http.requests[0]?.json).not.toHaveProperty("response_format");
    expect(JSON.stringify(http.requests[0]?.json)).not.toContain("extra_body");
    expect(JSON.stringify(http.requests[0]?.json)).not.toContain("stream");
  });

  it("does not retry a transmitted generation POST", async () => {
    const http = new ScriptedMediaHttp(reply({}, 500), imageReply());
    const profile = { ...PROFILE, limits: { ...PROFILE.limits, max_attempts: 4 } };
    const { adapter } = adapterFor(http, { profile });
    await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "UPSTREAM_UNAVAILABLE", true);
    expect(http.requests).toHaveLength(1);
  });

  it("holds one snapshot/profile/capability concurrency permit", async () => {
    const clock = new ManualClock();
    let release!: () => void;
    const firstResponse = new Promise<ProviderHttpResponse>((resolve) => { release = () => resolve(imageReply()); });
    const http = new ScriptedMediaHttp(async () => firstResponse, imageReply());
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const dependencies = {
      clock, concurrency, materializer: materializer().value, media: http,
      resources: resourceResolver().resolver, snapshot_id: SNAPSHOT_ID,
    };
    const first = new OpenAiImageAdapter(PROFILE, MODEL, binding(), dependencies);
    const second = new OpenAiImageAdapter(PROFILE, MODEL, binding(), dependencies);
    const pendingFirst = first.generate(REQUEST, new AbortController().signal);
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    const pendingSecond = second.generate({
      ...REQUEST,
      correlation_id: "correlation_01j00000000000000000000001",
    }, new AbortController().signal);
    expect(http.requests).toHaveLength(1);
    release();
    await expect(Promise.all([pendingFirst, pendingSecond])).resolves.toHaveLength(2);
    expect(http.requests).toHaveLength(2);
  });
});

describe("OpenAI Image edits", () => {
  it("sends the selected custom model in the multipart edit", async () => {
    const model = { ...MODEL, model_id: "gpt-image-2.6-sunburst" };
    const profile = { ...PROFILE, models: [MODEL, model] };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { model, profile, protocol: binding(model) });

    await adapter.generate({
      ...editRequest(),
      selection: { ...REQUEST.selection, model_id: model.model_id },
    }, new AbortController().signal);

    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/images/edits",
      multipart: { fields: { model: "gpt-image-2.6-sunburst" } },
    });
  });

  it("omits unsupported response_format from the edit wire request", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    const outcome = adapter.generate(editRequest(1), new AbortController().signal).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ reason, status: "rejected" as const }),
    );

    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    expect(http.requests[0]?.multipart?.fields).not.toHaveProperty("response_format");
    expect(await outcome).toMatchObject({ status: "fulfilled" });
  });

  it("resolves and sends ordered repeated image[] multipart parts", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter, resourceState } = adapterFor(http);
    const request = editRequest(3, {
      background: "auto",
      moderation: "auto",
      output_compression: 80,
      output_format: "jpeg",
      quality: "high",
    });

    await adapter.generate(request, new AbortController().signal);

    expect(http.requests[0]).toMatchObject({
      method: "POST",
      operation: "non-idempotent-submit",
      path: "/v1/images/edits",
      redirectPolicy: "reject",
    });
    expect(http.requests[0]).not.toHaveProperty("json");
    expect(http.requests[0]?.multipart?.fields).toEqual({
      background: "auto",
      model: "gpt-image-2",
      moderation: "auto",
      n: "1",
      output_compression: "80",
      output_format: "jpeg",
      prompt: REQUEST.prompt,
      quality: "high",
      size: "1024x1024",
    });
    expect(http.requests[0]?.multipart?.fields).not.toHaveProperty("response_format");
    expect(http.requests[0]?.multipart?.fields).not.toHaveProperty("input_fidelity");
    expect(http.requests[0]?.multipart?.files.map(({ field, grant }) => ({
      content_type: grant.content_type,
      field,
      filename: grant.filename,
    }))).toEqual([
      { content_type: "image/png", field: "image[]", filename: "reference-0.png" },
      { content_type: "image/jpeg", field: "image[]", filename: "reference-1.jpg" },
      { content_type: "image/png", field: "image[]", filename: "reference-2.png" },
    ]);
    expect(resourceState.calls.map(({ id }) => id)).toEqual(request.inputs.map(({ resource }) => resource.id));
  });

  it.each([1, 16])("accepts exactly %i ordered task-owned reference image(s)", async (count) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await expect(adapter.generate(editRequest(count), new AbortController().signal)).resolves.toMatchObject({ task_id: TASK_ID });
    expect(http.requests[0]?.multipart?.files).toHaveLength(count);
  });

  it("rejects seventeen edit inputs before resource resolution or network", async () => {
    let resolves = 0;
    const resources: DirectMediaResourceResolver = {
      async resolve() { resolves += 1; throw new Error("unreachable"); },
    };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources });
    const untrusted = { ...REQUEST, inputs: Array.from({ length: 17 }, (_value, index) => ({
      kind: "reference_image", resource: resource(index),
    })) } as never;
    await expectFailure(adapter.generate(untrusted, new AbortController().signal), "CONFIG_INVALID", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("preserves filename, MIME, input order, and bytes in a stable semantic hash", async () => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await adapter.generate(editRequest(3), new AbortController().signal);
    const files = http.requests[0]?.multipart?.files ?? [];
    const hash = createHash("sha256");
    for (const { field, grant } of files) {
      hash.update(`${field}\0${grant.filename}\0${grant.content_type}\0${grant.byte_length}\0`);
      for await (const chunk of grant.open(new AbortController().signal)) hash.update(chunk);
    }
    expect(hash.digest("hex")).toBe("639ff2ff6a717d18d9582c00e6af93de11f89752ae6e40b0711cc27c462942f6");
  });

  it.each([
    ["ordinary", REQUEST.prompt],
    ["long multiline", "海".repeat(1_140) + "\n" + "a".repeat(3_169)],
  ])("sends an adapter edit with a %s prompt through the real media transport as repeated image[] parts", async (_kind, prompt) => {
    let executorCalls = 0;
    let observedBody: Uint8Array | undefined;
    let observedHeaders: Readonly<Record<string, string>> | undefined;
    let observedUrl: string | undefined;
    const options = withProviderHttpTransportRequestExecutor({
      clock: { now: () => 0 },
      credentialResolver: {
        async resolve() {
          return {
            async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
              const secret = new TextEncoder().encode("sk-test-not-real-secret");
              try { return await consumer(secret); }
              finally { secret.fill(0); }
            },
          };
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
      }),
    }, async (url, requestOptions) => {
      executorCalls += 1;
      observedUrl = String(url);
      const candidate = requestOptions as {
        readonly body?: AsyncIterable<Uint8Array>;
        readonly headers?: Readonly<Record<string, string>>;
      };
      observedHeaders = candidate.headers;
      observedBody = await consumeTransportBody(candidate.body);
      return {
        body: (async function* () {
          yield new TextEncoder().encode(JSON.stringify({
            created: 1_775_000_000,
            data: [{ b64_json: PNG_BASE64 }],
          }));
        })(),
        headers: {},
        statusCode: 200,
      } as never;
    });
    const http = mediaBoundary.createTransport(options);
    const { adapter } = adapterFor(http);

    await expect(adapter.generate({ ...editRequest(2), prompt }, new AbortController().signal))
      .resolves.toMatchObject({ task_id: TASK_ID });

    expect(executorCalls).toBe(1);
    expect(observedUrl).toBe("https://api.openai.com/v1/images/edits");
    expect(observedHeaders?.["content-length"]).toBe(String(observedBody?.byteLength));
    const body = new TextDecoder().decode(observedBody);
    expect(body.match(/name="image\[\]"/gu)).toHaveLength(2);
    expect(body.indexOf("filename=\"reference-0.png\"")).toBeLessThan(
      body.indexOf("filename=\"reference-1.jpg\""),
    );
    expect(body).toContain("Content-Type: image/png\r\n\r\nimage-0");
    expect(body).toContain("Content-Type: image/jpeg\r\n\r\nimage-1");
    expect(body).toContain(`Content-Disposition: form-data; name="prompt"\r\n\r\n${prompt}\r\n`);
    expect(body).not.toContain('name="response_format"');
    expect(body).not.toContain('name="input_fidelity"');
  });

  it("recognizes only previously over-limit edit prompts that are now valid", () => {
    const { inputs } = editRequest();
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs, prompt: "a".repeat(4_096) })).toBe(false);
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs, prompt: "a".repeat(4_097) })).toBe(true);
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs, prompt: "a".repeat(4_096) + "\n" })).toBe(true);
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs, prompt: "a".repeat(4_096) + "\r" })).toBe(false);
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs, prompt: "a".repeat(20_001) })).toBe(false);
    expect(hasLegacyOpenAiImageMultipartPromptOverflow({ inputs: [], prompt: "a".repeat(4_097) })).toBe(false);
  });

  it("rejects resolver metadata disagreement before networking", async () => {
    const item = resolvedImage(0);
    const cases = [
      { ...item.resolved, content_type: "image/jpeg" },
      { ...item.resolved, filename: "other.png" },
      { ...item.resolved, size: item.resolved.size + 1 },
    ];
    for (const resolved of cases) {
      const http = new ScriptedMediaHttp(imageReply());
      const { adapter } = adapterFor(http, { resources: { resolve: async () => resolved } });
      const request = editRequest(1);
      const error = await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
      expect(readOpenAiImageLocalRejection(error, request)?.reason).toBe("openai-image-request-configuration");
      expect(http.requests).toHaveLength(0);
    }
  });
});

describe("OpenAI Image input validation", () => {
  it("rejects custom dimensions for an older manually selected model before dispatch", async () => {
    const model = { ...MODEL, model_id: "chatgpt-image-latest" };
    const profile = { ...PROFILE, models: [MODEL, model] };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { model, profile, protocol: binding(model) });
    const request = {
      ...REQUEST,
      width: 1536,
      height: 864,
      selection: { ...REQUEST.selection, model_id: model.model_id },
    };

    await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });

  it("validates the exact retained dimension configuration for a versioned image model", async () => {
    const model = { ...MODEL, model_id: "gpt-image-2.6-sunburst" };
    const http = new ScriptedMediaHttp(imageReply(), imageReply());
    const { adapter } = adapterFor(http, { model, profile: { ...PROFILE, models: [model] }, protocol: binding(model) });
    const current = openAiImageConfigurationFor(model.model_id);
    const retained = { ...current, id: "openai-image.gpt-image-2.6-sunburst" };
    const request = { ...REQUEST, selection: { ...REQUEST.selection, model_id: model.model_id } };
    const signal = new AbortController().signal;
    for (const invalid of [{ ...retained, version: "foreign" }, { ...retained, id: "openai-image.gpt-image-2.6-flare" }]) {
      await expectFailure(adapter.generate({ ...request, dimension_constraints: invalid }, signal), "CONFIG_INVALID", false);
    }
    expect(http.requests).toHaveLength(0);
    for (const configuration of [current, retained]) {
      await adapter.generate({ ...request, dimension_constraints: configuration }, signal);
    }
    expect(http.requests).toHaveLength(2);
  });

  it("binds only the actual adapter dimension declaration before dispatch",async()=>{
    const http=new ScriptedMediaHttp(imageReply()),{adapter}=adapterFor(http);
    await expectFailure(adapter.generate({...REQUEST,dimension_constraints:{...openAiImageConfiguration,version:"foreign"}},new AbortController().signal),"CONFIG_INVALID",false);
    expect(http.requests).toHaveLength(0);
    await adapter.generate({...REQUEST,dimension_constraints:openAiImageConfiguration},new AbortController().signal);expect(http.requests).toHaveLength(1);
  });
  it.each([
    [640, 1024],
    [1920, 640],
    [3840, 2160],
  ])("accepts reviewed custom dimensions %ix%i", async (width, height) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await adapter.generate({ ...REQUEST, width, height }, new AbortController().signal);
    expect(http.requests[0]?.json?.size).toBe(`${width}x${height}`);
  });

  it.each([
    [639, 1024, "non-multiple/minimum"],
    [1080, 1920, "original entry output is not a multiple of sixteen"],
    [640, 1008, "below minimum pixels"],
    [3856, 2144, "edge over 3840"],
    [3840, 2176, "above maximum pixels"],
    [1936, 640, "aspect ratio over 3:1"],
  ])("rejects invalid dimensions %ix%i (%s) before network", async (width, height) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await expectFailure(adapter.generate({ ...REQUEST, width, height }, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    [{ output_format: "png", output_compression: 1 }, "PNG compression"],
    [{ output_compression: 50 }, "compression without JPEG/WebP"],
    [{ output_format: "gif" }, "unsupported format"],
    [{ output_format: "jpeg", output_compression: -1 }, "low compression bound"],
    [{ output_format: "webp", output_compression: 101 }, "high compression bound"],
    [{ quality: "standard" }, "unsupported quality"],
    [{ background: "transparent" }, "transparent background"],
    [{ moderation: "strict" }, "unsupported moderation"],
    [{ input_fidelity: "low" }, "forbidden input fidelity"],
    [{ extra_body: {} }, "arbitrary relay body"],
    [{ stream: true }, "streaming"],
  ])("rejects %s parameters before network", async (parameters, _label) => {
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http);
    await expectFailure(adapter.generate({ ...REQUEST, parameters } as never, new AbortController().signal), "CONFIG_INVALID", false);
    expect(http.requests).toHaveLength(0);
  });

  it("rejects selection tampering before resources or network", async () => {
    let resolves = 0;
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources: { async resolve() { resolves += 1; throw new Error(); } } });
    await expectFailure(adapter.generate({
      ...editRequest(1), selection: {
        model_id: "gpt-image-1",
        profile_id: PROFILE.profile_id,
        provider_id: PROFILE.provider_id,
      },
    }, new AbortController().signal), "CAPABILITY_UNAVAILABLE", false);
    expect(resolves).toBe(0);
    expect(http.requests).toHaveLength(0);
  });
});

describe("OpenAI Image output and failure boundaries", () => {
  it("proves a parsed but unsupported image configuration never reached transport", async () => {
    const request = { ...editRequest(), width: 1080, height: 1920 };
    const media = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(media);
    const error = await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
    expect(readOpenAiImageLocalRejection(error, request)?.reason).toBe("openai-image-request-configuration");
    expect(media.requests).toHaveLength(0);
  });

  it("proves invalid multipart content was refused before the provider HTTP call", async () => {
    const request = { ...editRequest(), prompt: "Bad carriage return\rNow refused" };
    const clock = new ManualClock();
    const executor = vi.fn(async () => { throw new Error("unexpected provider dispatch"); });
    const media = mediaBoundary.createTransport(withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: { async resolve() { throw new Error("unexpected credential read"); } },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, executor));
    const { adapter } = adapterFor(media, { clock });
    const error = await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
    expect(readOpenAiImageLocalRejection(error, request)?.reason).toBe("openai-image-request-configuration");
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([
    "provider_target_dns_rejected",
    "provider_credential_unavailable",
  ] as const)("proves %s belongs to the exact unsent image request", async reason => {
    const request = editRequest();
    const clock = new ManualClock();
    const executor = vi.fn(async () => { throw new Error("unexpected provider dispatch"); });
    const media = mediaBoundary.createTransport(withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: { async resolve() { throw new Error("local credential unavailable"); } },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: reason === "provider_target_dns_rejected" ? "127.0.0.1" : "93.184.216.34", family: 4 }],
      }),
    }, executor));
    const { adapter } = adapterFor(media, { clock });
    const error = await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
    expect(readOpenAiImageLocalRejection(error, request)).toMatchObject({
      adapter: ADAPTER, reason, phase: "configure", code: "CONFIG_INVALID", retryable: false,
      disposition: "local-unsent", task_id: TASK_ID, profile_id: PROFILE.profile_id,
      request_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(readOpenAiImageLocalRejection(error, { ...request, prompt: "different original" })).toBeUndefined();
    expect(readOpenAiImageLocalRejection(new ProviderOperationError(error.failure), request)).toBeUndefined();
    expect(executor).not.toHaveBeenCalled();
  });

  it("keeps post-dispatch image transport errors unverifiable even with a safe local diagnostic", async () => {
    const request = editRequest();
    const clock = new ManualClock();
    const executor = vi.fn(async () => {
      throw new ProviderOperationError({
        adapter: { id: "provider-core", version: "1.0.0" }, code: "CONFIG_INVALID",
        correlation_id: CORRELATION_ID, detail: "provider_credential_unavailable", phase: "configure",
        provider_id: "provider-core", retryable: false,
      });
    });
    const media = mediaBoundary.createTransport(withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: { async resolve() {
        return { async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
          const secret = new TextEncoder().encode("fixture-bearer");
          try { return await consumer(secret); }
          finally { secret.fill(0); }
        } };
      } },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, executor));
    const { adapter } = adapterFor(media, { clock });
    const error = await expectFailure(adapter.generate(request, new AbortController().signal), "CONFIG_INVALID", false);
    expect(readOpenAiImageLocalRejection(error, request)).toBeUndefined();
    expect(executor).toHaveBeenCalledOnce();
  });

  it.each([
    ["provider_endpoint_rejected", "provider_endpoint_rejected"],
    ["provider_target_dns_rejected", "provider_target_dns_rejected"],
    ["provider_proxy_dns_rejected", "provider_proxy_dns_rejected"],
    ["provider_credential_unavailable", "provider_credential_unavailable"],
    ["trace contains internal route details", "Provider operation failed"],
  ])("preserves only the approved local transport reason for %s", async (transportDetail, expectedDetail) => {
    const http = new ScriptedMediaHttp(async () => {
      throw new ProviderOperationError({
        adapter: { id: "provider-core", version: "1.0.0" }, code: "CONFIG_INVALID",
        correlation_id: CORRELATION_ID, detail: transportDetail, phase: "configure",
        provider_id: "provider-core", retryable: false,
      });
    });
    const { adapter } = adapterFor(http);
    const error = await expectFailure(adapter.generate(editRequest(), new AbortController().signal), "CONFIG_INVALID", false);
    expect(error.failure.detail).toBe(expectedDetail);
    expect(error.failure.phase).toBe(expectedDetail === "Provider operation failed" ? "connect" : "configure");
  });

  it("preserves provider-core CONFIG_INVALID semantics", async () => {
    const clock = new ManualClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const concurrencyKey = `${SNAPSHOT_ID}:${PROFILE.profile_id}:image` as const;
    await concurrency.run(
      concurrencyKey,
      2,
      { deadline_at_ms: PROFILE.limits.total_timeout_ms, signal: new AbortController().signal },
      async () => undefined,
    );
    const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), {
      clock,
      concurrency,
    });

    const error = await expectFailure(
      adapter.generate(REQUEST, new AbortController().signal),
      "CONFIG_INVALID",
      false,
    );
    expect(error.failure.phase).toBe("configure");
    expect(error.failure.correlation_id).toBe(REQUEST.correlation_id);
  });

  it("accepts the strict official ImagesResponse whitelist and ignores provider media metadata", async () => {
    const http = new ScriptedMediaHttp(reply({
      background: "opaque",
      created: 1_775_000_000,
      data: [{ b64_json: PNG_BASE64 }],
      output_format: "png",
      quality: "high",
      size: "1024x1024",
      usage: {
        input_tokens: 19,
        input_tokens_details: { image_tokens: 12, text_tokens: 7 },
        output_tokens: 31,
        output_tokens_details: { image_tokens: 29, text_tokens: 2 },
        total_tokens: 50,
      },
    }));
    const { adapter, materializerState } = adapterFor(http);

    await expect(adapter.generate(REQUEST, new AbortController().signal)).resolves.toMatchObject({
      height: MATERIALIZED.height,
      mime_type: MATERIALIZED.mime_type,
      width: MATERIALIZED.width,
    });
    expect(materializerState.calls).toEqual([{
      expected_kind: "image",
      source: { data: PNG_BASE64, kind: "base64" },
      task_id: TASK_ID,
    }]);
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

  it.each(["xhigh", "max"])("accepts a valid raster response with quality %s", async (quality) => {
    const model = { ...MODEL, model_id: "gpt-image-2.6-sunburst" };
    const profile = { ...PROFILE, models: [MODEL, model] };
    const http = new ScriptedMediaHttp(reply({
      created: 1_775_000_000,
      data: [{ b64_json: PNG_BASE64 }],
      quality,
    }));
    const { adapter } = adapterFor(http, { model, profile, protocol: binding(model) });

    await expect(adapter.generate({
      ...REQUEST,
      selection: { ...REQUEST.selection, model_id: model.model_id },
    }, new AbortController().signal)).resolves.toMatchObject({ artifact: MATERIALIZED.artifact });
  });

  it("decodes the image independent of timestamps, optional billing statistics and dimensions in the receipt", async () => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({ usage: {foo: 1}, data: [{b64_json: PNG_BASE64, width: "auto"}] })));
    const result = await adapter.generate(REQUEST, new AbortController().signal);
    expect(result.artifact).toEqual(MATERIALIZED.artifact);
  });
  it("accepts a null safety identifier without surfacing provider metadata", async () => {
    const http = new ScriptedMediaHttp(reply({
      created: 1_775_000_000,
      data: [{ b64_json: PNG_BASE64 }],
      safety_identifier: null,
    }));
    const { adapter } = adapterFor(http);

    const result = await adapter.generate(REQUEST, new AbortController().signal);
    expect(result.artifact).toEqual(MATERIALIZED.artifact);
    expect(result).not.toHaveProperty("safety_identifier");
  });

  it.each([
    ["refusal with image", { data: [{ b64_json: PNG_BASE64, refusal: "request denied" }] }],
    ["alternate content with image", { data: [{ b64_json: PNG_BASE64, text: "different content" }] }],
    ["error with image", { error: { code: "refused" }, data: [{ b64_json: PNG_BASE64 }] }],
    ["item error with image", { data: [{ error: { code: "refused" }, b64_json: PNG_BASE64 }] }],
    ["empty data", { created: 1_775_000_000, data: [] }],
    ["multiple data", { created: 1_775_000_000, data: [{ b64_json: PNG_BASE64 }, { b64_json: PNG_BASE64 }] }],
    ["URL output", { created: 1_775_000_000, data: [{ url: "https://secret.invalid/output.png" }] }],
    ["mixed base64 and URL", { created: 1_775_000_000, data: [{ b64_json: PNG_BASE64, url: "https://secret.invalid/output.png" }] }],
    ["empty base64", { created: 1_775_000_000, data: [{ b64_json: "" }] }],
    ["malformed base64", { created: 1_775_000_000, data: [{ b64_json: "not-base64" }] }],
    ["non-canonical base64", { created: 1_775_000_000, data: [{ b64_json: "AB==" }] }],
  ])("rejects %s as redacted OUTPUT_INVALID", async (_name, body) => {
    const http = new ScriptedMediaHttp(reply(body));
    const { adapter } = adapterFor(http);
    const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(error.failure.detail).toBe("Provider output was invalid");
    expect(JSON.stringify(error)).not.toContain("secret.invalid");
  });

  it.each([
    ["duplicate keys", `{"data":[{"b64_json":"${PNG_BASE64}"}],"data":[]}`],
    ["invalid UTF-8", Uint8Array.of(0xff, 0xfe)],
    ["excessive nesting", `${"[".repeat(65)}0${"]".repeat(65)}`],
  ])("rejects hostile %s JSON", async (_name, body) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(rawReply(body)));
    await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
  });

  it("rejects an oversized base64 value before materialization", async () => {
    let materializations = 0;
    const resultMaterializer: DirectMediaResultMaterializer = {
      async materialize() { materializations += 1; return MATERIALIZED; },
    };
    const oversized = "A".repeat(64 * 1024 * 1024 + 4);
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({
      created: 1_775_000_000,
      data: [{ b64_json: oversized }],
    })), {
      resultMaterializer,
    });
    await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(materializations).toBe(0);
  });

  it.each([
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %i safely", async (status, code, retryable) => {
    const { adapter } = adapterFor(new ScriptedMediaHttp(reply({ error: "sk-secret prompt paper collage" }, status)));
    const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), code, retryable);
    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain(REQUEST.prompt);
    expect(serialized).not.toContain("sk-secret");
  });

  it("maps a throwing response body getter to OUTPUT_INVALID", async () => {
    const response = { headers: {}, status: 200 } as ProviderHttpResponse;
    Object.defineProperty(response, "body", { get() { throw new Error(`secret ${PNG_BASE64}`); } });
    const { adapter } = adapterFor(new ScriptedMediaHttp(response));
    const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
    expect(JSON.stringify(error)).not.toContain(PNG_BASE64);
  });

  it("maps abort while HTTP ignores its signal without accepting late success", async () => {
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

  it("maps deadline while HTTP ignores its signal and aborts the child scope", async () => {
    const clock = new ManualClock();
    let childSignal: AbortSignal | undefined;
    const http = new ScriptedMediaHttp(async (_request, signal) => {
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

  it("aborts a stalled resolver and never sends the edit", async () => {
    const controller = new AbortController();
    let childSignal: AbortSignal | undefined;
    const resources: DirectMediaResourceResolver = {
      async resolve(_input, signal) {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedMediaHttp(imageReply());
    const { adapter } = adapterFor(http, { resources });
    const pending = adapter.generate(editRequest(1), controller.signal);
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    controller.abort();
    await expectFailure(pending, "CANCELLED", false);
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
  });

  it("preserves correlation ID when resource resolution exhausts the deadline", async () => {
    const clock = new ManualClock();
    const resources: DirectMediaResourceResolver = {
      async resolve() {
        clock.nowMs = PROFILE.limits.total_timeout_ms;
        return resolvedImage(0).resolved;
      },
    };
    const http = new ScriptedMediaHttp(imageReply());
    const request = editRequest(1);
    const { adapter } = adapterFor(http, { clock, resources });

    const error = await expectFailure(
      adapter.generate(request, new AbortController().signal),
      "TIMEOUT",
      true,
    );
    expect(error.failure.correlation_id).toBe(request.correlation_id);
    expect(http.requests).toHaveLength(0);
  });

  it("does not read hostile resolver or request getters after an early abort", async () => {
    const controller = new AbortController();
    let resolverReads = 0;
    let correlationReads = 0;
    const resources = {} as DirectMediaResourceResolver;
    Object.defineProperty(resources, "resolve", { get() { resolverReads += 1; throw new Error("must not read"); } });
    const untrusted = { ...REQUEST } as Record<string, unknown>;
    Object.defineProperty(untrusted, "correlation_id", { enumerable: true, get() {
      correlationReads += 1;
      throw new Error("must not read");
    } });
    controller.abort();
    const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), { resources });
    await expectFailure(adapter.generate(untrusted as never, controller.signal), "CANCELLED", false);
    expect(resolverReads).toBe(0);
    expect(correlationReads).toBe(0);
  });

  it("maps materializer mismatch and rejection without leaking base64", async () => {
    const badResult = { ...MATERIALIZED, task_id: "task_01j00000000000000000000001" };
    for (const resultMaterializer of [
      { materialize: async () => badResult } as never,
      { materialize: async () => { throw new Error(PNG_BASE64); } } as DirectMediaResultMaterializer,
    ]) {
      const { adapter } = adapterFor(new ScriptedMediaHttp(imageReply()), { resultMaterializer });
      const error = await expectFailure(adapter.generate(REQUEST, new AbortController().signal), "OUTPUT_INVALID", false);
      expect(JSON.stringify(error)).not.toContain(PNG_BASE64);
    }
  });
});
