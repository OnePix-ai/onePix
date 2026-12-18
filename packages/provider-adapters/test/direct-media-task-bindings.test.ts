import { readFile } from "node:fs/promises";
import {createHash} from "node:crypto";
import {canonicalProviderJson} from "@onepix/provider-adapters";

import { describe, expect, it } from "vitest";

import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { generationArtifactRefSchema } from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
  createDashScopeBindings,
  createProfileFromTemplate,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskBindingDocument,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  DefaultDirectMediaTaskBindingStore,
  directMediaTaskBindingDigest,
  directMediaTaskIdentityKey,
  directMediaTaskModelDigest,
  directMediaTaskProfileDigest,
  requireDirectMediaTaskRecovery,
  transitionDirectMediaTaskRecovery,
  verifyDirectMediaTaskBindingDocument,
  verifyDirectMediaTaskCompletion,
  verifyDirectMediaTaskRecovery,
  verifyDirectMediaTaskTransition,
  type DirectMediaTaskBindInput,
  type DirectMediaTaskBindingStore,
  type DirectMediaTaskBindingPersistence,
  type DirectMediaTaskCompletion,
  type DirectMediaTaskIdentity,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskRecoveryQuery,
  type DirectMediaTaskTransition,
} from "@onepix/provider-adapters";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_direct_media_a" as const;

function model(overrides: Partial<ModelDescriptor> = {}): ModelDescriptor {
  const parameters = createDirectMediaParameterValidator({
    quality: { kind: "enum", values: ["standard", "high"] },
  });
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: ["text", "image"],
    model_id: "wan2.7-image",
    output_modalities: ["image"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: "2026-01-01",
    ...overrides,
  };
}

function profile(
  selectedModel: ModelDescriptor = model(),
  overrides: Partial<SafeProviderProfileV4> = {},
): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "dashscope",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://dashscope.aliyuncs.com",
      proxy: null,
    },
    limits: {
      concurrency: 2,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 3,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 2_000,
      total_timeout_ms: 120_000,
    },
    models: [selectedModel],
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
    template_id: "dashscope-media",
    template_version: 1,
    ...overrides,
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4 = profile()): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: selectedProfile.models[0]!.model_id,
        profile_id: selectedProfile.profile_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 7,
    agent_defaults: {},
    schema_version: 6,
  });
}

function bindInput(
  overrides: Partial<DirectMediaTaskBindInput> = {},
): DirectMediaTaskBindInput {
  const selectedModel = model();
  const selectedProfile = profile(selectedModel);
  return {
    credential_ref: CREDENTIAL_REF,
    external_task_ref: "dashscope/task-0001",
    model: selectedModel,
    profile: selectedProfile,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: "dashscope-image",
      output_policy: "dashscope-managed",
      protocol: "dashscope-image-2.7-async",
      provider_id: selectedModel.provider_id,
      submission: "async-task",
      supports_cancel: true,
      version: "1.0.0",
    }),
    snapshot: snapshot(selectedProfile),
    task_id: TASK_ID,
    ...overrides,
  };
}

