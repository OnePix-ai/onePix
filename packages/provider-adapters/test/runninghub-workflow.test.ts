import { afterEach, describe, expect, it, vi } from "vitest";

import {
  generationArtifactRefSchema,
  generationResourceRefSchema,
  ProviderOperationError,
  type CredentialLease,
  type GenerationArtifactRef,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type WorkflowCancelRequest,
  type WorkflowCollectRequest,
  type WorkflowSubmitRequest,
} from "@onepix/model-ports";
import {
  ProviderConcurrencyRegistry,
  RunningHubWorkflowAdapter,
  WorkflowTaskBindingStore,
  compileRunningHubSource,
  createProviderConfigSnapshot,
  createRunningHubRegistration,
  refreshRunningHubWorkflow,
  runningHubMappingDigest,
  runningHubProviderDigest,
  type CompiledRunningHubWorkflowSource,
  type ProviderSemaphoreClock,
  type ResolvedWorkflowResource,
  type RunningHubWorkflowBundle,
  type WorkflowMaterializeRequest,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
} from "@onepix/provider-adapters/node";
import {
  ProviderEndpointPolicy,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";

const ADAPTER = { id: "runninghub", version: "1.0.0" } as const;
const SNAPSHOT_ID = `provider_snapshot_${"a".repeat(64)}` as const;
const TASK_ID = "task_01j00000000000000000000000" as const;
const OTHER_TASK_ID = "task_01j00000000000000000000001" as const;
const CORRELATION_ID = "correlation_01j00000000000000000000000" as const;
const REMOTE_TASK_ID = "1910246754753896450";

const MODEL: ModelDescriptor = {
  adapter: ADAPTER,
  capabilities: ["workflow", "image", "video", "speech"],
  input_modalities: ["text", "image", "video", "audio"],
  model_id: "workflow-runtime",
  output_modalities: ["image", "video", "audio"],
  parameter_schema: {},
  provider_id: "runninghub",
  verified: true,
  version: "2026-07-31",
};

const PROFILE: SafeProviderProfileV4 = {
  adapter: ADAPTER,
  alias: "runninghub",
  config: {},
  credential_kind: "bearer",
  credential_ref: "credential_01j00000000000000000000000",
  display_name: "RunningHub",
  enabled: true,
  endpoint: {
    kind: "https",
    origin: "https://www.runninghub.cn",
    proxy: null,
  },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 100,
    first_byte_timeout_ms: 100,
    idle_timeout_ms: 100,
    max_attempts: 3,
    retry_base_delay_ms: 10,
    retry_max_delay_ms: 40,
    total_timeout_ms: 1_000,
  },
  models: [MODEL],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
  template_version: 1,
};

const SOURCE_RESULT = compileRunningHubSource({
  path: "runninghub/image_fixture.json",
  text: JSON.stringify({ source: "runninghub", workflow_id: "1983427617984585729" }),
});
const SOURCE: CompiledRunningHubWorkflowSource = {
  kind: SOURCE_RESULT.kind,
  source: SOURCE_RESULT.source,
  source_sha256: SOURCE_RESULT.source_sha256,
  workflow_id: SOURCE_RESULT.workflow_id,
};
const SOURCE_DESCRIPTOR = SOURCE_RESULT.descriptor;

const RESOURCE = generationResourceRefSchema.parse({
  digest: "b".repeat(64),
  id: "res_01j00000000000000000000000",
  schema_version: 1,
  task_id: TASK_ID,
});

const ARTIFACT: GenerationArtifactRef = generationArtifactRefSchema.parse({
  digest: "c".repeat(64),
  id: "art_01j00000000000000000000000",
  kind: "image",
  schema_version: 1,
  task_id: TASK_ID,
});

class TestClock implements ProviderSemaphoreClock {
  nowMs = 1_752_000_000_000;

  now(): number {
    return this.nowMs;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

class AdvancingClock extends TestClock {
  override setTimeout(callback: () => void, delayMs: number): unknown {
    const handle = { cancelled: false };
    queueMicrotask(() => {
      if (!handle.cancelled) {
        this.nowMs += delayMs;
        callback();
      }
    });
    return handle;
  }

  override clearTimeout(handle: unknown): void {
    (handle as { cancelled: boolean }).cancelled = true;
  }
}

class FakeHttp {
  readonly requests: ProviderHttpRequest[] = [];
  readonly responses: Array<ProviderHttpResponse | Error | (() => Promise<ProviderHttpResponse>)> = [];

  request(input: ProviderHttpRequest, _signal: AbortSignal): Promise<ProviderHttpResponse> {
    this.requests.push(input);
    const response = this.responses.shift();
    if (response instanceof Error) return Promise.reject(response);
    if (typeof response === "function") return response();
    if (response === undefined) throw new Error("Missing fake RunningHub response");
    return Promise.resolve(response);
  }
}

function jsonResponse(value: unknown, status = 200): ProviderHttpResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(value)),
    headers: {},
    status,
  };
}

function rawResponse(value: string, status = 200): ProviderHttpResponse {
  return { body: new TextEncoder().encode(value), headers: {}, status };
}

function prompt(options: {
  readonly includeResource?: boolean;
  readonly resourceClass?: "LoadAudio" | "LoadImage" | "LoadVideo";
  readonly resourceField?: "audio" | "image" | "video";
  readonly saveClass?: "SaveAudio" | "SaveImage" | "SaveVideo";
} = {}): string {
  const resourceClass = options.resourceClass ?? "LoadImage";
  const resourceField = options.resourceField ?? "image";
  const saveClass = options.saveClass ?? "SaveImage";
  return JSON.stringify({
    "1": {
      _meta: { title: "$prompt.text!, $seed.value" },
      class_type: "PromptNode",
      inputs: { text: "original", value: 7 },
    },
    ...(options.includeResource === false ? {} : {
      "2": {
        _meta: { title: `$media.~${resourceField}!` },
        class_type: resourceClass,
        inputs: { [resourceField]: "placeholder.bin" },
      },
    }),
    "3": {
      _meta: { title: "Reviewed output" },
      class_type: saveClass,
      inputs: { output: ["1", 0] },
    },
  });
}

