import { createHash, createHmac } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";

import {
  ProviderOperationError,
  videoGenerationRequestSchema,
  type CredentialPurpose,
  type CredentialRef,
  type ModelDescriptor,
  type ProviderConfigSnapshot,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createKlingExternalTaskId,
  createKlingBindings as klingCatalog,
  createKlingRegistration,
  createProviderConfigSnapshot,
  directMediaMaterializedResultSchema,
  directMediaTaskIdentityKey,
  KlingVideoAdapter,
  klingVideoParameterValidator,
  ProviderConcurrencyRegistry,
  transitionDirectMediaTaskRecovery,
  type DirectMediaMaterializationRequest,
  type DirectMediaMaterializedResult,
  type DirectMediaResourceResolver,
  type DirectMediaResultMaterializer,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTransition,
  type KlingVideoHttpTransport,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderMediaHttpRequest,
  ProviderMediaHttpTransport,
} from "@onepix/provider-adapters/node";
import { ProviderEndpointPolicy } from "@onepix/provider-adapters/node";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
import { DirectMediaOutputDownloadPolicy } from "@onepix/resources";
import { describe, expect, it, vi } from "vitest";

import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";
import {
  withProviderMediaHttpTransportBodyObserver,
  withProviderMediaHttpTransportTestLimits,
} from "../src/internal/provider-media-http-transport-test-seam.js";
import { assertCanonicalKlingJpegBase64 } from "../src/kling/media-submission.js";
import { snapshotProviderHttpRequest } from "../src/node/http-transport.js";

const ADAPTER = { id: "kling-video", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const MODEL_VERSION = "2026-01-01";
const RESULT_URL = "https://cdn.klingai.com/results/video.mp4?signature=private";
const MIB = 1024 * 1024;
const MAX_KLING_IMAGE_BYTES = 10 * MIB;
const VALID_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABwEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAEAAQMBEgACEgADEgD/2gAMAwEAAhEDEQA/AL+AD//Z",
  "base64",
);

function structuralJpegWithScan(scan: readonly number[]): readonly number[] {
  return [
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    ...scan,
    0xff, 0xd9,
  ];
}

type KlingModelId = "kling-v2-5-turbo" | "kling-v2-6" | "kling-v3";

class TestClock implements ProviderSemaphoreClock {
  nowMs = 1_700_000_000_000;
  readonly timers = new Map<number, () => void>();
  #next = 1;

  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  fireNext(): void {
    const entry = this.timers.entries().next().value as
      | [number, () => void]
      | undefined;
    if (entry === undefined) throw new Error("Expected a timer");
    this.timers.delete(entry[0]);
    entry[1]();
  }
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, _delayMs: number): unknown {
    const handle = this.#next++;
    this.timers.set(handle, callback);
    return handle;
  }
}

class ScriptedHttp implements ProviderMediaHttpTransport {
  readonly requests: ProviderMediaHttpRequest[] = [];
  readonly scripts: Array<
    | ProviderHttpResponse
    | ((input: ProviderMediaHttpRequest, signal: AbortSignal) => Promise<ProviderHttpResponse>)
  >;

  constructor(...scripts: ScriptedHttp["scripts"]) { this.scripts = [...scripts]; }

  async request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push({
      ...input,
      ...(input.json === undefined
        ? {}
        : { json: structuredClone(input.json) }),
    });
    const script = this.scripts.shift();
    if (script === undefined) throw new Error("Unexpected HTTP request");
    return typeof script === "function" ? script(input, signal) : script;
  }
}

class MemoryStore implements DirectMediaTaskBindingStore {
  current: DirectMediaTaskRecovery | undefined;
  readonly completions: DirectMediaTaskCompletion[] = [];
  readonly events: string[] = [];

  constructor(current?: DirectMediaTaskRecovery) { this.current = current; }

  async bind(input: DirectMediaTaskBindInput): Promise<DirectMediaTaskRecovery> {
    this.events.push("bind");
    this.current = createDirectMediaTaskRecovery(input);
    return this.current;
  }

  async complete(input: DirectMediaTaskCompletion): Promise<DirectMediaTaskRecovery> {
    this.events.push("complete");
    if (this.current === undefined) throw new Error("missing");
    this.completions.push(input);
    const completed = this.current;
    this.current = undefined;
    return completed;
  }

  async require(identity: DirectMediaTaskIdentity): Promise<DirectMediaTaskRecovery> {
    this.events.push("require");
    if (
      this.current === undefined ||
      directMediaTaskIdentityKey(this.current) !== directMediaTaskIdentityKey(identity)
    ) throw new Error("missing");
    return this.current;
  }

  async transition(input: DirectMediaTaskTransition): Promise<DirectMediaTaskRecovery> {
    this.events.push(`state:${input.next_state}`);
    if (this.current === undefined) throw new Error("missing");
    this.current = transitionDirectMediaTaskRecovery(this.current, input);
    return this.current;
  }
}

class RecordingMaterializer implements DirectMediaResultMaterializer {
  readonly requests: DirectMediaMaterializationRequest[] = [];

  async materialize(
    input: DirectMediaMaterializationRequest,
    _signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    return materializedVideo(input);
  }
}

class PolicyMaterializer extends RecordingMaterializer {
  published = 0;
  constructor(
    readonly policy: DirectMediaOutputDownloadPolicy,
    readonly options: { redirect?: string; retrieval_status?: 403 } = {},
  ) { super(); }

  override async materialize(
    input: DirectMediaMaterializationRequest,
    signal: AbortSignal,
  ): Promise<DirectMediaMaterializedResult> {
    this.requests.push(input);
    if (signal.aborted || input.source.kind !== "url") throw new TypeError("denied");
    const initial = this.policy.review(input.source.url, ["93.184.216.34"]);
    if (this.options.redirect !== undefined) {
      const redirect = this.policy.canonicalizeRedirect(
        initial,
        initial,
        this.options.redirect,
      );
      this.policy.reviewRedirect(initial, redirect.normalizedUrl, ["93.184.216.35"]);
    }
    if (this.options.retrieval_status === 403) {
      throw new TypeError(`retrieval denied ${input.source.url}`);
    }
    this.published += 1;
    return materializedVideo(input);
  }
}

const mediaBoundary = createProviderMediaHttpBoundary();

