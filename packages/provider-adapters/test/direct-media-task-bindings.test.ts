import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { generationArtifactRefSchema } from "@onepix/model-ports";
import {
  createDirectMediaParameterValidator,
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
  it("migrates a frozen BASE V1 binding through its exact retained V4 profile", async () => {
    const fixture = JSON.parse(await readFile(
      new URL("./fixtures/direct-media-task-binding-v1.json", import.meta.url),
      "utf8",
    )) as unknown;
    class FixturePersistence implements DirectMediaTaskBindingPersistence {
      document = structuredClone(fixture);

      async load(): Promise<unknown> {
        return structuredClone(this.document);
      }

      async update(transform: (current: unknown) => unknown): Promise<void> {
        this.document = structuredClone(transform(structuredClone(this.document)));
      }
    }
    const persistence = new FixturePersistence();
    const store = new DefaultDirectMediaTaskBindingStore(
      persistence,
      { isDurable: async () => true },
    );
    const retainedSnapshot = snapshot();
    const [migrated] = await store.findRecoverableByTaskSnapshot({
      snapshot: retainedSnapshot,
      task_id: TASK_ID,
    });

    expect(migrated).toMatchObject({
      identity: {
        profile_id: PROFILE_ID,
        snapshot_id: retainedSnapshot.snapshot_id,
      },
      profile: { value: profile() },
      schema_version: 2,
      state: "submitted",
    });
    expect(persistence.document).toMatchObject({ schema_version: 2 });
    const polling = await store.transition({
      expected_state: "submitted",
      identity: migrated!.identity,
      next_state: "polling",
    });
    await expect(store.complete({
      expected_state: "polling",
      identity: polling.identity,
      observation: {
        digest: "f".repeat(64),
        kind: "safe-failure",
        task_id: TASK_ID,
      },
    })).resolves.toMatchObject({ state: "polling" });

    persistence.document = structuredClone(fixture);
    const [cancelCandidate] = await store.findRecoverableByTaskSnapshot({
      snapshot: retainedSnapshot,
      task_id: TASK_ID,
    });
    const detached = await store.transition({
      expected_state: "submitted",
      identity: cancelCandidate!.identity,
      next_state: "detached",
    });
    await expect(store.complete({
      expected_state: "detached",
      identity: detached.identity,
      observation: {
        digest: "e".repeat(64),
        kind: "safe-failure",
        task_id: TASK_ID,
      },
    })).resolves.toMatchObject({ state: "detached" });

    const substitute = profile(model(), {
      profile_id: "provider_profile_01j00000000000000000000001",
    });
    persistence.document = structuredClone(fixture);
    await expect(store.findRecoverableByTaskSnapshot({
      snapshot: snapshot(substitute),
      task_id: TASK_ID,
    })).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID" },
    });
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
      load: async () => undefined,
      update: async (transform) => {
        transform(structuredClone(documents[Math.min(loads++, 1)]));
      },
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
        load: async () => undefined,
        update: async (transform) => { transform(document); },
      }, { isDurable: async () => true });
      await expect(
        store.findRecoverableByTaskSnapshot(query),
      ).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    }
    expect(getterCalls).toBe(0);
  });
});