const BUNDLE_TAMPERS: readonly {
  readonly apply: (bundle: RunningHubWorkflowBundle) => RunningHubWorkflowBundle;
  readonly label: string;
}[] = [
  {
    apply: (bundle) => ({ ...bundle, remote_workflow_ref: "1910246754753896451" }),
    label: "remote workflow reference",
  },
  {
    apply: (bundle) => ({
      ...bundle,
      inputs: bundle.inputs.map((input, index) => index === 0 ? { ...input, node_id: "99" } : input),
    }),
    label: "input node binding",
  },
  {
    apply: (bundle) => ({
      ...bundle,
      outputs: bundle.outputs.map((output, index) => index === 0 ? { ...output, node_id: "99" } : output),
    }),
    label: "output mapping",
  },
  {
    apply: (bundle) => ({ ...bundle, provider_digest: "d".repeat(64) }),
    label: "provider binding",
  },
  {
    apply: (bundle) => ({ ...bundle, source_sha256: "d".repeat(64) }),
    label: "source hash binding",
  },
  {
    apply: (bundle) => ({ ...bundle, source_workflow_digest: "d".repeat(64) }),
    label: "source workflow digest binding",
  },
  {
    apply: (bundle) => ({
      ...bundle,
      descriptor: {
        ...bundle.descriptor,
        parameter_schema: { properties: { injected: { type: "string" } }, type: "object" },
      },
    }),
    label: "parameter mapping",
  },
  {
    apply: (bundle) => ({
      ...bundle,
      descriptor: { ...bundle.descriptor, capabilities: ["video"] },
    }),
    label: "capability mapping",
  },
  {
    apply: (bundle) => ({
      ...bundle,
      descriptor: { ...bundle.descriptor, workflow_id: "tampered-workflow" },
    }),
    label: "local workflow identity",
  },
];

async function refreshedBundle(
  http: FakeHttp,
  options: Parameters<typeof prompt>[0] = {},
  profile: SafeProviderProfileV4 = PROFILE,
): Promise<RunningHubWorkflowBundle> {
  http.responses.push(jsonResponse({ code: 0, data: { prompt: prompt(options) }, msg: "SUCCESS" }));
  return refreshRunningHubWorkflow(
    profile,
    SOURCE,
    SOURCE_DESCRIPTOR,
    { http },
    new AbortController().signal,
  );
}

function submitRequest(overrides: Partial<WorkflowSubmitRequest> = {}): WorkflowSubmitRequest {
  return {
    artifacts: [],
    correlation_id: CORRELATION_ID,
    parameters: { prompt: "A quiet city", seed: 42 },
    resources: [RESOURCE],
    selection: {
      model_id: MODEL.model_id,
      profile_id: PROFILE.profile_id,
      provider_id: MODEL.provider_id,
      workflow_id: SOURCE.workflow_id,
    },
    task_id: TASK_ID,
    ...overrides,
  };
}

function collectRequest(overrides: Partial<WorkflowCollectRequest> = {}): WorkflowCollectRequest {
  return {
    correlation_id: CORRELATION_ID,
    external_task_ref: REMOTE_TASK_ID,
    profile_id: PROFILE.profile_id,
    task_id: TASK_ID,
    ...overrides,
  };
}

function cancelRequest(overrides: Partial<WorkflowCancelRequest> = {}): WorkflowCancelRequest {
  return {
    correlation_id: CORRELATION_ID,
    external_task_ref: REMOTE_TASK_ID,
    profile_id: PROFILE.profile_id,
    task_id: TASK_ID,
    ...overrides,
  };
}

function resource(
  contentType = "image/png",
  filename = "source.png",
  bytes = new Uint8Array([1, 2, 3, 4]),
): ResolvedWorkflowResource {
  return {
    content_type: contentType,
    filename,
    size: bytes.byteLength,
    stream: (async function* () { yield bytes; })(),
  };
}

async function adapterFor(
  http: FakeHttp,
  options: {
    readonly bindings?: WorkflowTaskBindingStore;
    readonly bundle?: RunningHubWorkflowBundle;
    readonly clock?: TestClock;
    readonly concurrency?: ProviderConcurrencyRegistry;
    readonly materialize?: (input: WorkflowMaterializeRequest, signal: AbortSignal) => Promise<GenerationArtifactRef>;
    readonly resolveResource?: () => Promise<ResolvedWorkflowResource>;
  } = {},
): Promise<{
  readonly adapter: RunningHubWorkflowAdapter;
  readonly bindings: WorkflowTaskBindingStore;
  readonly bundle: RunningHubWorkflowBundle;
  readonly clock: TestClock;
}> {
  const bundle = options.bundle ?? await refreshedBundle(http);
  const clock = options.clock ?? new TestClock();
  const bindings = options.bindings ?? new WorkflowTaskBindingStore();
  return {
    adapter: new RunningHubWorkflowAdapter(PROFILE, MODEL, bundle, {
      bindings,
      clock,
      concurrency: options.concurrency ?? new ProviderConcurrencyRegistry(clock),
      http,
      materializer: {
        materialize: options.materialize ?? (() => Promise.resolve(ARTIFACT)),
      },
      resources: {
        resolve: vi.fn(options.resolveResource ?? (() => Promise.resolve(resource()))),
      },
      snapshot_id: SNAPSHOT_ID,
    }),
    bindings,
    bundle,
    clock,
  };
}

function registrationDependencies(
  connectionProbe: (signal: AbortSignal) => Promise<void> = () => Promise.resolve(),
) {
  const clock = new TestClock();
  return {
    bindings: new WorkflowTaskBindingStore(),
    clock,
    connectionProbe,
    materializer: { materialize: () => Promise.resolve(ARTIFACT) },
    resources: { resolve: () => Promise.resolve(resource()) },
  };
}

async function expectFailure(promise: Promise<unknown>, code: string): Promise<ProviderOperationError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderOperationError);
  expect(error).toMatchObject({ failure: { code } });
  return error as ProviderOperationError;
}

function expectCredentialPlacement(request: ProviderHttpRequest, upload = false): void {
  expect(request.credential).toEqual({
    credential_ref: PROFILE.credential_ref,
    placements: upload
      ? [{ kind: "bearer" }, { field: "apiKey", kind: "multipart-string" }]
      : [{ kind: "bearer" }, { field: "apiKey", kind: "json-string" }],
    purpose: {
      authorization: "bearer",
      kind: "provider-http",
      profile_id: PROFILE.profile_id,
      provider_id: PROFILE.provider_id,
    },
  });
  if (request.json !== undefined) expect(request.json).not.toHaveProperty("apiKey");
  expect(request.headers).not.toHaveProperty("authorization");
}

function currentSnapshot() {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [PROFILE],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });
}

function legacyBindingIdentityKey(binding: {
  readonly adapter: typeof ADAPTER;
  readonly external_task_ref: string;
  readonly snapshot_id: string;
  readonly workflow_digest: string;
}): string {
  return JSON.stringify({
    adapter_id: binding.adapter.id,
    adapter_version: binding.adapter.version,
    external_task_ref: binding.external_task_ref,
    provider_snapshot_id: binding.snapshot_id,
    workflow_digest: binding.workflow_digest,
  });
}