describe("Kling binding catalog", () => {
  it("builds all exact Kling bindings in provider order", () => {
    const models = [model("kling-v3"), model("kling-v2-5-turbo"), model("kling-v2-6")];
    const catalog = klingCatalog({ ...profile(models[0]!), models });

    expect(Object.isFrozen(catalog)).toBe(true);
    expect(catalog.map((entry) => entry.protocol.model_id)).toEqual([
      "kling-v2-5-turbo",
      "kling-v2-6",
      "kling-v3",
    ]);
    expect(catalog.map((entry) => entry.parameters)).toEqual([
      klingVideoParameterValidator,
      klingVideoParameterValidator,
      klingVideoParameterValidator,
    ]);
    expect(catalog.map((entry) => ({
      input_roles: entry.protocol.input_roles,
      operation: entry.protocol.operation,
      output_policy: entry.protocol.output_policy,
      protocol: entry.protocol.protocol,
      submission: entry.protocol.submission,
      supports_cancel: entry.protocol.supports_cancel,
    }))).toEqual([
      { input_roles: ["first_frame"], operation: "kling-image-video", output_policy: "kling-managed", protocol: "kling-video-v2.5-turbo-task", submission: "async-task", supports_cancel: false },
      { input_roles: ["first_frame"], operation: "kling-image-video", output_policy: "kling-managed", protocol: "kling-video-v2.6-task", submission: "async-task", supports_cancel: false },
      { input_roles: ["first_frame"], operation: "kling-image-video", output_policy: "kling-managed", protocol: "kling-video-v3-external-id", submission: "async-external-id", supports_cancel: false },
    ]);
    expect(catalog.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it("rejects schema, version, modality, unknown, duplicate, adapter, and provider drift", () => {
    const exact = model("kling-v3");
    const base = profile(exact);
    const invalidProfiles: SafeProviderProfileV4[] = [
      { ...base, models: [{ ...exact, parameter_schema: {} }] },
      { ...base, models: [{ ...exact, version: "2026-01-02" }] },
      { ...base, models: [{ ...exact, input_modalities: ["text"] }] },
      { ...base, models: [{ ...exact, model_id: "kling-v4" }] },
      { ...base, models: [exact, exact] },
      { ...base, adapter: { id: "kling-other", version: "1.0.0" } },
      { ...base, provider_id: "kling-other" },
    ];

    for (const invalid of invalidProfiles) {
      expect(() => klingCatalog(invalid)).toThrow(TypeError);
    }
  });

  it("builds a disabled catalog without a credential reference", () => {
    const { credential_ref: _credentialRef, ...selectedProfile } = profile(model("kling-v2-6"));

    expect(klingCatalog({ ...selectedProfile, enabled: false })).toHaveLength(1);
  });
});

describe("Kling Video protocol", () => {
  it.each([
    ["kling-image-video", "image2video"],
    ["kling-text-video", "text2video"],
    [undefined, undefined],
  ] as const)("downloads an accepted cloud task only through the original %s endpoint", async (operation, endpoint) => {
    const selectedModel = model("kling-v3");
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const selectedSnapshot = snapshot(selectedProfile);
    const accepted = createDirectMediaTaskRecovery({
      request_digest: createHash("sha256").update(canonicalProviderJson(request(selectedModel))).digest("hex"),
      credential_ref: CREDENTIAL_REF, external_task_ref: "kling-task-1", model: selectedModel,
      ...(operation ? {operation} : {}), profile: selectedProfile, protocol: selectedBinding.protocol,
      snapshot: selectedSnapshot, task_id: TASK_ID,
    });
    const recovery = transitionDirectMediaTaskRecovery(accepted, {
      identity: accepted.identity, expected_state: "submitted", next_state: "polling",
    });
    const http = new ScriptedHttp(poll("succeed"));
    const resolver = {resolve: vi.fn(async () => { throw new Error("no input resolution"); })};
    const harness = adapterFor(selectedModel, http, {
      recovery, resources: resolver, selectedBinding, snapshot: selectedSnapshot,
    });
    const download = harness.adapter.downloadAccepted(new AbortController().signal);
    if (endpoint) {
      await expect(download).resolves.toMatchObject({kind: "video", task_id: TASK_ID});
      expect(http.requests).toMatchObject([{method: "GET", path: `/v1/videos/${endpoint}/kling-task-1`}]);
      expect(harness.materializer.requests).toHaveLength(1);
      expect(harness.store.events).toEqual(["require"]);
    } else {
      await expect(download).rejects.toThrow();
      expect(http.requests).toHaveLength(0);
    }
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it.each([
    ["empty frame and scan segments", [
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x02,
      0xff, 0xda, 0x00, 0x02,
      0xff, 0xd9,
    ]],
    ["a scan component absent from the frame", [
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01,
      0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x02, 0x00, 0x00, 0x3f, 0x00,
      0xff, 0xd9,
    ]],
    ["no entropy-coded scan data", structuralJpegWithScan([])],
    ["only a restart marker in the scan", structuralJpegWithScan([
      0xff, 0xd0,
    ])],
  ] as const)("rejects structurally invalid JPEG with %s", (_label, bytes) => {
    const encoded = Buffer.from(bytes).toString("base64");

    expect(() => assertCanonicalKlingJpegBase64(encoded)).toThrow();
  });

  it.each([
    ["an ordinary entropy byte", [0x01]],
    ["a stuffed ff entropy byte", [0xff, 0x00]],
    ["entropy surrounding restart markers", [0x01, 0xff, 0xd0, 0x02]],
  ] as const)("accepts a bounded structural scan with %s", (_label, scan) => {
    const encoded = Buffer.from(structuralJpegWithScan(scan)).toString("base64");

    expect(() => assertCanonicalKlingJpegBase64(encoded)).not.toThrow();
  });

  it("validates the characterized mode, duration, sound, aspect, and negative prompt fields", () => {
    expect(klingVideoParameterValidator.parse({})).toEqual({
      aspect_ratio: "16:9",
      duration: 5,
      mode: "pro",
      negative_prompt: "",
      sound: "on",
    });
    expect(klingVideoParameterValidator.parse({
      aspect_ratio: "9:16",
      duration: 10,
      mode: "std",
      negative_prompt: "no camera shake",
      sound: "off",
    })).toEqual({
      aspect_ratio: "9:16",
      duration: 10,
      mode: "std",
      negative_prompt: "no camera shake",
      sound: "off",
    });
    expect(() => klingVideoParameterValidator.parse({ duration: 0 })).toThrow();
    expect(() => klingVideoParameterValidator.parse({
      negative_prompt: "x".repeat(2_501),
    })).toThrow();
    expect(() => klingVideoParameterValidator.parse({ sound: "yes" })).toThrow();
    expect(() => klingVideoParameterValidator.parse({ unknown: true })).toThrow();
  });

  it("derives a stable lowercase base32 external task ID without prompt or local data", () => {
    const input = {
      correlation_id: CORRELATION_ID,
      operation: "kling-image-video" as const,
      protocol_digest: "a".repeat(64),
      task_id: TASK_ID,
    };
    const expected = independentExternalTaskId(input);

    expect(createKlingExternalTaskId(input)).toBe(expected);
    expect(createKlingExternalTaskId(input)).toMatch(/^[a-z2-7]{52}$/u);
    expect(createKlingExternalTaskId({
      ...input,
      operation: "kling-text-video",
    })).not.toBe(expected);
    expect(expected).not.toContain("prompt");
    expect(expected).not.toContain("private");
  });

  it("submits and polls the exact v3 text route before materializing one owned video", async () => {
    const selectedModel = model("kling-v3");
    const http = new ScriptedHttp(
      accepted(),
      poll("submitted"),
      poll("processing"),
      poll("succeed"),
    );
    const harness = adapterFor(selectedModel, http);
    const generation = request(selectedModel, {
      parameters: {
        aspect_ratio: "9:16",
        duration: 7,
        mode: "std",
        negative_prompt: "no camera shake",
        sound: "on",
      },
    });

    const result = await harness.adapter.generate(
      generation,
      new AbortController().signal,
    );

    const externalTaskId = createKlingExternalTaskId({
      correlation_id: CORRELATION_ID,
      operation: "kling-text-video",
      protocol_digest: harness.selectedBinding.protocol.digest,
      task_id: TASK_ID,
    });
    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/videos/text2video",
      "GET /v1/videos/text2video/kling-task-1",
      "GET /v1/videos/text2video/kling-task-1",
      "GET /v1/videos/text2video/kling-task-1",
    ]);
    expect(http.requests[0]).toMatchObject({
      credential: {
        credential_ref: CREDENTIAL_REF,
        placements: [{ kind: "kling-jwt-hs256" }],
        purpose: { provider_id: "kling" },
      },
      operation: "non-idempotent-submit",
    });
    expect(http.requests[0]!.json).toEqual({
      aspect_ratio: "9:16",
      duration: "7",
      external_task_id: externalTaskId,
      mode: "std",
      model_name: "kling-v3",
      negative_prompt: "no camera shake",
      prompt: "camera move",
      sound: "on",
    });
    expect(harness.store.events).toEqual([
      "bind",
      "state:polling",
      "complete",
    ]);
    expect(harness.materializer.requests).toEqual([{
      expected_kind: "video",
      source: { kind: "url", url: RESULT_URL },
      task_id: TASK_ID,
    }]);
    expect(result).toMatchObject({
      adapter: ADAPTER,
      duration_seconds: 5,
      height: 1080,
      mime_type: "video/mp4",
      task_id: TASK_ID,
      width: 1920,
    });
  });

  it("uses the image route with one task-owned bare JPEG Base64 value", async () => {
    const selectedModel = model("kling-v3");
    const http = new ScriptedHttp(accepted(), poll("succeed"));
    const resolver = resources();
    const harness = adapterFor(selectedModel, http, { resources: resolver });

    await harness.adapter.generate(request(selectedModel, {
      inputs: [firstFrame()],
      parameters: {
        aspect_ratio: "16:9",
        duration: 5,
        mode: "pro",
        negative_prompt: "",
        sound: "off",
      },
    }), new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/videos/image2video",
      "GET /v1/videos/image2video/kling-task-1",
    ]);
    expect(http.requests[0]!.json).toMatchObject({
      duration: "5",
      image: jpegBase64(VALID_JPEG.byteLength),
      mode: "pro",
      model_name: "kling-v3",
      prompt: "camera move",
      sound: "off",
    });
    expect(http.requests[0]).toHaveProperty("klingMediaSubmission", expect.any(Object));
    expect((http.requests[0]!.json as { image: string }).image).not.toMatch(/^data:/u);
    expect(http.requests[0]!.json).not.toHaveProperty("aspect_ratio");
    expect(resolver.resolve).toHaveBeenCalledTimes(1);
  });

  it("runs the adapter through real media transport with request-scoped signed JWTs", async () => {
    const selectedModel = model("kling-v3");
    const clock = new TestClock();
    const envelope = JSON.stringify({
      access_key: "fixture-access",
      kind: "kling-access-secret",
      schema_version: 1,
      secret_key: "fixture-secret",
    });
    let leaseCalls = 0;
    let lookupCalls = 0;
    const authorizations: string[] = [];
    const bodies: string[] = [];
    const urls: string[] = [];
    const responses = [accepted(), poll("succeed")];
    const options = withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: {
        async resolve(_reference: CredentialRef, purpose: CredentialPurpose) {
          expect(purpose.provider_id).toBe("kling");
          leaseCalls += 1;
          return {
            async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
              const bytes = new TextEncoder().encode(envelope);
              try { return await consumer(bytes); }
              finally {
                expect([...bytes]).toEqual(new Array(bytes.byteLength).fill(0));
                bytes.fill(0);
              }
            },
          };
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => {
          lookupCalls += 1;
          return [{ address: "93.184.216.34", family: 4 as const }];
        },
      }),
    }, async (url, requestOptions) => {
      urls.push(String(url));
      const candidate = requestOptions as {
        readonly body?: AsyncIterable<Uint8Array> | Uint8Array;
        readonly headers?: Readonly<Record<string, string>>;
      };
      authorizations.push(candidate.headers?.authorization ?? "");
      bodies.push(new TextDecoder().decode(await consumeTransportBody(candidate.body)));
      const response = responses.shift();
      if (response === undefined) throw new Error("unexpected request");
      return {
        body: (async function* () { yield response.body; })(),
        headers: response.headers,
        statusCode: response.status,
      } as never;
    });
    const transport = mediaBoundary.createTransport(options);
    let capturedInput: ProviderMediaHttpRequest | undefined;
    let controlSnapshot = "not-called";
    let snapshotWithoutCredential = "not-called";
    let snapshotWithoutJson = "not-called";
    const observedTransport: KlingVideoHttpTransport = {
      request(input, signal) {
        if (capturedInput === undefined) {
          capturedInput = input;
          controlSnapshot = (() => {
            try {
              snapshotProviderHttpRequest(input);
              return "ok";
            } catch (error) {
              return error instanceof ProviderOperationError ? error.failure.code : "unknown";
            }
          })();
          const { credential: _credential, ...withoutCredential } = input;
          snapshotWithoutCredential = snapshotOutcome(withoutCredential);
          const { json: _json, ...withoutJson } = input;
          snapshotWithoutJson = snapshotOutcome(withoutJson);
        }
        return transport.request(input, signal);
      },
    };
    const harness = adapterFor(selectedModel, observedTransport, { clock });

    const transportOutcome = await harness.adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    ).then(() => "ok", (error: unknown) =>
      error instanceof ProviderOperationError ? error.failure.code : error
    );
    expect({
      bodies,
      capturedInput,
      controlSnapshot,
      leaseCalls,
      lookupCalls,
      snapshotWithoutCredential,
      snapshotWithoutJson,
      transportOutcome,
      urls,
    }).toEqual({
      bodies: [expect.any(String), ""],
      capturedInput: expect.any(Object),
      controlSnapshot: "CONFIG_INVALID",
      leaseCalls: 2,
      lookupCalls: 2,
      snapshotWithoutCredential: "CONFIG_INVALID",
      snapshotWithoutJson: "ok",
      transportOutcome: "ok",
      urls: [
        "https://api-beijing.klingai.com/v1/videos/image2video",
        "https://api-beijing.klingai.com/v1/videos/image2video/kling-task-1",
      ],
    });

    expect(urls).toEqual([
      "https://api-beijing.klingai.com/v1/videos/image2video",
      "https://api-beijing.klingai.com/v1/videos/image2video/kling-task-1",
    ]);
    expect(leaseCalls).toBe(2);
    expect(authorizations).toHaveLength(2);
    for (const authorization of authorizations) {
      expect(authorization).toMatch(/^Bearer [^.]+\.[^.]+\.[^.]+$/u);
      const [header, payload, signature] = authorization.slice(7).split(".");
      expect(JSON.parse(Buffer.from(header!, "base64url").toString("utf8")))
        .toEqual({ alg: "HS256", typ: "JWT" });
      expect(JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")))
        .toEqual({
          exp: 1_700_001_800,
          iat: 1_700_000_000,
          iss: "fixture-access",
          nbf: 1_699_999_995,
        });
      expect(signature).toBe(createHmac("sha256", "fixture-secret")
        .update(`${header}.${payload}`)
        .digest("base64url"));
    }
    const submit = JSON.parse(bodies[0]!) as { image: string };
    expect(submit.image).toBe(jpegBase64(VALID_JPEG.byteLength));
    expect(submit.image).not.toMatch(/^data:/u);
    expect(JSON.stringify({ bodies, urls })).not.toContain("fixture-secret");
  });

  it("does not let absent, forged, copied, proxied, or mismatched grants bypass StrictJson", async () => {
    const selectedModel = model("kling-v3");
    const scripted = new ScriptedHttp(accepted(), poll("succeed"));
    await adapterFor(selectedModel, scripted).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    );
    const captured = scripted.requests[0]! as ProviderMediaHttpRequest & {
      readonly klingMediaSubmission: object;
    };
    expect(captured.klingMediaSubmission).toEqual(expect.any(Object));
    const largeImage = jpegBase64(MIB + 1);
    const authorized = {
      ...captured,
      json: { ...captured.json, image: largeImage },
    };
    const credential = captured.credential!;
    const copiedGrant = { ...captured.klingMediaSubmission };
    const descriptorCopy = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(captured.klingMediaSubmission),
    );
    const proxiedGrant = new Proxy(captured.klingMediaSubmission, {});
    const { klingMediaSubmission: _absent, ...withoutGrant } = authorized;
    const cases: Array<readonly [string, unknown]> = [
      ["absent grant", withoutGrant],
      ["forged grant", { ...authorized, klingMediaSubmission: {} }],
      ["copied grant", { ...authorized, klingMediaSubmission: copiedGrant }],
      ["descriptor-copied grant", {
        ...authorized,
        klingMediaSubmission: descriptorCopy,
      }],
      ["proxied grant", { ...authorized, klingMediaSubmission: proxiedGrant }],
      ["wrong provider", {
        ...authorized,
        credential: {
          ...credential,
          purpose: { ...credential.purpose, provider_id: "other-provider" },
        },
      }],
      ["wrong origin", { ...authorized, origin: "https://provider.example" }],
      ["wrong path", { ...authorized, path: "/v1/videos/text2video" }],
      ["wrong credential", {
        ...authorized,
        credential: {
          ...credential,
          credential_ref: "credential_01j00000000000000000000001",
        },
      }],
      ["wrong credential profile", {
        ...authorized,
        credential: {
          ...credential,
          purpose: {
            ...credential.purpose,
            profile_id: "provider_profile_01j00000000000000000000001",
          },
        },
      }],
      ["wrong model", {
        ...authorized,
        json: { ...authorized.json, model_name: "kling-v2-6" },
      }],
      ["noncanonical base64", {
        ...authorized,
        json: { ...authorized.json, image: "/9j/2R==" },
      }],
      ["non-JPEG base64", {
        ...authorized,
        json: { ...authorized.json, image: "iVBORw==" },
      }],
      ["marker-wrapped garbage", {
        ...authorized,
        json: {
          ...authorized.json,
          image: Buffer.from([0xff, 0xd8, 0, 0, 0xff, 0xd9]).toString("base64"),
        },
      }],
    ];
    let grantGetterCalls = 0;
    const grantGetter = { ...authorized } as Record<string, unknown>;
    Object.defineProperty(grantGetter, "klingMediaSubmission", {
      enumerable: true,
      get() {
        grantGetterCalls += 1;
        return captured.klingMediaSubmission;
      },
    });
    cases.push(["grant getter", grantGetter]);

    let executorCalls = 0;
    let leaseCalls = 0;
    let lookupCalls = 0;
    const transport = mediaBoundary.createTransport(withProviderHttpTransportRequestExecutor({
      clock: new TestClock(),
      credentialResolver: {
        async resolve() {
          leaseCalls += 1;
          throw new Error("credential resolution was not expected");
        },
      },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => {
          lookupCalls += 1;
          return [{ address: "93.184.216.34", family: 4 as const }];
        },
      }),
    }, async () => {
      executorCalls += 1;
      return accepted() as never;
    }));

    for (const [_label, candidate] of cases) {
      await expect(transport.request(
        candidate as ProviderMediaHttpRequest,
        new AbortController().signal,
      )).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect({ executorCalls, grantGetterCalls, leaseCalls, lookupCalls }).toEqual({
      executorCalls: 0,
      grantGetterCalls: 0,
      leaseCalls: 0,
      lookupCalls: 0,
    });
  });

  it.each([
    ["over one MiB", MIB + 1],
    ["the ten MiB boundary", MAX_KLING_IMAGE_BYTES],
  ] as const)("submits a valid JPEG at %s only through the authorized Kling channel", async (
    _label,
    byteLength,
  ) => {
    const selectedModel = model("kling-v3");
    const clock = new TestClock();
    const resolved = sizedJpegResource(byteLength);
    const wireBodies: Uint8Array[] = [];
    const ownedBodies: Uint8Array[] = [];
    const responses = [accepted(), poll("succeed")];
    let transportOptions = withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: klingCredentialResolver(),
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
      }),
    }, async (_url, requestOptions) => {
      const body = await consumeTransportBody((requestOptions as {
        readonly body?: AsyncIterable<Uint8Array> | Uint8Array;
      }).body);
      wireBodies.push(body.slice());
      const response = responses.shift();
      if (response === undefined) throw new Error("unexpected request");
      return {
        body: (async function* () { yield response.body; })(),
        headers: response.headers,
        statusCode: response.status,
      } as never;
    });
    transportOptions = withProviderMediaHttpTransportBodyObserver(
      transportOptions,
      (body) => ownedBodies.push(body),
    );
    const transport = mediaBoundary.createTransport(transportOptions);
    const harness = adapterFor(selectedModel, transport, {
      clock,
      resources: resolved.resolver,
    });

    await harness.adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    );

    const submit = JSON.parse(new TextDecoder().decode(wireBodies[0])) as { image: string };
    expect(wireBodies[0]!.byteLength).toBeGreaterThan(MIB);
    expect(decodedBase64ByteLength(submit.image)).toBe(byteLength);
    expect(jpegEdges(submit.image)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(resolved.state()).toEqual({ opens: 1 });
    expect(ownedBodies).toHaveLength(1);
    expect(ownedBodies[0]!.every((byte) => byte === 0)).toBe(true);
  }, 60_000);

  it("rejects the decoded Kling JPEG overflow before opening its grant", async () => {
    const selectedModel = model("kling-v3");
    const resolved = sizedJpegResource(MAX_KLING_IMAGE_BYTES + 1, false);
    const http = new ScriptedHttp();

    await failure(adapterFor(selectedModel, http, {
      resources: resolved.resolver,
    }).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    ), "CONFIG_INVALID");

    expect(resolved.state()).toEqual({ opens: 0 });
    expect(http.requests).toHaveLength(0);
  });

  it("rejects authorized encoded overflow before allocating an encoded body", async () => {
    const selectedModel = model("kling-v3");
    const clock = new TestClock();
    const resolved = sizedJpegResource(VALID_JPEG.byteLength);
    const observedBodies: Uint8Array[] = [];
    let executorCalls = 0;
    let transportOptions = withProviderHttpTransportRequestExecutor({
      clock,
      credentialResolver: klingCredentialResolver(),
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
      }),
    }, async () => {
      executorCalls += 1;
      return accepted() as never;
    });
    transportOptions = withProviderMediaHttpTransportTestLimits(transportOptions, {
      max_data_url_decoded_bytes: MAX_KLING_IMAGE_BYTES,
      max_json_body_bytes: 64,
    });
    transportOptions = withProviderMediaHttpTransportBodyObserver(
      transportOptions,
      (body) => observedBodies.push(body),
    );
    const transport = mediaBoundary.createTransport(transportOptions);
    let hasSubmissionGrant = false;
    const observedTransport: KlingVideoHttpTransport = {
      request(input, signal) {
        hasSubmissionGrant = Object.getOwnPropertyDescriptor(
          input,
          "klingMediaSubmission",
        )?.value !== undefined;
        return transport.request(input, signal);
      },
    };

    await failure(adapterFor(selectedModel, observedTransport, {
      clock,
      resources: resolved.resolver,
    }).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    ), "CONFIG_INVALID");

    expect({ executorCalls, hasSubmissionGrant, observedBodies }).toEqual({
      executorCalls: 0,
      hasSubmissionGrant: true,
      observedBodies: [],
    });
  });

  it("rejects non-JPEG image input before submission", async () => {
    const selectedModel = model("kling-v3");
    const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    const png: DirectMediaResourceResolver = {
      async resolve() {
        return {
          content_type: "image/png",
          filename: "frame.png",
          grant: mediaBoundary.grantIssuer.issue({
            byte_length: bytes.byteLength,
            content_type: "image/png",
            filename: "frame.png",
            kind: "image",
            async *open() { yield bytes; },
          }),
          size: bytes.byteLength,
        };
      },
    };
    const http = new ScriptedHttp();

    await failure(adapterFor(selectedModel, http, { resources: png }).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    ), "CONFIG_INVALID");

    expect(http.requests).toHaveLength(0);
  });

  it("rejects forged JPEG metadata when the resolved bytes are not JPEG", async () => {
    const selectedModel = model("kling-v3");
    const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    const forged: DirectMediaResourceResolver = {
      async resolve() {
        return {
          content_type: "image/jpeg",
          filename: "frame.jpg",
          grant: mediaBoundary.grantIssuer.issue({
            byte_length: bytes.byteLength,
            content_type: "image/jpeg",
            filename: "frame.jpg",
            kind: "image",
            async *open() { yield bytes; },
          }),
          size: bytes.byteLength,
        };
      },
    };
    const http = new ScriptedHttp();

    await failure(adapterFor(selectedModel, http, { resources: forged }).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    ), "CONFIG_INVALID");

    expect(http.requests).toHaveLength(0);
  });

  it.each([
    ["kling-v3", 1, "on", "pro", "3", "pro", "on"],
    ["kling-v2-6", 9, "on", "std", "10", "pro", "on"],
    ["kling-v2-5-turbo", 9, "on", "std", "10", "std", undefined],
  ] as const)(
    "applies exact model duration, mode, and sound rules for %s",
    async (modelId, duration, sound, mode, expectedDuration, expectedMode, expectedSound) => {
      const selectedModel = model(modelId);
      const http = new ScriptedHttp(accepted(), poll("succeed"));
      const { adapter } = adapterFor(selectedModel, http);

      await adapter.generate(request(selectedModel, {
        parameters: {
          aspect_ratio: "9:16",
          duration,
          mode,
          negative_prompt: "",
          sound,
        },
      }), new AbortController().signal);

      expect(http.requests[0]!.json).toMatchObject({
        aspect_ratio: "9:16",
        duration: expectedDuration,
        mode: expectedMode,
        model_name: modelId,
      });
      if (expectedSound === undefined) {
        expect(http.requests[0]!.json).not.toHaveProperty("sound");
      } else {
        expect(http.requests[0]!.json).toHaveProperty("sound", expectedSound);
      }
    },
  );

  it.each([
    ["kling-v2-6", 8, "10"],
    ["kling-v2-5-turbo", 5.01, "10"],
    ["kling-v3", 7.2, "8"],
  ] as const)("requests a supported duration for an authored %s cut", async (modelId, minimum, duration) => {
    const selectedModel = model(modelId);
    const http = new ScriptedHttp(accepted(), poll("succeed"));
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, { minimum_duration_seconds: minimum }), new AbortController().signal);

    expect(http.requests[0]!.json).toHaveProperty("duration", duration);
  });

  it.each([
    ["kling-v3", 720, 1280, "9:16", "std", "on"],
    ["kling-v2-6", 720, 1280, "9:16", "std", "off"],
    ["kling-v2-5-turbo", 1080, 1920, "9:16", "pro", undefined],
  ] as const)("derives ratio and mode for a %s portrait canvas", async (modelId, width, height, aspect_ratio, mode, sound) => {
    const selectedModel = model(modelId);
    const http = new ScriptedHttp(accepted(), poll("succeed"));
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, { width, height }), new AbortController().signal);

    expect(http.requests[0]!.json).toMatchObject({ aspect_ratio, mode });
    expect(http.requests[0]!.json?.sound).toBe(sound);
  });

  it("keeps image-to-video aspect implicit and selects mode for the requested canvas", async () => {
    const selectedModel = model("kling-v3");
    const http = new ScriptedHttp(accepted(), poll("succeed"));
    const { adapter } = adapterFor(selectedModel, http);

    await adapter.generate(request(selectedModel, {
      height: 1280,
      inputs: [firstFrame()],
      width: 720,
    }), new AbortController().signal);

    expect(http.requests[0]).toMatchObject({ path: "/v1/videos/image2video", json: { mode: "std" } });
    expect(http.requests[0]!.json).not.toHaveProperty("aspect_ratio");
  });

  it.each([
    ["kling-v2-6", { minimum_duration_seconds: 10.01 }],
    ["kling-v3", { minimum_duration_seconds: 15.01 }],
    ["kling-v2-5-turbo", { minimum_duration_seconds: 6, parameters: { duration: 5 } }],
    ["kling-v2-6", { width: 720, height: 1280, parameters: { sound: "on" } }],
  ] as const)("rejects incompatible %s requirements before POST (%j)", async (modelId, overrides) => {
    const selectedModel = model(modelId);
    const http = new ScriptedHttp();
    const { adapter } = adapterFor(selectedModel, http);

    await failure(adapter.generate(request(selectedModel, overrides), new AbortController().signal), "CONFIG_INVALID");

    expect(http.requests).toHaveLength(0);
  });

  it("reconciles one ambiguous v3 submission by exact external ID without resubmitting", async () => {
    const selectedModel = model("kling-v3");
    const clock = new TestClock();
    const urls: string[] = [];
    const responses = [reconcile("kling-task-1"), poll("succeed")];
    let calls = 0;
    const transport = mediaBoundary.createTransport(
      withProviderHttpTransportRequestExecutor({
        clock,
        credentialResolver: klingCredentialResolver(),
        endpointPolicy: new ProviderEndpointPolicy({
          lookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
        }),
      }, async (url) => {
        urls.push(String(url));
        calls += 1;
        if (calls === 1) throw new TypeError("ambiguous transport failure");
        const response = responses.shift();
        if (response === undefined) throw new Error("unexpected request");
        return {
          body: (async function* () { yield response.body; })(),
          headers: response.headers,
          statusCode: response.status,
        } as never;
      }),
    );
    const harness = adapterFor(selectedModel, transport, { clock });

    await harness.adapter.generate(
      request(selectedModel),
      new AbortController().signal,
    );

    const externalTaskId = createKlingExternalTaskId({
      correlation_id: CORRELATION_ID,
      operation: "kling-text-video",
      protocol_digest: harness.selectedBinding.protocol.digest,
      task_id: TASK_ID,
    });
    expect(urls).toEqual([
      "https://api-beijing.klingai.com/v1/videos/text2video",
      `https://api-beijing.klingai.com/v1/videos/text2video?external_task_id=${externalTaskId}`,
      "https://api-beijing.klingai.com/v1/videos/text2video/kling-task-1",
    ]);
    expect(calls).toBe(3);
  });

  it("returns SUBMISSION_UNKNOWN for ambiguous legacy submissions without reconciliation", async () => {
    const selectedModel = model("kling-v2-6");
    const http = new ScriptedHttp(
      async () => { throw new TypeError("ambiguous transport failure"); },
    );
    const harness = adapterFor(selectedModel, http);

    const error = await failure(
      harness.adapter.generate(request(selectedModel), new AbortController().signal),
      "SUBMISSION_UNKNOWN",
    );

    expect(http.requests).toHaveLength(1);
    expect(JSON.stringify(error)).not.toMatch(/camera move|ambiguous transport|private/u);
  });

  it.each([{}, { minimum_duration_seconds: 15.01 }])("recovers an accepted task without resolving input or submitting again (%j)", async (overrides) => {
    const selectedModel = model("kling-v3");
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const selectedSnapshot = snapshot(selectedProfile);
    const generation = request(selectedModel, { inputs: [firstFrame()], ...overrides });
    const recovery = createDirectMediaTaskRecovery({
      request_digest: createHash("sha256").update(canonicalProviderJson(generation)).digest("hex"),
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "kling-task-1",
      model: selectedModel,
      operation: "kling-image-video",
      profile: selectedProfile,
      protocol: selectedBinding.protocol,
      snapshot: selectedSnapshot,
      task_id: TASK_ID,
    });
    const store = new MemoryStore(recovery);
    const resolver = { resolve: vi.fn(async () => { throw new Error("must not resolve"); }) };
    const http = new ScriptedHttp(poll("succeed"));
    const harness = adapterFor(selectedModel, http, {
      recovery,
      resources: resolver,
      selectedBinding,
      snapshot: selectedSnapshot,
      store,
    });

    await harness.adapter.generate(generation, new AbortController().signal);

    expect(http.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /v1/videos/image2video/kling-task-1",
    ]);
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(store.events).toEqual(["require", "state:polling", "complete"]);
  });

  it("rejects a mismatched recovery operation before store, resource, or HTTP I/O", async () => {
    const selectedModel = model("kling-v3");
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const selectedSnapshot = snapshot(selectedProfile);
    const recovery = createDirectMediaTaskRecovery({
      credential_ref: CREDENTIAL_REF,
      external_task_ref: "kling-task-1",
      model: selectedModel,
      operation: "kling-text-video",
      profile: selectedProfile,
      protocol: selectedBinding.protocol,
      snapshot: selectedSnapshot,
      task_id: TASK_ID,
    });
    const store = new MemoryStore(recovery);
    const resolver = resources();
    const http = new ScriptedHttp();
    const harness = adapterFor(selectedModel, http, {
      recovery,
      resources: resolver,
      selectedBinding,
      snapshot: selectedSnapshot,
      store,
    });

    await failure(harness.adapter.generate(request(selectedModel, {
      inputs: [firstFrame()],
    }), new AbortController().signal), "CONFIG_INVALID");

    expect(store.events).toEqual([]);
    expect(resolver.resolve).not.toHaveBeenCalled();
    expect(http.requests).toEqual([]);
  });

  it("releases the bare image submit body before polling settles", async () => {
    const selectedModel = model("kling-v3");
    let submittedJson: Record<string, unknown> | undefined;
    let releasePoll!: () => void;
    let markPollStarted!: () => void;
    const pollStarted = new Promise<void>((resolve) => { markPollStarted = resolve; });
    const pollGate = new Promise<void>((resolve) => { releasePoll = resolve; });
    const transport: KlingVideoHttpTransport = {
      async request(input) {
        if (input.method === "POST") {
          submittedJson = input.json as Record<string, unknown>;
          return accepted();
        }
        markPollStarted();
        await pollGate;
        return poll("succeed");
      },
    };
    const generation = adapterFor(selectedModel, transport).adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    );

    await pollStarted;
    try {
      expect(submittedJson?.image).toBe("");
    } finally {
      releasePoll();
      await generation;
    }
  });

  it("detaches local cancellation without claiming a remote cancel endpoint", async () => {
    const selectedModel = model("kling-v3");
    const abort = new AbortController();
    const http = new ScriptedHttp(
      accepted(),
      async () => {
        abort.abort();
        return poll("submitted");
      },
    );
    const harness = adapterFor(selectedModel, http);

    await failure(harness.adapter.generate(request(selectedModel), abort.signal), "CANCELLED");

    expect(http.requests).toHaveLength(2);
    expect(http.requests.some(({ method }) => method === "DELETE")).toBe(false);
    expect(harness.store.events).toContain("state:detached");
    expect(harness.store.current?.state).toBe("detached");
  });

  it("marks cancellation unsafe after processing starts and still never calls remote cancel", async () => {
    const selectedModel = model("kling-v3");
    const abort = new AbortController();
    const http = new ScriptedHttp(
      accepted(),
      async () => {
        abort.abort();
        return poll("processing");
      },
    );
    const harness = adapterFor(selectedModel, http);

    await failure(
      harness.adapter.generate(request(selectedModel), abort.signal),
      "CANCEL_UNSAFE",
    );

    expect(http.requests).toHaveLength(2);
    expect(http.requests.some(({ method }) => method === "DELETE")).toBe(false);
    expect(harness.store.current?.state).toBe("detached");
  });

  it("stops abort and deadline expiry before submit or binding", async () => {
    const selectedModel = model("kling-v3");
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const initialHttp = new ScriptedHttp();
    await failure(
      adapterFor(selectedModel, initialHttp).adapter.generate(
        request(selectedModel),
        alreadyAborted.signal,
      ),
      "CANCELLED",
    );
    expect(initialHttp.requests).toHaveLength(0);

    const clock = new TestClock();
    let childSignal: AbortSignal | undefined;
    const stalled: DirectMediaResourceResolver = {
      async resolve(_input, signal) {
        childSignal = signal;
        return new Promise(() => undefined);
      },
    };
    const http = new ScriptedHttp();
    const store = new MemoryStore();
    const harness = adapterFor(selectedModel, http, {
      clock,
      resources: stalled,
      store,
    });
    const pending = harness.adapter.generate(
      request(selectedModel, { inputs: [firstFrame()] }),
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    clock.fireNext();

    await failure(pending, "TIMEOUT");
    expect(childSignal?.aborted).toBe(true);
    expect(http.requests).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });

  it("fails closed on malformed status, task failure, and task ownership violations", async () => {
    const selectedModel = model("kling-v3");
    await failure(
      adapterFor(selectedModel, new ScriptedHttp(
        accepted(),
        reply({ code: 0, data: { task_status: "unknown" } }),
      )).adapter.generate(request(selectedModel), new AbortController().signal),
      "OUTPUT_INVALID",
    );
    await failure(
      adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("failed")))
        .adapter.generate(request(selectedModel), new AbortController().signal),
      "UPSTREAM_REJECTED",
    );
    const wrongTask = firstFrame();
    const invalid = {
      ...request(selectedModel),
      inputs: [{
        ...wrongTask,
        resource: {
          ...wrongTask.resource,
          task_id: "task_01j00000000000000000000999",
        },
      }],
    };
    const http = new ScriptedHttp();
    await failure(
      adapterFor(selectedModel, http).adapter.generate(invalid as never, new AbortController().signal),
      "CONFIG_INVALID",
    );
    expect(http.requests).toHaveLength(0);
  });

  it("materializes only the first validated video when Kling returns several", async () => {
    const selectedModel = model("kling-v3");
    const first = RESULT_URL;
    const second = "https://cdn.klingai.com/results/second.mp4?signature=private";
    const http = new ScriptedHttp(accepted(), reply({
      code: 0,
      data: {
        task_result: { videos: [{ url: first, duration: 5 }, { url: second }] },
        model_name: "runtime-kling-19",
        usage: { units: 4 },
        task_status: "succeed",
      },
    }));
    const harness = adapterFor(selectedModel, http);

    const result = await harness.adapter.generate(request(selectedModel), new AbortController().signal);
    expect(result.reported_model_id).toBe("runtime-kling-19");

    expect(harness.materializer.requests).toHaveLength(1);
    expect(harness.materializer.requests[0]!.source).toEqual({
      kind: "url",
      url: first,
    });
  });

  it("applies kling-managed output policy before publishing redirects or expired URLs", async () => {
    const selectedModel = model("kling-v3");
    const selectedBinding = binding(selectedModel);
    const selectedProfile = profile(selectedModel);
    const policy = new DirectMediaOutputDownloadPolicy({
      endpoint_origin: selectedProfile.endpoint.kind === "https"
        ? selectedProfile.endpoint.origin
        : "https://api-beijing.klingai.com",
      policy_id: selectedBinding.protocol.output_policy,
      result_origins: selectedProfile.result_origins,
    });
    const acceptedMaterializer = new PolicyMaterializer(policy);
    await adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("succeed")), {
      materializer: acceptedMaterializer,
      selectedBinding,
    }).adapter.generate(request(selectedModel), new AbortController().signal);
    expect(acceptedMaterializer.published).toBe(1);

    const redirecting = new PolicyMaterializer(policy, {
      redirect: "https://evil.invalid/video.mp4",
    });
    const redirectError = await failure(
      adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("succeed")), {
        materializer: redirecting,
        selectedBinding,
      }).adapter.generate(request(selectedModel), new AbortController().signal),
      "UPSTREAM_UNAVAILABLE",
    );
    expect(redirecting.published).toBe(0);
    expect(JSON.stringify(redirectError)).not.toContain(RESULT_URL);

    const expired = new PolicyMaterializer(policy, { retrieval_status: 403 });
    await failure(
      adapterFor(selectedModel, new ScriptedHttp(accepted(), poll("succeed")), {
        materializer: expired,
        selectedBinding,
      }).adapter.generate(request(selectedModel), new AbortController().signal),
      "UPSTREAM_UNAVAILABLE",
    );
    expect(expired.published).toBe(0);
  });

  it("pins the registry to exact Kling identities and rejects tampered bindings", () => {
    const selectedModel = model("kling-v3");
    const selectedProfile = profile(selectedModel);
    const selectedBinding = binding(selectedModel);
    const http = new ScriptedHttp();
    const dependencies = adapterDependencies(selectedModel, http, {
      selectedBinding,
      snapshot: snapshot(selectedProfile),
    });
    const registration = createKlingRegistration(
      selectedProfile,
      [selectedBinding],
      dependencies,
    );

    expect(registration.connection).toEqual({ mode: "local-validation" });
    expect(registration.descriptor).toMatchObject({
      adapter: ADAPTER,
      capabilities: ["video"],
      provider_id: "kling",
    });
    expect(Object.isFrozen(registration.directMediaBindings)).toBe(true);
    expect(() => createKlingRegistration(selectedProfile, [{
      ...selectedBinding,
      protocol: { ...selectedBinding.protocol, digest: "0".repeat(64) },
    }] as never, dependencies)).toThrow();
    expect(() => createKlingRegistration({
      ...selectedProfile,
      credential_kind: "bearer",
    }, [selectedBinding], dependencies)).toThrow();

    const alternateParameters = createDirectMediaParameterValidator({
      aspect_ratio: {
        default: "16:9",
        kind: "enum",
        values: ["16:9", "9:16", "1:1", "4:3"],
      },
      duration: { default: 5, kind: "integer", maximum: 15, minimum: 1 },
      mode: { default: "pro", kind: "enum", values: ["std", "pro"] },
      negative_prompt: {
        default: "",
        kind: "string",
        maximum_length: 2_500,
        minimum_length: 0,
      },
      sound: { default: "on", kind: "enum", values: ["on", "off"] },
    });
    const alternateModel = {
      ...selectedModel,
      parameter_schema: alternateParameters.parameter_schema,
    };
    const alternateBinding = createDirectMediaModelBinding({
      model: alternateModel,
      parameters: alternateParameters,
      profile_id: PROFILE_ID,
      protocol: selectedBinding.protocol,
    });
    const alternateProfile = profile(alternateModel);
    const alternateDependencies = adapterDependencies(alternateModel, http, {
      selectedBinding: alternateBinding,
      snapshot: snapshot(alternateProfile),
    });
    expect(() => createKlingRegistration(
      alternateProfile,
      [alternateBinding],
      alternateDependencies,
    )).toThrow();
    expect(() => new KlingVideoAdapter(
      alternateProfile,
      alternateModel,
      alternateBinding,
      alternateDependencies,
    )).toThrow();

    const { digest: _digest, ...protocolBody } = selectedBinding.protocol;
    const wrongVersionBinding = createDirectMediaModelBinding({
      model: selectedModel,
      parameters: klingVideoParameterValidator,
      profile_id: PROFILE_ID,
      protocol: createDirectMediaProtocolBinding({
        ...protocolBody,
        version: "1.0.1",
      }),
    });
    expect(() => createKlingRegistration(
      selectedProfile,
      [wrongVersionBinding],
      dependencies,
    )).toThrow();
  });
});