function recovery(): DirectMediaTaskRecovery {
  return createDirectMediaTaskRecovery(bindInput());
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function identity(value: DirectMediaTaskRecovery = recovery()): DirectMediaTaskIdentity {
  return value.identity;
}

describe("direct media task recovery records", () => {
  it("creates one canonical schema-version-2 submitted record and deeply freezes it", () => {
    const value = recovery();

    expect(value).toMatchObject({
      credential_ref: CREDENTIAL_REF,
      identity: {
        external_task_ref: "dashscope/task-0001",
        model_id: "wan2.7-image",
        model_version: "2026-01-01",
        profile_id: PROFILE_ID,
        provider_id: "dashscope",
        task_id: TASK_ID,
      },
      schema_version: 2,
      state: "submitted",
    });
    expect(value.registry_snapshot.digest).toBe(
      value.registry_snapshot.snapshot_id.slice("provider_snapshot_".length),
    );
    expect(value.profile.digest).toBe(directMediaTaskProfileDigest(value.profile.value));
    expect(value.model.digest).toBe(directMediaTaskModelDigest(value.model.value));
    expect(value.binding_digest).toBe(directMediaTaskBindingDigest(value));
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.identity)).toBe(true);
    expect(Object.isFrozen(value.profile.value.models)).toBe(true);
    expect(Object.isFrozen(value.model.value.parameter_schema)).toBe(true);
    expect(Object.isFrozen(value.protocol.adapter)).toBe(true);
  });

  it("persists an exact execution operation while accepting legacy bindings without one", () => {
    const exact = createDirectMediaTaskRecovery({
      ...bindInput(),
      operation: "dashscope-image",
    });
    const legacy = recovery();

    expect(exact.operation).toBe("dashscope-image");
    expect(verifyDirectMediaTaskRecovery(structuredClone(exact)).operation).toBe(
      "dashscope-image",
    );
    expect(legacy).not.toHaveProperty("operation");
    expect(verifyDirectMediaTaskRecovery(structuredClone(legacy))).not.toHaveProperty(
      "operation",
    );
  });

  it("verifies all immutable digests and rejects modified profile, model, protocol, registry, or binding data", () => {
    const value = recovery();
    const profileTamper = clone(value);
    (profileTamper.profile.value as { display_name: string }).display_name = "Other";
    const modelTamper = clone(value);
    (modelTamper.model.value as { version: string }).version = "2026-02-01";
    const protocolTamper = clone(value);
    (protocolTamper.protocol as { output_policy: string }).output_policy = "same-origin";
    const registryTamper = clone(value);
    (registryTamper.registry_snapshot as { digest: string }).digest = "a".repeat(64);
    const bindingTamper = clone(value);
    (bindingTamper.identity as { task_id: string }).task_id = "task_direct_media_b";
    const stateTamper = clone(value);
    (stateTamper as { state: string }).state = "polling";

    for (const candidate of [
      profileTamper,
      modelTamper,
      protocolTamper,
      registryTamper,
      bindingTamper,
      stateTamper,
    ]) {
      expect(() => verifyDirectMediaTaskRecovery(candidate)).toThrow();
    }
  });

  it("requires an enabled exact snapshot member and rejects cross-provider or cross-model identities", () => {
    const base = bindInput();
    const otherModel = model({ model_id: "wan2.7-image-pro" });
    const otherProfile = profile(otherModel);

    expect(() => createDirectMediaTaskRecovery({
      ...base,
      model: otherModel,
    })).toThrow();
    expect(() => createDirectMediaTaskRecovery({
      ...base,
      profile: { ...base.profile, provider_id: "other" },
    } as never)).toThrow();
    expect(() => createDirectMediaTaskRecovery({
      ...base,
      snapshot: snapshot(otherProfile),
    })).toThrow();
    expect(() => createDirectMediaTaskRecovery({
      ...base,
      profile: { ...base.profile, enabled: false },
    })).toThrow();
  });

  it("persists only the exact credential reference and rejects native paths, raw payloads, secrets, and extra keys", () => {
    const value = recovery();
    const candidates = [
      { ...clone(value), native_path: "/Users/alice/output.png" },
      { ...clone(value), raw_payload: { status: "RUNNING" } },
      { ...clone(value), api_key: "sk-0123456789abcdefghijklmnop" },
      { ...clone(value), secret_key: "secret" },
      { ...clone(value), credential_ref: "sk-0123456789abcdefghijklmnop" },
      {
        ...clone(value),
        model: { ...clone(value.model), raw_response: {} },
      },
    ];

    for (const candidate of candidates) {
      expect(() => verifyDirectMediaTaskRecovery(candidate)).toThrow();
    }
    expect(JSON.stringify(value)).not.toMatch(
      /(?:api[_-]?key|secret[_-]?key|raw[_-]?(?:payload|response)|native[_-]?path)/iu,
    );
  });

  it("rejects accessors and proxies without invoking their traps", () => {
    let getterCalls = 0;
    const accessor = clone(recovery()) as object;
    Object.defineProperty(accessor, "state", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "submitted";
      },
    });
    const proxy = new Proxy(clone(recovery()), {
      get() {
        throw new Error("proxy trap must not run");
      },
    });

    expect(() => verifyDirectMediaTaskRecovery(accessor)).toThrow();
    expect(getterCalls).toBe(0);
    expect(() => verifyDirectMediaTaskRecovery(proxy)).toThrow();
  });
});