function initializedPersistence(initial: unknown) {
  let value = structuredClone(initial);
  return {
    async load(): Promise<unknown> {
      return structuredClone(value);
    },
    async update(transform: (current: unknown) => unknown): Promise<void> {
      value = structuredClone(transform(structuredClone(value)));
    },
    value: () => structuredClone(value),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RunningHub workflow binding migration", () => {
  it("migrates a schema-v2 legacy binding onto the exact current profile authority", async () => {
    const snapshot = currentSnapshot();
    const legacyBinding = {
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      snapshot_id: snapshot.snapshot_id,
      submitted_at: "2026-08-01T00:00:00.000Z",
      task_id: TASK_ID,
      workflow_digest: SOURCE_DESCRIPTOR.digest,
    } as const;
    const persistence = initializedPersistence({
      bindings: [{
        binding: legacyBinding,
        identity_key: legacyBindingIdentityKey(legacyBinding),
      }],
      schema_version: 2,
    });
    const store = new WorkflowTaskBindingStore(persistence);

    await store.migrateLegacyBindings(snapshot, [SOURCE_DESCRIPTOR], TASK_ID);

    expect(persistence.value()).toMatchObject({
      bindings: [{
        binding: {
          profile_id: PROFILE.profile_id,
          snapshot_id: snapshot.snapshot_id,
          workflow_digest: SOURCE_DESCRIPTOR.digest,
        },
        record_version: 2,
      }],
      schema_version: 3,
    });
    await expect(store.require({
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: snapshot.snapshot_id,
      task_id: TASK_ID,
      workflow_digest: SOURCE_DESCRIPTOR.digest,
    })).resolves.toMatchObject({ profile_id: PROFILE.profile_id });
  });

  it("retains and recovers one digest-bound RunningHub mapping during migration", async () => {
    const http = new FakeHttp();
    const mapping = await refreshedBundle(http);
    const snapshot = currentSnapshot();
    const legacyBinding = {
      adapter: ADAPTER,
      client_id: "client_01",
      external_task_ref: REMOTE_TASK_ID,
      snapshot_id: snapshot.snapshot_id,
      submitted_at: "2026-08-01T00:00:00.000Z",
      task_id: TASK_ID,
      workflow_digest: mapping.descriptor.digest,
    } as const;
    const persistence = initializedPersistence({
      bindings: [{
        binding: legacyBinding,
        identity_key: legacyBindingIdentityKey(legacyBinding),
        recovery: { kind: "runninghub", mapping },
      }],
      schema_version: 2,
    });
    const store = new WorkflowTaskBindingStore(persistence);

    await store.migrateLegacyBindings(snapshot, [mapping.descriptor], TASK_ID);

    await expect(store.runningHubMappingsForTask(TASK_ID, snapshot.snapshot_id))
      .resolves.toEqual([mapping]);
    expect(persistence.value()).toMatchObject({
      bindings: [{
        binding: { client_id: "client_01", profile_id: PROFILE.profile_id },
        recovery: { kind: "runninghub", mapping },
        record_version: 2,
      }],
      schema_version: 3,
    });
  });

  it("upgrades a legacy provider digest and rebinds the mapping digest atomically", async () => {
    const http = new FakeHttp();
    const currentMapping = await refreshedBundle(http);
    const {
      alias: _alias,
      config: _config,
      template_id: _templateId,
      template_version: _templateVersion,
      ...legacyProfile
    } = PROFILE;
    const provisional = {
      ...currentMapping,
      provider_digest: runningHubProviderDigest(
        legacyProfile as unknown as SafeProviderProfileV4,
      ),
    };
    const legacyMapping = {
      ...provisional,
      descriptor: {
        ...provisional.descriptor,
        digest: runningHubMappingDigest(provisional),
      },
    } as RunningHubWorkflowBundle;
    const snapshot = currentSnapshot();
    const legacyBinding = {
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      snapshot_id: snapshot.snapshot_id,
      submitted_at: "2026-08-01T00:00:00.000Z",
      task_id: TASK_ID,
      workflow_digest: legacyMapping.descriptor.digest,
    } as const;
    const persistence = initializedPersistence({
      bindings: [{
        binding: legacyBinding,
        identity_key: legacyBindingIdentityKey(legacyBinding),
        recovery: { kind: "runninghub", mapping: legacyMapping },
      }],
      schema_version: 2,
    });
    const store = new WorkflowTaskBindingStore(persistence);

    await store.migrateLegacyBindings(snapshot, [], TASK_ID);

    const [migrated] = await store.runningHubMappingsForTask(
      TASK_ID,
      snapshot.snapshot_id,
    );
    expect(migrated).toBeDefined();
    expect(migrated?.provider_digest).toBe(runningHubProviderDigest(PROFILE));
    expect(migrated?.descriptor.digest).not.toBe(legacyMapping.descriptor.digest);
    expect(migrated?.descriptor.digest).toBe(runningHubMappingDigest(migrated!));
  });
});