function model(modelId: KlingModelId): ModelDescriptor {
  return {
    adapter: ADAPTER,
    capabilities: ["video"],
    input_modalities: ["text", "image"],
    model_id: modelId,
    output_modalities: ["video"],
    parameter_schema: klingVideoParameterValidator.parameter_schema,
    provider_id: "kling",
    verified: true,
    version: MODEL_VERSION,
  };
}

function profile(selectedModel: ModelDescriptor): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "kling",
    config: {},
    credential_kind: "kling-access-secret",
    credential_ref: CREDENTIAL_REF,
    display_name: "Kling Video",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://api-beijing.klingai.com",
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
    models: [selectedModel],
    profile_id: PROFILE_ID,
    provider_id: "kling",
    result_origins: ["https://cdn.klingai.com"],
    template_id: "kling-video",
    template_version: 1,
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      video: {
        model_id: selectedProfile.models[0]!.model_id,
        profile_id: selectedProfile.profile_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 15,
    agent_defaults: {},
    schema_version: 6,
  });
}

function binding(selectedModel: ModelDescriptor) {
  const externalId = selectedModel.model_id === "kling-v3";
  return createDirectMediaModelBinding({
    model: selectedModel,
    parameters: klingVideoParameterValidator,
    profile_id: PROFILE_ID,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "video",
      input_roles: ["first_frame"],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: "kling-image-video",
      output_policy: "kling-managed",
      protocol: externalId
        ? "kling-video-v3-external-id"
        : selectedModel.model_id === "kling-v2-6"
          ? "kling-video-v2.6-task"
          : "kling-video-v2.5-turbo-task",
      provider_id: selectedModel.provider_id,
      submission: externalId ? "async-external-id" : "async-task",
      supports_cancel: false,
      version: "1.0.0",
    }),
  });
}