describe("direct media task binding documents and ownership", () => {
  it("sorts canonical records, deeply freezes the document, and rejects duplicate composite identities", () => {
    const first = recovery();
    const second = createDirectMediaTaskRecovery(bindInput({
      external_task_ref: "dashscope/task-0002",
      task_id: "task_direct_media_b",
    }));
    const document = createDirectMediaTaskBindingDocument([second, first]);

    expect(document.schema_version).toBe(2);
    expect(document.bindings.map(directMediaTaskIdentityKey)).toEqual([
      directMediaTaskIdentityKey(first),
      directMediaTaskIdentityKey(second),
    ]);
    expect(Object.isFrozen(document)).toBe(true);
    expect(Object.isFrozen(document.bindings)).toBe(true);
    expect(() => verifyDirectMediaTaskBindingDocument({
      bindings: [first, clone(first)],
      schema_version: 2,
    })).toThrow();
    expect(() => verifyDirectMediaTaskBindingDocument({
      bindings: [first],
      schema_version: 1,
    })).toThrow();
  });

  it("requires the full task, snapshot, provider, profile, model, protocol, and external identity", () => {
    const value = recovery();
    const document = createDirectMediaTaskBindingDocument([value]);
    expect(requireDirectMediaTaskRecovery(document, identity(value))).toBe(value);

    const mismatches: Partial<DirectMediaTaskIdentity>[] = [
      { task_id: "task_direct_media_b" },
      { snapshot_id: `provider_snapshot_${"a".repeat(64)}` },
      { provider_id: "other" },
      { profile_id: "provider_profile_01j00000000000000000000001" },
      { model_id: "wan2.7-image-pro" },
      { model_version: "2026-02-01" },
      { protocol_digest: "b".repeat(64) },
      { external_task_ref: "dashscope/task-9999" },
    ];
    for (const mismatch of mismatches) {
      expect(() => requireDirectMediaTaskRecovery(document, {
        ...identity(value),
        ...mismatch,
      })).toThrow();
    }
  });

  it("rejects non-canonical document keys and proxy records", () => {
    const value = recovery();
    expect(() => verifyDirectMediaTaskBindingDocument({
      bindings: [value],
      schema_version: 2,
      legacy: true,
    })).toThrow();
    expect(() => verifyDirectMediaTaskBindingDocument({
      bindings: [new Proxy(clone(value), {})],
      schema_version: 2,
    })).toThrow();
  });
});