describe("RunningHub metadata refresh", () => {
  it("binds mapping identity to every provider field except enabled", () => {
    const digest = runningHubProviderDigest(PROFILE);
    expect(runningHubProviderDigest({ ...PROFILE, enabled: false })).toBe(digest);

    const changedProfiles: readonly SafeProviderProfileV4[] = [
      { ...PROFILE, credential_ref: "credential_01j00000000000000000000001" },
      { ...PROFILE, display_name: "RunningHub renamed" },
      {
        ...PROFILE,
        endpoint: {
          kind: "https",
          origin: "https://api.runninghub.cn",
          proxy: null,
        },
      },
      {
        ...PROFILE,
        limits: { ...PROFILE.limits, concurrency: 2 },
      },
      {
        ...PROFILE,
        models: [{ ...MODEL, model_id: "workflow-runtime-v2" }],
      },
      {
        ...PROFILE,
        profile_id: "provider_profile_01j00000000000000000000001",
      },
      {
        ...PROFILE,
        adapter: { id: "runninghub", version: "1.0.1" },
        models: [{
          ...MODEL,
          adapter: { id: "runninghub", version: "1.0.1" },
        }],
      },
      {
        ...PROFILE,
        models: [{ ...MODEL, provider_id: "runninghub-alt" }],
        provider_id: "runninghub-alt",
      },
    ];
    for (const changed of changedProfiles) {
      expect(runningHubProviderDigest(changed)).not.toBe(digest);
    }
  });

  it("refreshes only the documented endpoint and returns an immutable digest-bound candidate", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);

    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      json: { workflowId: SOURCE.source.workflow_id },
      method: "POST",
      operation: "read",
      origin: PROFILE.endpoint.origin,
      path: "/api/openapi/getJsonApiFormat",
      proxy: null,
    });
    expectCredentialPlacement(http.requests[0]!);
    expect(bundle).toMatchObject({
      kind: "runninghub",
      provider_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      remote_workflow_ref: SOURCE.source.workflow_id,
      source_sha256: SOURCE.source_sha256,
      source_workflow_digest: SOURCE_DESCRIPTOR.digest,
    });
    expect(bundle.descriptor).toMatchObject({
      adapter: ADAPTER,
      provider_id: "runninghub",
      supports_cancel: false,
      workflow_id: SOURCE.workflow_id,
    });
    expect(bundle.descriptor.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(bundle.descriptor.digest).not.toBe(SOURCE_DESCRIPTOR.digest);
    expect(bundle.inputs).toEqual([
      { input_field: "image", media_kind: "image", node_id: "2", parameter: "media", required: true, source: "resource" },
      { input_field: "text", node_id: "1", parameter: "prompt", required: true, source: "parameter" },
      { input_field: "value", node_id: "1", parameter: "seed", required: false, source: "parameter" },
    ]);
    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.inputs)).toBe(true);
    expect(Object.isFrozen(bundle.descriptor)).toBe(true);
  });

  it.each([
    { body: { code: 0, data: { prompt: "not-json" }, msg: "SUCCESS" }, label: "invalid prompt JSON" },
    { body: { code: 0, data: { prompt: "{}", extra: true }, msg: "SUCCESS" }, label: "unknown response field" },
    { body: { code: 0, data: {}, msg: "SUCCESS" }, label: "missing prompt" },
    { body: { code: 999, data: null, msg: "UNKNOWN" }, label: "unknown vendor code" },
  ])("rejects strict metadata: $label", async ({ body }) => {
    const http = new FakeHttp();
    http.responses.push(jsonResponse(body));

    await expectFailure(refreshRunningHubWorkflow(
      PROFILE,
      SOURCE,
      SOURCE_DESCRIPTOR,
      { http },
      new AbortController().signal,
    ), "UPSTREAM_REJECTED");
  });

  it("does not mutate source, descriptor, profile, or a registry-like owner", async () => {
    const http = new FakeHttp();
    const profileBefore = structuredClone(PROFILE);
    const sourceBefore = structuredClone(SOURCE);
    const descriptorBefore = structuredClone(SOURCE_DESCRIPTOR);
    const owner = { activate: vi.fn(), persist: vi.fn() };

    await refreshedBundle(http);

    expect(PROFILE).toEqual(profileBefore);
    expect(SOURCE).toEqual(sourceBefore);
    expect(SOURCE_DESCRIPTOR).toEqual(descriptorBefore);
    expect(owner.activate).not.toHaveBeenCalled();
    expect(owner.persist).not.toHaveBeenCalled();
  });
});