function request(selectedModel: ModelDescriptor, overrides: Record<string, unknown> = {}) {
  return videoGenerationRequestSchema.parse({
    correlation_id: CORRELATION_ID,
    height: 1080,
    inputs: [],
    parameters: {},
    prompt: "camera move",
    selection: {
      model_id: selectedModel.model_id,
      profile_id: PROFILE_ID,
      provider_id: selectedModel.provider_id,
    },
    task_id: TASK_ID,
    width: 1920,
    ...overrides,
  });
}

function firstFrame() {
  return {
    kind: "first_frame" as const,
    resource: {
      digest: "b".repeat(64),
      id: "res_01j00000000000000000000000",
      schema_version: 1 as const,
      task_id: TASK_ID,
    },
  };
}

function resources(): DirectMediaResourceResolver & { resolve: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async ({ resource, task_id }) => {
      if (resource.task_id !== task_id) throw new TypeError("wrong task");
      const bytes = jpegBytes(VALID_JPEG.byteLength);
      return {
        content_type: "image/jpeg",
        filename: "frame.jpg",
        grant: mediaBoundary.grantIssuer.issue({
          byte_length: bytes.byteLength,
          content_type: "image/jpeg",
          filename: "frame.jpg",
          kind: "image",
          async *open() { yield bytes; },
        }),
        size: bytes.byteLength,
      };
    }),
  };
}