describe("direct media task state and store port", () => {
  it("charges a download marker once to the same job's reserved space and rejects mismatched reservations", async () => {
    let document: unknown;
    const store = new DefaultDirectMediaTaskBindingStore({
      load: async () => document,
      update: async transform => { document = clone(transform(document)); },
    }, {isDurable: async () => true});
    const binding = bindInput({request_digest: "c".repeat(64)});
    const {external_task_ref: _ref, ...input} = binding;
    const reservation = await store.reserveSubmission(input);
    const accepted = await store.acceptSubmission(reservation, binding);
    const polling = await store.transition({
      identity: accepted.identity, expected_state: "submitted", next_state: "polling",
    });
    const before = clone(document);
    (document as {reservations: {task_id: string}[]}).reservations[0]!.task_id = "another_task";
    await expect(store.markDownloadFailed(polling)).rejects.toMatchObject({failure: {code: "CONFIG_INVALID"}});
    document = before;
    await store.markDownloadFailed(polling);
    const after = JSON.stringify(document, undefined, 2);
    expect(Buffer.byteLength(after)).toBeLessThanOrEqual(Buffer.byteLength(JSON.stringify(before, undefined, 2)));
    const marked = await store.require(polling.identity);
    expect(marked.download_failed).toBe(true);
    await store.markDownloadFailed(marked);
    expect(JSON.stringify(document, undefined, 2)).toEqual(after);
    await expect(store.markDownloadFailed(polling)).rejects.toMatchObject({failure: {code: "CONFIG_INVALID"}});
    const detached = await store.transition({
      identity: marked.identity, expected_state: "polling", next_state: "detached",
    });
    expect(detached).not.toHaveProperty("download_failed");
  });

  it("reserves space and checks durability for a video and its optional last frame on completion and recovery", async () => {
    const taskId = `task_${"x".repeat(4096)}`;
    const base = createProfileFromTemplate({alias: "Video", profile_id: PROFILE_ID, template_id: "dashscope-media"});
    const videoModel = base.models.find(entry => entry.model_id === "happywan")!;
    const selectedProfile = profile(videoModel, {endpoint: {kind: "https", proxy: null, origin: "https://llm-test.cn-beijing.maas.aliyuncs.com"}});
    const original = createProviderConfigSnapshot({schema_version: 6, revision: 1, agent_defaults: {}, defaults: {}, profiles: [selectedProfile]});
    const input = { task_id: taskId, credential_ref: CREDENTIAL_REF, request_digest: "c".repeat(64), model: videoModel,
      profile: selectedProfile, snapshot: original, protocol: createDashScopeBindings(selectedProfile)[0]!.protocol };
    const artifact = generationArtifactRefSchema.parse({schema_version:1, id:"art_01j00000000000000000000000", digest:"a".repeat(64), kind:"video", task_id:taskId});
    const frame = generationArtifactRefSchema.parse({...artifact, id:"art_01j00000000000000000000001", digest:"b".repeat(64), kind:"image"});
    const output = { artifact, last_frame: frame, width:1280, height:720, duration_seconds:5, kind:"video" as const, mime_type:"video/mp4" as const, task_id:taskId };
    let document: unknown;
    const durable = new Set([artifact.id]);
    const store = new DefaultDirectMediaTaskBindingStore(
      {load:async()=>document, update:async transform=>{document=structuredClone(transform(document));}},
      {isDurable:async observation => observation.kind === "output" && durable.has(observation.artifact.id)},
    );
    await store.withOutputHandoff({task_id:taskId,call_id:`provider_${"a".repeat(48)}`,request_digest:input.request_digest,provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(original)).digest("hex")}, async () => {
      const reservation = await store.reserveSubmission(input);
      expect.soft(reservation.completion_bytes).toBeGreaterThan(Buffer.byteLength(JSON.stringify(output)));
      const bound = await store.acceptSubmission(reservation, {...input, external_task_ref: "dashscope/happywan-task"});
      await store.transition({identity:bound.identity,expected_state:"submitted",next_state:"polling"});
      const completion = {identity:bound.identity,expected_state:"polling" as const,output,observation:{kind:"output" as const,artifact}};
      await expect(store.complete(completion)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
      expect((await store.require(bound.identity)).state).toBe("polling");
      durable.add(frame.id);
      await store.complete(completion);
      expect((await store.require(bound.identity)).output).toEqual(output);
      durable.delete(frame.id);
      await expect(store.require(bound.identity)).rejects.toMatchObject({failure:{code:"CONFIG_INVALID"}});
    });
  });

  it("acknowledges only the exact completed request, task, snapshot, external job, and output", async () => {
    let document:unknown;
    const store=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
    const bound=await store.withOutputHandoff({task_id:TASK_ID,call_id:`provider_${"a".repeat(48)}`,request_digest:"c".repeat(64),provider_snapshot_digest:createHash("sha256").update(canonicalProviderJson(bindInput().snapshot)).digest("hex")},()=>store.bind({...bindInput(),request_digest:"c".repeat(64)}));
    const polling=await store.transition({identity:bound.identity,expected_state:"submitted",next_state:"polling"});
    const output={artifact:generationArtifactRefSchema.parse({schema_version:1,id:"art_01j00000000000000000000000",digest:"a".repeat(64),kind:"image",task_id:TASK_ID}),height:2,width:3,kind:"image" as const,mime_type:"image/png" as const,task_id:TASK_ID};
    const completion={identity:polling.identity,expected_state:"polling" as const,output,observation:{kind:"output" as const,artifact:output.artifact}};
    // An output with no local facts cannot erase the last accepted identity.
    const {output:_output,...withoutOutput}=completion;
    await expect(store.complete(withoutOutput)).rejects.toBeDefined();
    await store.complete(completion);
    const completed=await store.require(bound.identity);
    for(const forged of [
      {...clone(completed),output:{...output,width:99}},
      {...clone(completed),request_digest:"e".repeat(64)},
      {...clone(completed),output:{...output,url:"https://result.invalid/file?secret=signed"}},
      {...clone(completed),state:"polling"},
      {...clone(completed),output:undefined},
    ])expect(()=>verifyDirectMediaTaskRecovery(forged)).toThrow();
    expect(JSON.stringify(completed)).not.toContain("https://result.invalid");
    const ack={identity:bound.identity,request_digest:"c".repeat(64),output};
    const mismatches=[
      {...ack,request_digest:"d".repeat(64)},
      {...ack,identity:{...ack.identity,task_id:"task_foreign"}},
      {...ack,identity:{...ack.identity,snapshot_id:`provider_snapshot_${"b".repeat(64)}`}},
      {...ack,identity:{...ack.identity,external_task_ref:"other-paid-job"}},
      {...ack,output:{...output,artifact:{...output.artifact,digest:"b".repeat(64)}}},
      {...ack,output:{...output,width:99}},
    ];
    for(const candidate of mismatches){await expect(store.acknowledge(candidate)).rejects.toBeDefined();expect(await store.require(bound.identity)).toMatchObject({state:"completed",output});}
    await store.acknowledge(ack);
    await expect(store.require(bound.identity)).rejects.toBeDefined();
  });

  it("reads empty current bindings for a modern optional-credential text profile without legacy projection or writes", async () => {
    const base = createProfileFromTemplate({
      alias: "Current onePix",
      profile_id: PROFILE_ID,
      template_id: "oneapi",
    });
    const selected = {
      profile_id: PROFILE_ID,
      provider_id: base.provider_id,
      model_id: base.models[0]!.model_id,
    };
    const current = createProviderConfigSnapshot({
      schema_version: 6,
      revision: 1,
      defaults: { text: selected },
      agent_defaults: { planning: selected },
      profiles: [{ ...base, enabled: true, credential_ref: CREDENTIAL_REF }],
    });
    let reads = 0;
    let writes = 0;
    const persistence = {
      load: async () => {
        reads += 1;
        return createDirectMediaTaskBindingDocument([]);
      },
      update: async (transform: (value: unknown) => unknown) => {
        writes += 1;
        transform(createDirectMediaTaskBindingDocument([]));
      },
    };
    const store = new DefaultDirectMediaTaskBindingStore(persistence, {
      isDurable: async () => true,
    });

    await expect(store.findRecoverableByTaskSnapshot({
      snapshot: current,
      task_id: TASK_ID,
    })).resolves.toEqual([]);
    expect(reads).toBe(1);
    expect(writes).toBe(0);
  });

  it("refuses a frozen legacy task binding without migrating or changing its original bytes", async () => {
    const original = await readFile(
      new URL("./fixtures/direct-media-task-binding-v1.json", import.meta.url),
      "utf8",
    );
    const fixture = JSON.parse(original) as unknown;
    let writes = 0;
    const store = new DefaultDirectMediaTaskBindingStore({
      load: async () => fixture,
      update: async () => { writes += 1; },
    }, { isDurable: async () => true });

    await expect(store.findRecoverableByTaskSnapshot({
      snapshot: snapshot(),
      task_id: TASK_ID,
    })).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(writes).toBe(0);
    expect(await readFile(
      new URL("./fixtures/direct-media-task-binding-v1.json", import.meta.url),
      "utf8",
    )).toBe(original);
  });

  it("allows only submitted to polling/detached and polling to detached transitions", () => {
    const value = recovery();
    const submittedToPolling: DirectMediaTaskTransition = {
      expected_state: "submitted",
      identity: identity(value),
      next_state: "polling",
    };
    const polling = transitionDirectMediaTaskRecovery(value, submittedToPolling);
    const detached = transitionDirectMediaTaskRecovery(polling, {
      expected_state: "polling",
      identity: identity(value),
      next_state: "detached",
    });

    expect(polling.state).toBe("polling");
    expect(detached.state).toBe("detached");
    expect(detached.binding_digest).not.toBe(value.binding_digest);
    expect(detached.binding_digest).toBe(directMediaTaskBindingDigest(detached));
    expect(Object.isFrozen(detached)).toBe(true);
    expect(verifyDirectMediaTaskTransition({
      expected_state: "submitted",
      identity: identity(value),
      next_state: "detached",
    }).next_state).toBe("detached");

    for (const transition of [
      { expected_state: "submitted", next_state: "submitted" },
      { expected_state: "polling", next_state: "submitted" },
      { expected_state: "polling", next_state: "polling" },
      { expected_state: "detached", next_state: "submitted" },
      { expected_state: "detached", next_state: "polling" },
      { expected_state: "detached", next_state: "detached" },
    ] as const) {
      expect(() => verifyDirectMediaTaskTransition({
        ...transition,
        identity: identity(value),
      })).toThrow();
    }
    expect(() => transitionDirectMediaTaskRecovery(polling, submittedToPolling)).toThrow();
  });

  it("requires a task-owned durable output or safe-failure observation before completion", () => {
    const value = recovery();
    const output: DirectMediaTaskCompletion = {
      expected_state: "submitted",
      identity: identity(value),
      observation: {
        artifact: generationArtifactRefSchema.parse({
          digest: "a".repeat(64),
          id: "art_01j00000000000000000000000",
          kind: "image",
          schema_version: 1,
          task_id: TASK_ID,
        }),
        kind: "output",
      },
    };
    expect(verifyDirectMediaTaskCompletion(output)).toEqual(output);
    expect(verifyDirectMediaTaskCompletion({
      expected_state: "detached",
      identity: identity(value),
      observation: {
        digest: "b".repeat(64),
        kind: "safe-failure",
        task_id: TASK_ID,
      },
    }).observation.kind).toBe("safe-failure");
    expect(() => verifyDirectMediaTaskCompletion({
      ...output,
      observation: {
        ...output.observation,
        artifact: {
          ...generationArtifactRefSchema.parse({
            digest: "a".repeat(64),
            id: "art_01j00000000000000000000000",
            kind: "image",
            schema_version: 1,
            task_id: TASK_ID,
          }),
          task_id: "task_direct_media_b",
        },
      },
    })).toThrow();
    expect(() => verifyDirectMediaTaskCompletion({
      expected_state: "submitted",
      identity: identity(value),
    })).toThrow();
  });

  it("defines exact bind, require, compare-and-swap transition, and completion boundaries", async () => {
    const value = recovery();
    const store: DirectMediaTaskBindingStore = {
      bind: async (input) => createDirectMediaTaskRecovery(input),
      complete: async (input) => {
        verifyDirectMediaTaskCompletion(input);
        return value;
      },
      findRecoverableByTaskSnapshot: async () => Object.freeze([value]),
      require: async (input) => requireDirectMediaTaskRecovery(
        createDirectMediaTaskBindingDocument([value]),
        input,
      ),
      transition: async (input) => transitionDirectMediaTaskRecovery(value, input),
    };

    await expect(store.bind(bindInput())).resolves.toEqual(value);
    await expect(store.require(identity(value))).resolves.toBe(value);
    await expect(store.transition({
      expected_state: "submitted",
      identity: identity(value),
      next_state: "polling",
    })).resolves.toMatchObject({ state: "polling" });
    await expect(store.complete({
      expected_state: "submitted",
      identity: identity(value),
      observation: {
        digest: "b".repeat(64),
        kind: "safe-failure",
        task_id: TASK_ID,
      },
    })).resolves.toBe(value);
  });

  it("persists owned CAS transitions and removes a record only with a terminal observation", async () => {
    class MemoryPersistence implements DirectMediaTaskBindingPersistence {
      document: unknown;

      async load(): Promise<unknown | undefined> {
        return structuredClone(this.document);
      }

      async update(
        transform: (current: unknown | undefined) => unknown,
      ): Promise<void> {
        this.document = structuredClone(transform(structuredClone(this.document)));
      }
    }

    const persistence = new MemoryPersistence();
    let terminalObservationIsDurable = false;
    const store = new DefaultDirectMediaTaskBindingStore(persistence, {
      isDurable: async () => terminalObservationIsDurable,
    });
    const input = bindInput();
    const bound = await store.bind(input);

    await expect(store.bind(input)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(store.require(bound.identity)).resolves.toEqual(bound);
    const polling = await store.transition({
      expected_state: "submitted",
      identity: bound.identity,
      next_state: "polling",
    });
    await expect(store.transition({
      expected_state: "submitted",
      identity: bound.identity,
      next_state: "detached",
    })).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    const completion: DirectMediaTaskCompletion = {
      expected_state: "polling",
      identity: polling.identity,
      observation: {
        digest: "c".repeat(64),
        kind: "safe-failure",
        task_id: TASK_ID,
      },
    };
    await expect(store.complete(completion)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
    await expect(store.require(bound.identity)).resolves.toMatchObject({
      state: "polling",
    });
    terminalObservationIsDurable = true;
    await expect(store.complete(completion)).resolves.toMatchObject({
      state: "polling",
    });
    await expect(store.require(bound.identity)).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
  });

  it("loads and revalidates fresh recoverable records for one task and snapshot", async () => {
    const submitted = recovery();
    const pollingBase = createDirectMediaTaskRecovery(bindInput({
      external_task_ref: "dashscope/task-0002",
    }));
    const polling = transitionDirectMediaTaskRecovery(pollingBase, {
      expected_state: "submitted",
      identity: pollingBase.identity,
      next_state: "polling",
    });
    const detachedBase = createDirectMediaTaskRecovery(bindInput({
      external_task_ref: "dashscope/task-detached",
    }));
    const detached = transitionDirectMediaTaskRecovery(detachedBase, {
      expected_state: "submitted",
      identity: detachedBase.identity,
      next_state: "detached",
    });
    const crossSnapshotProfile = profile(model(), { display_name: "Other snapshot" });
    const crossSnapshot = createDirectMediaTaskRecovery(bindInput({
      external_task_ref: "dashscope/task-cross-snapshot",
      profile: crossSnapshotProfile,
      snapshot: snapshot(crossSnapshotProfile),
    }));
    const documents = [
      createDirectMediaTaskBindingDocument([]),
      createDirectMediaTaskBindingDocument([
        submitted,
        polling,
        detached,
        crossSnapshot,
      ]),
    ];
    let loads = 0;
    const store = new DefaultDirectMediaTaskBindingStore({
      load: async () => structuredClone(documents[Math.min(loads++, 1)]),
      update: async () => { throw new Error("recovery_must_be_read_only"); },
    }, { isDurable: async () => true });
    const query: DirectMediaTaskRecoveryQuery = {
      snapshot: bindInput().snapshot,
      task_id: TASK_ID,
    };

    const empty = await store.findRecoverableByTaskSnapshot(query);
    const matches = await store.findRecoverableByTaskSnapshot(query);

    expect(empty).toEqual([]);
    expect(Object.isFrozen(empty)).toBe(true);
    expect(matches).toHaveLength(2);
    expect(matches.map((candidate) => candidate.state)).toEqual([
      "submitted",
      "polling",
    ]);
    expect(Object.isFrozen(matches)).toBe(true);
    expect(matches.every(Object.isFrozen)).toBe(true);
    expect(loads).toBe(2);
  });

  it("fails closed on malformed or duplicate persisted recovery documents", async () => {
    const value = recovery();
    let getterCalls = 0;
    const accessor = structuredClone(value) as object;
    Object.defineProperty(accessor, "state", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "submitted";
      },
    });
    const malformedDocuments: unknown[] = [
      { bindings: [accessor], schema_version: 2 },
      { bindings: [new Proxy(structuredClone(value), {})], schema_version: 2 },
      Object.assign({ bindings: [value], schema_version: 2 }, {
        [Symbol("hidden")]: true,
      }),
      { bindings: [value, structuredClone(value)], schema_version: 2 },
    ];
    const query = {
      snapshot: bindInput().snapshot,
      task_id: TASK_ID,
    };

    for (const document of malformedDocuments) {
      const store = new DefaultDirectMediaTaskBindingStore({
        load: async () => document,
        update: async () => { throw new Error("recovery_must_be_read_only"); },
      }, { isDurable: async () => true });
      await expect(
        store.findRecoverableByTaskSnapshot(query),
      ).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(getterCalls).toBe(0);
  });
});