describe("RunningHub workflow execution", () => {
  it("injects Bearer and multipart apiKey from one lease and clears the encoded upload body", async () => {
    const { withProviderHttpTransportRequestExecutor } = await import(
      "../src/internal/provider-http-transport-test-seam.js"
    );
    let active = false;
    let uses = 0;
    let encoded: Uint8Array | undefined;
    let encodedSnapshot: Uint8Array | undefined;
    let sentHeaders: Readonly<Record<string, string>> | undefined;
    const lease: CredentialLease = {
      async use(consumer) {
        uses += 1;
        active = true;
        const secret = new TextEncoder().encode("lease-secret");
        try {
          return await consumer(secret);
        } finally {
          secret.fill(0);
          active = false;
        }
      },
    };
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => lease },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    }, async (_url, options) => {
      encoded = (options as { readonly body?: Uint8Array }).body;
      encodedSnapshot = encoded?.slice();
      sentHeaders = (options as { readonly headers?: Readonly<Record<string, string>> }).headers;
      expect(active).toBe(true);
      return {
        body: (async function* () { yield new TextEncoder().encode("{}"); })(),
        headers: {},
        statusCode: 200,
      } as never;
    }));

    const uploadRequest: ProviderHttpRequest = {
      credential: {
        credential_ref: PROFILE.credential_ref!,
        placements: [
          { kind: "bearer" },
          { field: "apiKey", kind: "multipart-string" },
        ],
        purpose: {
          authorization: "bearer",
          kind: "provider-http",
          profile_id: PROFILE.profile_id,
          provider_id: PROFILE.provider_id,
        },
      },
      headers: { accept: "application/json" },
      limits: {
        connect_timeout_ms: 100,
        first_byte_timeout_ms: 100,
        idle_timeout_ms: 100,
        total_timeout_ms: 500,
      },
      method: "POST",
      multipart: {
        fields: { fileType: "input" },
        file: {
          body: new Uint8Array([1, 2, 3, 4]),
          content_type: "image/png",
          field: "file",
          filename: "onepix-upload.bin",
        },
      },
      operation: "idempotent-submit",
      origin: "https://provider.example",
      path: "/task/openapi/upload",
      proxy: null,
    };
    await transport.request(uploadRequest, new AbortController().signal);

    expect(uses).toBe(1);
    expect(active).toBe(false);
    expect(sentHeaders).toMatchObject({ authorization: "Bearer lease-secret" });
    expect(sentHeaders?.["content-type"]).toMatch(/^multipart\/form-data; boundary=/u);
    const bodyText = new TextDecoder().decode(encodedSnapshot);
    expect(bodyText).toContain('name="apiKey"\r\n\r\nlease-secret');
    expect(bodyText).toContain('name="fileType"\r\n\r\ninput');
    expect(bodyText).toContain('name="file"; filename="onepix-upload.bin"');
    expect([...encoded!]).toEqual(Array(encoded!.byteLength).fill(0));

    const { credential: _credential, ...uncredentialedUploadRequest } = uploadRequest;
    await expect(transport.request({
      ...uncredentialedUploadRequest,
      multipart: {
        ...uploadRequest.multipart!,
        fields: null,
      } as never,
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    expect(uses).toBe(1);
  });

  it.each([
    { capability: "image", contentType: "image/png", field: "image", kind: "image", resourceClass: "LoadImage", saveClass: "SaveImage" },
    { capability: "video", contentType: "video/mp4", field: "video", kind: "video", resourceClass: "LoadVideo", saveClass: "SaveVideo" },
    { capability: "speech", contentType: "audio/mpeg", field: "audio", kind: "audio", resourceClass: "LoadAudio", saveClass: "SaveAudio" },
  ] as const)("uploads $kind resources and uses the opaque returned filename", async ({ capability, contentType, field, resourceClass, saveClass }) => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { resourceClass, resourceField: field, saveClass });
    http.responses.push(
      jsonResponse({ code: 0, data: { fileName: "api/opaque-provider-name.bin", fileType: "input" }, msg: "success" }),
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
    );
    const { adapter } = await adapterFor(http, {
      bundle,
      resolveResource: () => Promise.resolve(resource(contentType, "C:\\private\\token=secret.bin")),
    });
    expect(bundle.descriptor.capabilities).toEqual([capability]);

    await expect(adapter.submit(submitRequest(), new AbortController().signal)).resolves.toMatchObject({
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
    });

    const upload = http.requests.at(-2)!;
    const create = http.requests.at(-1)!;
    expect(upload).toMatchObject({ method: "POST", operation: "idempotent-submit", path: "/task/openapi/upload" });
    expectCredentialPlacement(upload, true);
    expect(upload).toMatchObject({
      multipart: {
        fields: { fileType: "input" },
        file: { content_type: contentType, field: "file", filename: "onepix-upload.bin" },
      },
    });
    expect(upload.body).toBeUndefined();
    expect(create).toMatchObject({
      json: {
        nodeInfoList: expect.arrayContaining([
          { fieldName: field, fieldValue: "api/opaque-provider-name.bin", nodeId: "2" },
        ]),
        workflowId: SOURCE.source.workflow_id,
      },
      method: "POST",
      operation: "non-idempotent-submit",
      path: "/task/openapi/create",
    });
    expectCredentialPlacement(create);
  });

  it("accepts the documented optional create-result fields without treating submission as unknown", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(jsonResponse({
      code: 0,
      data: {
        results: [{ outputType: "png", url: "https://signed.example/preview.png" }],
        status: "SUCCESS",
        taskId: REMOTE_TASK_ID,
        taskStatus: "SUCCESS",
        usage: {
          consumeCoins: 1,
          consumeMoney: "0.01",
          taskCostTime: 100,
          thirdPartyConsumeMoney: null,
        },
      },
      msg: "success",
    }));
    const { adapter } = await adapterFor(http, { bundle });

    await expect(adapter.submit(
      submitRequest({ resources: [] }),
      new AbortController().signal,
    )).resolves.toMatchObject({ external_task_ref: REMOTE_TASK_ID });
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(1);
  });

  it.each([307, 308])("maps create redirect $status to SUBMISSION_UNKNOWN after one executor call", async (status) => {
    const { withProviderHttpTransportRequestExecutor } = await import(
      "../src/internal/provider-http-transport-test-seam.js"
    );
    const metadataHttp = new FakeHttp();
    const bundle = await refreshedBundle(metadataHttp, { includeResource: false });
    let executorCalls = 0;
    const lease: CredentialLease = {
      async use(consumer) {
        const secret = new TextEncoder().encode("redirect-secret");
        try {
          return await consumer(secret);
        } finally {
          secret.fill(0);
        }
      },
    };
    const transport = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve: async () => lease },
      endpointPolicy: new ProviderEndpointPolicy({
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      }),
    }, async () => {
      executorCalls += 1;
      return {
        body: (async function* () {})(),
        headers: { location: "/task/openapi/create" },
        statusCode: status,
      } as never;
    }));
    const clock = new TestClock();
    const adapter = new RunningHubWorkflowAdapter(PROFILE, MODEL, bundle, {
      bindings: new WorkflowTaskBindingStore(),
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: transport,
      materializer: { materialize: () => Promise.resolve(ARTIFACT) },
      resources: { resolve: () => Promise.resolve(resource()) },
      snapshot_id: SNAPSHOT_ID,
    });

    const failure = await expectFailure(adapter.submit(
      submitRequest({ resources: [] }),
      new AbortController().signal,
    ), "SUBMISSION_UNKNOWN");

    expect(failure.failure.retryable).toBe(false);
    expect(executorCalls).toBe(1);
  });

  it("submits exactly once and maps transmitted failures or malformed success to non-retryable SUBMISSION_UNKNOWN", async () => {
    for (const outcome of [
      new Error("disconnect bearer secret /private/path"),
      rawResponse("{malformed"),
      jsonResponse({ code: 0, data: {}, msg: "success" }),
    ]) {
      const http = new FakeHttp();
      const bundle = await refreshedBundle(http, { includeResource: false });
      http.responses.push(outcome);
      const { adapter } = await adapterFor(http, { bundle });

      const failure = await expectFailure(adapter.submit(
        submitRequest({ resources: [] }),
        new AbortController().signal,
      ), "SUBMISSION_UNKNOWN");

      expect(failure.failure.retryable).toBe(false);
      expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(1);
      expect(JSON.stringify(failure.failure)).not.toContain("secret");
      expect(JSON.stringify(failure.failure)).not.toContain("private");
    }
  });

  it("keeps a post-create persistence failure ambiguous without submitting again", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(jsonResponse({
      code: 0,
      data: { taskId: REMOTE_TASK_ID },
      msg: "success",
    }));
    const persistence = {
      async load(): Promise<undefined> {
        return undefined;
      },
      async update(transform: (current: unknown) => unknown): Promise<void> {
        transform(undefined);
        throw new Error("disk unavailable");
      },
    };
    const bindings = new WorkflowTaskBindingStore(persistence);
    const { adapter } = await adapterFor(http, { bindings, bundle });

    await expectFailure(adapter.submit(
      submitRequest({ resources: [] }),
      new AbortController().signal,
    ), "SUBMISSION_UNKNOWN");

    expect(http.requests.filter(({ path }) => path === "/task/openapi/create"))
      .toHaveLength(1);
  });

  it("polls queued 813 and running 804 until strict success, then materializes only through the injected port", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({ code: 813, data: null, msg: "APIKEY_TASK_IS_QUEUED" }),
      jsonResponse({ code: 804, data: null, msg: "APIKEY_TASK_IS_RUNNING" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/output.png?token=secret" }], msg: "success" }),
    );
    const materialize = vi.fn(() => Promise.resolve(ARTIFACT));
    const { adapter } = await adapterFor(http, { bundle, materialize });
    await adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);

    await expect(adapter.collect(collectRequest(), new AbortController().signal)).resolves.toMatchObject({
      artifacts: [ARTIFACT],
      external_task_ref: REMOTE_TASK_ID,
      task_id: TASK_ID,
    });

    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs")).toHaveLength(3);
    for (const request of http.requests.filter(({ path }) => path === "/task/openapi/outputs")) {
      expect(request.json).toEqual({ taskId: REMOTE_TASK_ID });
      expectCredentialPlacement(request);
    }
    expect(materialize).toHaveBeenCalledWith({
      content_type: "image/png",
      kind: "image",
      task_id: TASK_ID,
      url: "https://signed.example/output.png?token=secret",
    }, expect.any(AbortSignal));
  });

  it.each([
    { body: { code: 805, data: null, msg: "APIKEY_TASK_STATUS_ERROR" }, code: "UPSTREAM_REJECTED", label: "terminal 805" },
    { body: { code: 999, data: null, msg: "UNKNOWN" }, code: "UPSTREAM_REJECTED", label: "unknown code" },
    { body: { code: 0, data: [], msg: "success" }, code: "OUTPUT_INVALID", label: "empty success" },
    { body: { code: 0, data: [{ fileType: "exe", fileUrl: "https://signed.example/output" }], msg: "success" }, code: "OUTPUT_INVALID", label: "malformed output" },
  ])("fails closed for $label", async ({ body, code }) => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse(body),
    );
    const { adapter } = await adapterFor(http, { bundle });
    await adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);

    await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), code);
    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs")).toHaveLength(1);
  });

  it("maps a rejected output URL through OUTPUT_REJECTED without resubmitting or exposing it", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://evil.example/output.png?token=secret" }], msg: "success" }),
    );
    const dependencyError = new ProviderOperationError({
      adapter: { id: "materializer-adapter", version: "1.0.0" },
      code: "OUTPUT_REJECTED",
      correlation_id: "correlation_01j00000000000000000000001",
      detail: "materializer-sensitive-marker evil.example private-file-name",
      model_id: "materializer-private-model",
      phase: "download",
      provider_id: "materializer-provider",
      retryable: false,
    });
    const materialize = vi.fn(() => Promise.reject(dependencyError));
    const { adapter } = await adapterFor(http, {
      bundle,
      materialize,
    });
    await adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);

    const failure = await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "OUTPUT_REJECTED");
    expect(failure).not.toBe(dependencyError);
    expect(failure.failure).toMatchObject({
      adapter: ADAPTER,
      correlation_id: CORRELATION_ID,
      detail: "RunningHub workflow operation failed",
      model_id: MODEL.model_id,
      phase: "download",
      provider_id: "runninghub",
      retryable: false,
    });
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(1);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(failure.failure)).not.toContain("evil.example");
    expect(JSON.stringify(failure.failure)).not.toContain("materializer-sensitive-marker");
    expect(JSON.stringify(failure.failure)).not.toContain("materializer-private-model");
  });

  it("downgrades a non-allowlisted materializer failure tuple to a redacted download failure", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/output.png" }], msg: "success" }),
    );
    const dependencyError = new ProviderOperationError({
      adapter: { id: "materializer-adapter", version: "1.0.0" },
      code: "AUTHENTICATION_FAILED",
      correlation_id: "correlation_01j00000000000000000000001",
      detail: "materializer-sensitive-marker",
      phase: "submit",
      provider_id: "materializer-provider",
      retryable: true,
    });
    const { adapter } = await adapterFor(http, {
      bundle,
      materialize: () => Promise.reject(dependencyError),
    });
    await adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);

    const failure = await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "DOWNLOAD_FAILED");
    expect(failure).not.toBe(dependencyError);
    expect(failure.failure).toMatchObject({
      adapter: ADAPTER,
      correlation_id: CORRELATION_ID,
      detail: "RunningHub workflow operation failed",
      model_id: MODEL.model_id,
      phase: "download",
      provider_id: "runninghub",
      retryable: false,
    });
    expect(JSON.stringify(failure.failure)).not.toContain("materializer-sensitive-marker");
  });

  it("bounds output polling by the workflow deadline", async () => {
    const http = new FakeHttp();
    const clock = new AdvancingClock();
    const shortProfile = {
      ...PROFILE,
      limits: { ...PROFILE.limits, total_timeout_ms: 60 },
    } satisfies SafeProviderProfileV4;
    const bundle = await refreshedBundle(http, { includeResource: false }, shortProfile);
    http.responses.push(jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }));
    for (let index = 0; index < 10; index += 1) {
      http.responses.push(jsonResponse({ code: 804, data: null, msg: "APIKEY_TASK_IS_RUNNING" }));
    }
    const bindings = new WorkflowTaskBindingStore();
    const adapter = new RunningHubWorkflowAdapter(shortProfile, MODEL, bundle, {
      bindings,
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      materializer: { materialize: () => Promise.resolve(ARTIFACT) },
      resources: { resolve: () => Promise.resolve(resource()) },
      snapshot_id: SNAPSHOT_ID,
    });
    await adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);

    await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "TIMEOUT");
    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs").length).toBeLessThan(10);
  });

  it("reconciles only a valid persisted RunningHub taskId without resubmission", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind({
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      submitted_at: new Date(1_752_000_000_000).toISOString(),
      task_id: TASK_ID,
      workflow_digest: bundle.descriptor.digest,
    });
    http.responses.push(jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/output.png" }], msg: "success" }));
    const { adapter } = await adapterFor(http, { bindings, bundle });

    await expect(adapter.collect(collectRequest(), new AbortController().signal)).resolves.toMatchObject({ artifacts: [ARTIFACT] });
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(0);
    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs")).toHaveLength(1);
  });

  it("reconciles from a fresh durable store and adapter without creating again", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({
        code: 0,
        data: [{ fileType: "png", fileUrl: "https://signed.example/output.png" }],
        msg: "success",
      }),
    );
    let value: unknown;
    const persistence = {
      async load(): Promise<unknown> {
        return structuredClone(value);
      },
      async update(transform: (current: unknown) => unknown): Promise<void> {
        value = structuredClone(transform(structuredClone(value)));
      },
    };
    const submitted = await adapterFor(http, {
      bindings: new WorkflowTaskBindingStore(persistence),
      bundle,
    });
    await submitted.adapter.submit(
      submitRequest({ resources: [] }),
      new AbortController().signal,
    );
    expect(value).toMatchObject({
      bindings: [{
        binding: { workflow_digest: bundle.descriptor.digest },
        recovery: {
          kind: "runninghub",
          mapping: { descriptor: { digest: bundle.descriptor.digest } },
        },
      }],
      schema_version: 3,
    });
    expect(JSON.stringify(value)).not.toMatch(
      /api.?key|authorization|credential_ref|secret/iu,
    );
    const resumed = await adapterFor(http, {
      bindings: new WorkflowTaskBindingStore(persistence),
      bundle,
    });

    await expect(resumed.adapter.collect(
      collectRequest(),
      new AbortController().signal,
    )).resolves.toMatchObject({
      artifacts: [ARTIFACT],
      external_task_ref: REMOTE_TASK_ID,
      task_id: TASK_ID,
    });

    expect(http.requests.filter(({ path }) => path === "/task/openapi/create"))
      .toHaveLength(1);
    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs"))
      .toHaveLength(1);
  });

  it("reacquires concurrency when persisted reconciliation retries after a transient failure", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind({
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      submitted_at: new Date(clock.now()).toISOString(),
      task_id: TASK_ID,
      workflow_digest: bundle.descriptor.digest,
    });
    http.responses.push(
      new Error("transient one"),
      new Error("transient two"),
      new Error("transient three"),
      jsonResponse({ code: 0, data: { taskId: "1910246754753896451" }, msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/second.png" }], msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/first.png" }], msg: "success" }),
    );
    const { adapter } = await adapterFor(http, {
      bindings,
      bundle,
      clock,
      concurrency,
      materialize: (input) => Promise.resolve({ ...ARTIFACT, task_id: input.task_id }),
    });
    await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "UPSTREAM_UNAVAILABLE");
    await adapter.submit(submitRequest({ resources: [], task_id: OTHER_TASK_ID }), new AbortController().signal);

    const retry = adapter.collect(collectRequest(), new AbortController().signal);
    await Promise.resolve();
    expect(http.requests.filter(({ path }) => path === "/task/openapi/outputs")).toHaveLength(3);

    await adapter.collect(collectRequest({
      external_task_ref: "1910246754753896451",
      task_id: OTHER_TASK_ID,
    }), new AbortController().signal);
    await expect(retry).resolves.toMatchObject({ task_id: TASK_ID });
  });

  it("releases a reconciliation claim when blocked semaphore acquisition is aborted", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    const secondExternalTaskRef = "1910246754753896451";
    await bindings.bind({
      adapter: ADAPTER,
      external_task_ref: secondExternalTaskRef,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      submitted_at: new Date(clock.now()).toISOString(),
      task_id: OTHER_TASK_ID,
      workflow_digest: bundle.descriptor.digest,
    });
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/first.png" }], msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/second.png" }], msg: "success" }),
    );
    const first = await adapterFor(http, {
      bindings,
      bundle,
      clock,
      concurrency,
      materialize: (input) => Promise.resolve({ ...ARTIFACT, task_id: input.task_id }),
    });
    const second = await adapterFor(http, {
      bindings,
      bundle,
      clock,
      concurrency,
      materialize: (input) => Promise.resolve({ ...ARTIFACT, task_id: input.task_id }),
    });
    await first.adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);
    const controller = new AbortController();
    const blocked = second.adapter.collect(collectRequest({
      external_task_ref: secondExternalTaskRef,
      task_id: OTHER_TASK_ID,
    }), controller.signal);
    await Promise.resolve();

    controller.abort();

    await expectFailure(blocked, "CANCELLED");
    await first.adapter.collect(collectRequest(), new AbortController().signal);
    await expect(second.adapter.collect(collectRequest({
      external_task_ref: secondExternalTaskRef,
      task_id: OTHER_TASK_ID,
    }), new AbortController().signal)).resolves.toMatchObject({
      external_task_ref: secondExternalTaskRef,
      task_id: OTHER_TASK_ID,
    });
  });

  it("rejects stale or forged mapping ownership before network I/O", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const bindings = new WorkflowTaskBindingStore();
    await bindings.bind({
      adapter: ADAPTER,
      external_task_ref: REMOTE_TASK_ID,
      profile_id: PROFILE.profile_id,
      snapshot_id: SNAPSHOT_ID,
      submitted_at: new Date(1_752_000_000_000).toISOString(),
      task_id: OTHER_TASK_ID,
      workflow_digest: "d".repeat(64),
    });
    const { adapter } = await adapterFor(http, { bindings, bundle });
    const before = http.requests.length;

    await expectFailure(adapter.collect(collectRequest(), new AbortController().signal), "CONFIG_INVALID");
    expect(http.requests).toHaveLength(before);
  });

  it("returns local CAPABILITY_UNAVAILABLE for cancel with zero network calls", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const { adapter } = await adapterFor(http, { bundle });
    const before = http.requests.length;

    await expect(adapter.cancel(cancelRequest(), new AbortController().signal)).rejects.toMatchObject({
      failure: { code: "CAPABILITY_UNAVAILABLE" },
    });
    expect(http.requests).toHaveLength(before);
  });

  it("aborts stalled resource iteration, calls return once, and never uploads or creates", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    let enteredNext: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => { enteredNext = resolve; });
    const returned = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }));
    const stalled: ResolvedWorkflowResource = {
      content_type: "image/png",
      filename: "stalled.png",
      size: 4,
      stream: {
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              enteredNext?.();
              return new Promise<IteratorResult<Uint8Array>>(() => undefined);
            },
            return: returned,
          };
        },
      },
    };
    const { adapter } = await adapterFor(http, { bundle, resolveResource: () => Promise.resolve(stalled) });
    const controller = new AbortController();
    const submission = adapter.submit(submitRequest(), controller.signal);
    await entered;

    controller.abort();

    await expectFailure(submission, "CANCELLED");
    expect(returned).toHaveBeenCalledTimes(1);
    expect(http.requests.filter(({ path }) => path === "/task/openapi/upload")).toHaveLength(0);
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(0);
  });

  it("does not await stalled iterator cleanup or retain the provider permit", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    let enteredNext: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => { enteredNext = resolve; });
    const returned = vi.fn(() => new Promise<IteratorResult<Uint8Array>>(() => undefined));
    const stalled: ResolvedWorkflowResource = {
      content_type: "image/png",
      filename: "stalled.png",
      size: 4,
      stream: {
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              enteredNext?.();
              return new Promise<IteratorResult<Uint8Array>>(() => undefined);
            },
            return: returned,
          };
        },
      },
    };
    const first = await adapterFor(http, {
      bindings,
      bundle,
      clock,
      concurrency,
      resolveResource: () => Promise.resolve(stalled),
    });
    const second = await adapterFor(http, { bindings, bundle, clock, concurrency });
    const controller = new AbortController();
    const submission = first.adapter.submit(submitRequest(), controller.signal);
    await entered;

    controller.abort();

    const outcome = await Promise.race([
      submission.then(
        () => ({ kind: "resolved" as const }),
        (error: unknown) => ({ error, kind: "rejected" as const }),
      ),
      new Promise<{ readonly kind: "stalled" }>((resolve) => {
        setTimeout(() => resolve({ kind: "stalled" }), 75);
      }),
    ]);
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected") return;
    expect(outcome.error).toBeInstanceOf(ProviderOperationError);
    expect(outcome.error).toMatchObject({ failure: { code: "CANCELLED" } });
    expect(returned).toHaveBeenCalledTimes(1);

    http.responses.push(
      jsonResponse({ code: 0, data: { fileName: "api/opaque-provider-name.bin", fileType: "input" }, msg: "success" }),
      jsonResponse({ code: 0, data: { taskId: "1910246754753896451" }, msg: "success" }),
    );
    const otherResource = generationResourceRefSchema.parse({
      ...RESOURCE,
      id: "res_01j00000000000000000000001",
      task_id: OTHER_TASK_ID,
    });
    await expect(second.adapter.submit(submitRequest({
      resources: [otherResource],
      task_id: OTHER_TASK_ID,
    }), new AbortController().signal))
      .resolves.toMatchObject({ external_task_ref: "1910246754753896451" });
  });

  it("holds provider concurrency until terminal collection and then starts the next submission", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http, { includeResource: false });
    const clock = new TestClock();
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const bindings = new WorkflowTaskBindingStore();
    http.responses.push(
      jsonResponse({ code: 0, data: { taskId: REMOTE_TASK_ID }, msg: "success" }),
      jsonResponse({ code: 0, data: [{ fileType: "png", fileUrl: "https://signed.example/first.png" }], msg: "success" }),
      jsonResponse({ code: 0, data: { taskId: "1910246754753896451" }, msg: "success" }),
    );
    const first = await adapterFor(http, { bindings, bundle, clock, concurrency });
    const second = await adapterFor(http, { bindings, bundle, clock, concurrency });

    await first.adapter.submit(submitRequest({ resources: [] }), new AbortController().signal);
    const pendingSecond = second.adapter.submit(submitRequest({ resources: [], task_id: OTHER_TASK_ID }), new AbortController().signal);
    await Promise.resolve();
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(1);

    await first.adapter.collect(collectRequest(), new AbortController().signal);

    await expect(pendingSecond).resolves.toMatchObject({ external_task_ref: "1910246754753896451" });
    expect(http.requests.filter(({ path }) => path === "/task/openapi/create")).toHaveLength(2);
  });

  it.each(BUNDLE_TAMPERS)("rejects tampered $label before network at registration and adapter construction", async ({ apply }) => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const tampered = apply(bundle);
    const before = http.requests.length;

    expect(() => createRunningHubRegistration(
      PROFILE,
      [tampered],
      [SOURCE],
      registrationDependencies(),
    )).toThrow("RunningHub registration configuration is invalid");

    const clock = new TestClock();
    expect(() => new RunningHubWorkflowAdapter(PROFILE, MODEL, tampered, {
      bindings: new WorkflowTaskBindingStore(),
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      http,
      materializer: { materialize: () => Promise.resolve(ARTIFACT) },
      resources: { resolve: () => Promise.resolve(resource()) },
      snapshot_id: SNAPSHOT_ID,
    })).toThrow("RunningHub workflow adapter configuration is invalid");
    expect(http.requests).toHaveLength(before);
  });

  it("rejects a candidate when the currently approved source hash or workflow identity changed", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const changedHashResult = compileRunningHubSource({
      path: "runninghub/image_fixture.json",
      text: `{ "source": "runninghub", "workflow_id": "${SOURCE.source.workflow_id}" }`,
    });
    const changedIdentityResult = compileRunningHubSource({
      path: "runninghub/replacement_fixture.json",
      text: JSON.stringify(SOURCE.source),
    });
    const approvedSources: readonly CompiledRunningHubWorkflowSource[] = [
      {
        kind: changedHashResult.kind,
        source: changedHashResult.source,
        source_sha256: changedHashResult.source_sha256,
        workflow_id: changedHashResult.workflow_id,
      },
      {
        kind: changedIdentityResult.kind,
        source: changedIdentityResult.source,
        source_sha256: changedIdentityResult.source_sha256,
        workflow_id: changedIdentityResult.workflow_id,
      },
    ];
    const before = http.requests.length;

    for (const approvedSource of approvedSources) {
      expect(() => createRunningHubRegistration(
        PROFILE,
        [bundle],
        [approvedSource],
        registrationDependencies(),
      )).toThrow("RunningHub registration configuration is invalid");
    }
    expect(http.requests).toHaveLength(before);
  });

  it("registers immutable descriptors and a one-request non-executing metadata probe", async () => {
    const http = new FakeHttp();
    const bundle = await refreshedBundle(http);
    const before = http.requests.length;
    const connectionProbe = async (signal: AbortSignal): Promise<void> => {
      await refreshRunningHubWorkflow(
        PROFILE,
        SOURCE,
        SOURCE_DESCRIPTOR,
        { http },
        signal,
      );
    };
    http.responses.push(jsonResponse({
      code: 0,
      data: { prompt: prompt() },
      msg: "SUCCESS",
    }));

    const registration = createRunningHubRegistration(
      PROFILE,
      [bundle],
      [SOURCE],
      registrationDependencies(connectionProbe),
    );

    expect(() => createRunningHubRegistration(
      PROFILE,
      [bundle],
      [SOURCE],
      { ...registrationDependencies(), connectionProbe: undefined as never },
    )).toThrow("RunningHub registration configuration is invalid");
    expect(() => createRunningHubRegistration(
      PROFILE,
      [bundle],
      [],
      registrationDependencies(),
    )).toThrow("RunningHub registration configuration is invalid");
    expect(() => createRunningHubRegistration(
      { ...PROFILE, provider_id: "runninghub-other" },
      [bundle],
      [SOURCE],
      registrationDependencies(),
    )).toThrow("RunningHub registration configuration is invalid");
    expect(() => createRunningHubRegistration(
      PROFILE,
      [],
      [SOURCE],
      registrationDependencies(),
    )).toThrow("RunningHub registration configuration is invalid");

    expect(registration.workflows).toHaveLength(1);
    expect(registration.workflows[0]).toMatchObject({ supports_cancel: false });
    expect(Object.isFrozen(registration.workflows)).toBe(true);
    expect(registration.connection.mode).toBe("remote-safe");
    expect(Object.isFrozen(registration.connection)).toBe(true);
    const clock = new TestClock();
    const context = {
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: http as never,
      profile: PROFILE,
      snapshot_id: SNAPSHOT_ID,
    };
    expect(registration.createWorkflow?.(MODEL, bundle.descriptor, context))
      .toBeInstanceOf(RunningHubWorkflowAdapter);
    expect(() => registration.createWorkflow?.(
      { ...MODEL, version: "forged" },
      bundle.descriptor,
      context,
    )).toThrow("RunningHub registration configuration is invalid");
    expect(() => registration.createWorkflow?.(
      MODEL,
      bundle.descriptor,
      { ...context, profile: { ...PROFILE, display_name: "Forged" } },
    )).toThrow("RunningHub registration configuration is invalid");
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe connection");
    await expect(registration.connection.probe(new AbortController().signal)).resolves.toBeUndefined();
    expect(http.requests).toHaveLength(before + 1);
    expect(http.requests.at(-1)).toMatchObject({
      json: { workflowId: SOURCE.source.workflow_id },
      method: "POST",
      operation: "read",
      path: "/api/openapi/getJsonApiFormat",
    });
    expect(http.requests.some(({ path }) => path === "/task/openapi/create")).toBe(false);
  });
});