function sizedJpegResource(
  byteLength: number,
  allocate = true,
): {
  readonly resolver: DirectMediaResourceResolver;
  state(): { readonly opens: number };
} {
  let opens = 0;
  const bytes = allocate ? jpegBytes(byteLength) : Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  return {
    resolver: {
      async resolve() {
        return {
          content_type: "image/jpeg",
          filename: "frame.jpg",
          grant: mediaBoundary.grantIssuer.issue({
            byte_length: byteLength,
            content_type: "image/jpeg",
            filename: "frame.jpg",
            kind: "image",
            async *open() {
              opens += 1;
              yield bytes;
            },
          }),
          size: byteLength,
        };
      },
    },
    state: () => ({ opens }),
  };
}

function jpegBytes(byteLength: number): Uint8Array {
  if (!Number.isSafeInteger(byteLength) || byteLength < VALID_JPEG.byteLength) {
    throw new TypeError();
  }
  const bytes = new Uint8Array(byteLength);
  bytes.set(VALID_JPEG.subarray(0, 2));
  let offset = 2;
  let remaining = byteLength - VALID_JPEG.byteLength;
  while (remaining > 0) {
    let segmentBytes = Math.min(65_537, remaining);
    const tail = remaining - segmentBytes;
    if (tail > 0 && tail < 4) segmentBytes -= 4 - tail;
    if (segmentBytes < 4) throw new TypeError();
    bytes[offset] = 0xff;
    bytes[offset + 1] = 0xe1;
    const segmentLength = segmentBytes - 2;
    bytes[offset + 2] = segmentLength >>> 8;
    bytes[offset + 3] = segmentLength & 0xff;
    offset += segmentBytes;
    remaining -= segmentBytes;
  }
  bytes.set(VALID_JPEG.subarray(2), offset);
  return bytes;
}

function jpegBase64(byteLength: number): string {
  const bytes = jpegBytes(byteLength);
  try {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  } finally {
    bytes.fill(0);
  }
}

function decodedBase64ByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function jpegEdges(value: string): readonly number[] {
  const first = Buffer.from(value.slice(0, 8), "base64");
  const last = Buffer.from(value.slice(-8), "base64");
  try {
    return [first[0]!, first[1]!, last[last.byteLength - 2]!, last[last.byteLength - 1]!];
  } finally {
    first.fill(0);
    last.fill(0);
  }
}

function klingCredentialResolver() {
  const envelope = JSON.stringify({
    access_key: "fixture-access",
    kind: "kling-access-secret",
    schema_version: 1,
    secret_key: "fixture-secret",
  });
  return {
    async resolve() {
      return {
        async use<T>(consumer: (secret: Uint8Array) => Promise<T>): Promise<T> {
          const bytes = new TextEncoder().encode(envelope);
          try {
            return await consumer(bytes);
          } finally {
            bytes.fill(0);
          }
        },
      };
    },
  };
}

function adapterFor(
  selectedModel: ModelDescriptor,
  http: KlingVideoHttpTransport,
  options: {
    clock?: TestClock;
    materializer?: DirectMediaResultMaterializer;
    recovery?: DirectMediaTaskRecovery;
    resources?: DirectMediaResourceResolver;
    selectedBinding?: ReturnType<typeof binding>;
    snapshot?: ProviderConfigSnapshot;
    store?: MemoryStore;
  } = {},
) {
  const selectedProfile = profile(selectedModel);
  const selectedBinding = options.selectedBinding ?? binding(selectedModel);
  const selectedSnapshot = options.snapshot ?? snapshot(selectedProfile);
  const dependencies = adapterDependencies(selectedModel, http, {
    ...options,
    selectedBinding,
    snapshot: selectedSnapshot,
  });
  return {
    adapter: new KlingVideoAdapter(
      selectedProfile,
      selectedModel,
      selectedBinding,
      dependencies,
    ),
    materializer: dependencies.materializer as RecordingMaterializer,
    selectedBinding,
    store: dependencies.store as MemoryStore,
  };
}

function adapterDependencies(
  _selectedModel: ModelDescriptor,
  http: KlingVideoHttpTransport,
  options: {
    clock?: TestClock;
    materializer?: DirectMediaResultMaterializer;
    recovery?: DirectMediaTaskRecovery;
    resources?: DirectMediaResourceResolver;
    selectedBinding: ReturnType<typeof binding>;
    snapshot: ProviderConfigSnapshot;
    store?: MemoryStore;
  },
) {
  const clock = options.clock ?? new TestClock();
  return {
    clock,
    concurrency: new ProviderConcurrencyRegistry(clock),
    control: http,
    materializer: options.materializer ?? new RecordingMaterializer(),
    media: http,
    observe_failure: vi.fn(async ({ recovery }: { recovery: DirectMediaTaskRecovery }) => ({
      digest: "f".repeat(64),
      kind: "safe-failure" as const,
      task_id: recovery.identity.task_id,
    })),
    poll_interval_ms: 1,
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
    resources: options.resources ?? resources(),
    sleeper: {
      sleep: async (delayMs: number, signal: AbortSignal) => {
        if (signal.aborted) throw new Error("aborted");
        clock.nowMs += delayMs;
      },
    },
    snapshot: options.snapshot,
    store: options.store ?? new MemoryStore(options.recovery),
  };
}

async function consumeTransportBody(
  body: AsyncIterable<Uint8Array> | Uint8Array | undefined,
): Promise<Uint8Array> {
  if (body === undefined) return new Uint8Array();
  if (body instanceof Uint8Array) return body;
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    length += chunk.byteLength;
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function snapshotOutcome(input: ProviderMediaHttpRequest): string {
  try {
    snapshotProviderHttpRequest(input as unknown as ProviderHttpRequest);
    return "ok";
  } catch (error) {
    return error instanceof ProviderOperationError ? error.failure.code : "unknown";
  }
}

function accepted(taskId = "kling-task-1"): ProviderHttpResponse {
  return reply({ code: 0, data: { task_id: taskId } });
}

function reconcile(taskId: string): ProviderHttpResponse {
  return reply({
    code: 0,
    data: { task_id: taskId },
  });
}

function poll(
  status: "failed" | "processing" | "submitted" | "succeed",
): ProviderHttpResponse {
  return reply({
    code: 0,
    data: {
      task_status: status,
      ...(status === "failed" ? { task_status_msg: "provider rejected" } : {}),
      ...(status === "succeed"
        ? { task_result: { videos: [{ url: RESULT_URL }] } }
        : {}),
    },
  });
}

function reply(body: unknown, status = 200): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers: {},
    status,
  };
}

function materializedVideo(
  input: DirectMediaMaterializationRequest,
): DirectMediaMaterializedResult {
  return directMediaMaterializedResultSchema.parse({
    artifact: {
      digest: "d".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "video",
      schema_version: 1,
      task_id: input.task_id,
    },
    duration_seconds: 5,
    height: 1080,
    kind: "video",
    mime_type: "video/mp4",
    task_id: input.task_id,
    width: 1920,
  });
}

async function failure(
  promise: Promise<unknown>,
  code: string,
): Promise<ProviderOperationError> {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

function independentExternalTaskId(input: {
  readonly correlation_id: string;
  readonly operation: "kling-image-video" | "kling-text-video";
  readonly protocol_digest: string;
  readonly task_id: string;
}): string {
  const canonical = JSON.stringify({
    correlation_id: input.correlation_id,
    operation: input.operation,
    protocol_digest: input.protocol_digest,
    task_id: input.task_id,
  });
  return base32Lower(createHash("sha256").update(canonical, "utf8").digest());
}

function base32Lower(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
