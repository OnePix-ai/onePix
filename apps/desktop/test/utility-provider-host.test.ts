import {createAgentRuntimeFactory,creationModelIdentitySchema} from "../src/utility/agent/runtime-factory.js";
import {createHash} from "node:crypto";
import {provenEvaluationProfile} from "./utility/evaluation-model-capability-fixture.js";
import {
  ProviderOperationError,
  type CredentialLease,
  type CredentialResolverPort,
  type ProviderConfigSnapshot,
  type ProviderProfileId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  createProfileFromTemplate,
  createTokenPlanRegistration,
  createArkAgentPlanRegistration,
  createArkAgentPlanBindings,
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDormantLlmRegistration,
  createProviderConfigSnapshot,
  listTtsProviderBindings,
  listLlmProtocolBindings,
  modelCapabilityFingerprint,
  listTokenPlanReviewedModelDescriptors,
  parseTokenPlanOpenAiModelCatalog,
  ProviderConcurrencyRegistry,
  type DirectSpeechAudioFinalizerPort,
  type DirectMediaTaskRecovery,
  type DirectTtsHttpTransport,
  type ProviderAdapterRegistration,
  type ProviderSemaphoreClock,
  type DirectMediaResourceResolver,
} from "@onepix/provider-adapters";
import * as publicProviderAdapters from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";
import { describe, expect, it, vi } from "vitest";

import {
  UtilityProviderHost,
  type UtilityProviderHostDependencies,
} from "../src/utility/provider/host.js";
import { createUtilityLlmModelRefresher } from
  "../src/utility/provider/llm-composition.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";

const ADAPTER = { id: "openai-compatible", version: "1.0.0" } as const;
const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const DORMANT_PROFILE_ID =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;
const PREPARED_IDS = [
  "provider_prepared_01j00000000000000000000000",
  "provider_prepared_01j00000000000000000000001",
  "provider_prepared_01j00000000000000000000002",
  "provider_prepared_01j00000000000000000000003",
] as const;

const NAMED_LLM_BINDINGS = listLlmProtocolBindings();
const DIRECT_TTS_BINDINGS = listTtsProviderBindings().filter(
  (binding) =>
    binding.kind === "direct-http" &&
    binding.provider_id !== "aliyun-token-plan" && binding.provider_id !== "dashscope",
);

function indexedId(prefix: "credential" | "provider_profile", index: number): string {
  return `${prefix}_01j${String(index).padStart(23, "0")}`;
}

function namedLlmProfile(index: number, enabled: boolean): SafeProviderProfileV4 {
  const binding = NAMED_LLM_BINDINGS[index]!;
  const created = createProfileFromTemplate({
    alias: `LLM ${index + 1}`,
    profile_id: indexedId("provider_profile", index + 100),
    template_id: binding.template_id,
  });
  if (!enabled) return created;

  const profile = {
    ...created,
    config: binding.provider_id === "cloudflare-workers-ai"
      ? { ...created.config, account_id: "utility-account" }
      : created.config,
    enabled: true,
    endpoint: binding.provider_id === "azure-openai"
      ? {
        kind: "https" as const,
        origin: "https://utility.openai.azure.com",
        proxy: null,
      }
      : created.endpoint,
    models: created.models.slice(0, 1).map((modelValue) => ({
      ...modelValue,
      model_id: `utility-model-${index + 1}`,
      verified: true,
    })),
  };
  return created.credential_kind === "none"
    ? assertProfileMatchesTemplate(profile)
    : assertProfileMatchesTemplate({
      ...profile,
      credential_ref: indexedId("credential", index + 100),
    });
}

function namedLlmSnapshot(
  revision: number,
  enabled: boolean,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: NAMED_LLM_BINDINGS.map((_, index) => namedLlmProfile(index, enabled)),
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function directTtsProfile(index: number, enabled: boolean): SafeProviderProfileV4 {
  const binding = DIRECT_TTS_BINDINGS[index]!;
  const created = createProfileFromTemplate({
    alias: `Speech ${index + 1}`,
    profile_id: indexedId("provider_profile", index + 700),
    template_id: binding.template_id,
  });
  if (!enabled) return created;
  return assertProfileMatchesTemplate({
    ...created,
    ...(created.credential_kind === "none"
      ? {}
      : { credential_ref: indexedId("credential", index + 700) }),
    enabled: true,
    ...(binding.provider_id === "azure-ai-speech"
      ? {
          endpoint: {
            kind: "https" as const,
            origin: "https://utility.tts.speech.microsoft.com",
            proxy: null,
          },
        }
      : {}),
  });
}

function snapshot(revision: number, modelId = `fixture-text-${revision}`): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      text: {
        model_id: modelId,
        profile_id: PROFILE_ID,
        provider_id: "fixture-provider",
      },
    },
    profiles: [{
      adapter: ADAPTER,
      alias: "Fixture Text",
      config: {},
      credential_kind: "bearer",
      credential_ref: "credential_01j00000000000000000000000",
      display_name: "Fixture Text",
      enabled: true,
      limits: {
        concurrency: 1,
        connect_timeout_ms: 100,
        first_byte_timeout_ms: 100,
        idle_timeout_ms: 100,
        max_attempts: 1,
        retry_base_delay_ms: 1,
        retry_max_delay_ms: 1,
        total_timeout_ms: 100,
      },
      models: [{
        adapter: ADAPTER,
        capabilities: ["text"],
        input_modalities: ["text"],
        model_id: modelId,
        output_modalities: ["text", "json"],
        parameter_schema: {},
        provider_id: "fixture-provider",
        verified: true,
        version: "2026-07-29",
      }],
      endpoint: { kind: "https", origin: "https://fixture.example", proxy: null },
      profile_id: PROFILE_ID,
      provider_id: "fixture-provider",
      result_origins: ["https://fixture.example"],
      template_id: "openai-compatible",
      template_version: 1,
    }],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

const SNAPSHOT_A = snapshot(1);
const SNAPSHOT_B = snapshot(2);
const AGENT_SNAPSHOT_A = createProviderConfigSnapshot({
  agent_defaults: { planning: SNAPSHOT_A.defaults.text },
  defaults: SNAPSHOT_A.defaults,
  profiles: SNAPSHOT_A.profiles,
  revision: 3,
  schema_version: 6,
});
const DIRECT_PARAMETERS = createDirectMediaParameterValidator({});
const DIRECT_MODEL = Object.freeze({
  adapter: { id: "openai-image", version: "1.0.0" },
  capabilities: ["image" as const],
  input_modalities: ["text" as const, "image" as const],
  model_id: "gpt-image-2",
  output_modalities: ["image" as const],
  parameter_schema: DIRECT_PARAMETERS.parameter_schema,
  provider_id: "openai-image",
  verified: true,
  version: "2026-04-21",
});
const DIRECT_BINDING = createDirectMediaModelBinding({
  model: DIRECT_MODEL,
  parameters: DIRECT_PARAMETERS,
  profile_id: "provider_profile_01j00000000000000000000002",
  protocol: createDirectMediaProtocolBinding({
    adapter: DIRECT_MODEL.adapter,
    capability: "image",
    input_roles: ["reference_image"],
    model_id: DIRECT_MODEL.model_id,
    model_version: DIRECT_MODEL.version,
    operation: "openai-image",
    output_policy: "base64-only",
    protocol: "openai-image-v1-sync",
    provider_id: DIRECT_MODEL.provider_id,
    submission: "synchronous",
    supports_cancel: false,
    version: "1.0.0",
  }),
});
const DIRECT_PROFILE = Object.freeze({
  adapter: DIRECT_MODEL.adapter,
  alias: "OpenAI Image",
  config: {},
  credential_kind: "bearer" as const,
  credential_ref: "credential_01j00000000000000000000001",
  display_name: "OpenAI Image",
  enabled: true,
  endpoint: { kind: "https" as const, origin: "https://api.openai.com", proxy: null },
  limits: SNAPSHOT_A.profiles[0]!.limits,
  models: [DIRECT_MODEL],
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "openai-image",
  result_origins: [],
  template_id: "openai-image",
  template_version: 1,
} satisfies SafeProviderProfileV4);
const DIRECT_SNAPSHOT_A = createProviderConfigSnapshot({
  defaults: { image: {
    model_id: DIRECT_MODEL.model_id,
    profile_id: DIRECT_PROFILE.profile_id,
    provider_id: DIRECT_MODEL.provider_id,
  } },
  profiles: [DIRECT_PROFILE],
  revision: 20,
  agent_defaults: {},
  schema_version: 6,
});
const DIRECT_SNAPSHOT_B = createProviderConfigSnapshot({
  defaults: DIRECT_SNAPSHOT_A.defaults,
  profiles: DIRECT_SNAPSHOT_A.profiles,
  revision: 21,
  agent_defaults: {},
  schema_version: 6,
});
const INCOMPATIBLE_CREDENTIAL_SNAPSHOT = createProviderConfigSnapshot({
  defaults: SNAPSHOT_A.defaults,
  profiles: [{
    ...SNAPSHOT_A.profiles[0]!,
    credential_kind: "kling-access-secret",
  }],
  revision: 3,
  agent_defaults: {},
  schema_version: 6,
});
const INVALID_SNAPSHOT = {
  ...SNAPSHOT_B,
  snapshot_id: SNAPSHOT_A.snapshot_id,
} as ProviderConfigSnapshot;

const { credential_ref: _fixtureCredential, ...DORMANT_BASE_PROFILE } =
  SNAPSHOT_A.profiles[0]!;
const DORMANT_RUNNINGHUB_PROFILE = {
  ...DORMANT_BASE_PROFILE,
  adapter: { id: "runninghub", version: "1.0.0" },
  alias: "RunningHub Workflows",
  display_name: "RunningHub Workflows",
  enabled: false,
  endpoint: { kind: "https", origin: "https://www.runninghub.cn", proxy: null },
  models: [{
    ...SNAPSHOT_A.profiles[0]!.models[0]!,
    adapter: { id: "runninghub", version: "1.0.0" },
    capabilities: ["workflow"],
    input_modalities: ["text", "image", "audio", "video"],
    model_id: "workflow-runtime",
    output_modalities: ["image", "audio", "video"],
    provider_id: "runninghub",
    verified: false,
    version: "1.0.0",
  }],
  profile_id: DORMANT_PROFILE_ID,
  provider_id: "runninghub",
  result_origins: ["https://www.runninghub.cn"],
  template_id: "runninghub",
} as const;

const SNAPSHOT_WITH_DORMANT_RUNNINGHUB = createProviderConfigSnapshot({
  defaults: SNAPSHOT_A.defaults,
  profiles: [...SNAPSHOT_A.profiles, DORMANT_RUNNINGHUB_PROFILE],
  revision: 3,
  agent_defaults: {},
  schema_version: 6,
});

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 0;
  timeoutCalls = 0;
  clearTimeout(): void {}
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    this.timeoutCalls += 1;
    return setTimeout(callback, delayMs);
  }
}

class ScriptedHttp {
  readonly requests: ProviderHttpRequestInput[] = [];
  operation: (
    request: ProviderHttpRequestInput,
    signal: AbortSignal,
  ) => Promise<ProviderHttpResponse> = async () => ({
    body: new TextEncoder().encode(JSON.stringify({
      data: [{ id: SNAPSHOT_A.profiles[0]!.models[0]!.model_id, object: "model" }],
      object: "list",
    })),
    headers: {},
    status: 200,
  });

  async request(
    request: ProviderHttpRequestInput,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    this.requests.push(request);
    return this.operation(request, signal);
  }
}

const credentialResolver: CredentialResolverPort = {
  async resolve(): Promise<CredentialLease> {
    throw new Error("The transport seam owns this test boundary");
  },
};

function hostHarness(options: {
  clock?: ManualClock;
  credentialResolver?: CredentialResolverPort;
  directSpeech?: {
    readonly finalizer: DirectSpeechAudioFinalizerPort;
    readonly http: DirectTtsHttpTransport;
  };
  http?: ScriptedHttp;
  removalReservations?: ProviderRemovalReservationBarrier;
  withTokenPlanDirectMedia?: boolean;
  workflows?:UtilityProviderHostDependencies["workflows"];
  directMedia?: UtilityProviderHostDependencies["directMedia"];
  textImageResources?: DirectMediaResourceResolver;
} = {}) {
  const clock = options.clock ?? new ManualClock();
  const http = options.http ?? new ScriptedHttp();
  const directSpeech = options.directSpeech ??
    (options.withTokenPlanDirectMedia === true
      ? {
          finalizer: {
            async finalize(): Promise<never> {
              throw new Error("Token Plan Speech is outside this Host Text test");
            },
          },
          http: {
            async request(): Promise<never> {
              throw new Error("Token Plan Speech is outside this Host Text test");
            },
          },
        }
      : undefined);
  let idIndex = 0;
  let transportConstructions = 0;
  const dependencies: UtilityProviderHostDependencies = {
    clock,
    ...(options.workflows?{workflows:options.workflows}:{}),
    credentialResolver: options.credentialResolver ?? credentialResolver,
    createHttpTransport() {
      transportConstructions += 1;
      return http as unknown as ProviderHttpTransport;
    },
    ...(options.withTokenPlanDirectMedia === true
      ? {
          directMedia: {
            createRegistration(input) {
              return createTokenPlanRegistration({
                clock,
                concurrency: input.concurrency,
                http: input.http,
                profile: input.profile,
                snapshot_id: input.snapshot.snapshot_id,
                ...(input.speech === undefined ? {} : { speech: input.speech }),
                vision: {
                  http: {
                    async request(): Promise<ProviderHttpResponse> {
                      throw new Error("Vision is outside this Host Text test");
                    },
                  },
                  resources: {
                    async resolve() {
                      throw new Error("Vision is outside this Host Text test");
                    },
                  },
                },
              });
            },
            async recover() { return undefined; },
            validate() {},
          },
        }
      : {}),
    ...(options.directMedia === undefined ? {} : { directMedia: options.directMedia }),
    ...(options.textImageResources === undefined ? {} : { textImageResources: options.textImageResources }),
    ...(directSpeech === undefined ? {} : { directSpeech }),
    ids: {
      preparedProviderRegistryId: () => PREPARED_IDS[idIndex++]!,
    },
    ...(options.removalReservations === undefined
      ? {}
      : { removalReservations: options.removalReservations }),
  };
  return {
    clock,
    host: new UtilityProviderHost(dependencies),
    http,
    transportConstructions: () => transportConstructions,
  };
}

function directRegistration(profile: SafeProviderProfileV4): ProviderAdapterRegistration {
  return Object.freeze({
    connection: Object.freeze({ mode: "local-validation" as const }),
    createImage() {
      throw new TypeError("Direct image execution is outside this host test");
    },
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities: Object.freeze(["image" as const]),
      config_schema_version: 1 as const,
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(["https" as const]),
    }),
    directMediaBindings: Object.freeze([DIRECT_BINDING]),
    dispose() {},
    models: profile.models,
    profile_id: profile.profile_id,
  });
}

function directHostHarness() {
  const clock = new ManualClock();
  const http = new ScriptedHttp();
  const lifecycle: string[] = [];
  let idIndex = 0;
  let recovered: DirectMediaTaskRecovery | undefined;
  const host = new UtilityProviderHost({
    clock,
    credentialResolver,
    createHttpTransport: () => http as unknown as ProviderHttpTransport,
    directMedia: {
      createRegistration(input) {
        lifecycle.push(`register:${input.snapshot.snapshot_id}:${input.profile.profile_id}`);
        recovered = input.recovery;
        return directRegistration(input.profile);
      },
      async recover(taskId, snapshotValue) {
        lifecycle.push(`recover:${taskId}:${snapshotValue.snapshot_id}`);
        return undefined;
      },
      validate(profile, snapshotValue) {
        lifecycle.push(`validate:${snapshotValue.snapshot_id}:${profile.profile_id}`);
      },
    },
    ids: {
      preparedProviderRegistryId: () => PREPARED_IDS[idIndex++]!,
    },
  });
  return { host, http, lifecycle, recovered: () => recovered };
}

describe("UtilityProviderHost", () => {
  it("keeps a pinned task's provider and credential usable when the current provider is removed", async () => {
    const barrier = new ProviderRemovalReservationBarrier({
      nextReservationId: () => "provider_removal_01j00000000000000000000000",
      references: { hasProfileReferences: async () => false, hasCredentialReferences: async () => false },
      reservationTimeoutMs: 1_000,
      timer: { clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>), setTimeout },
    });
    const http = new ScriptedHttp();
    const { host } = hostHarness({ http, removalReservations: barrier });
    const selection = SNAPSHOT_A.defaults.text!;
    const credential = SNAPSHOT_A.profiles[0]!.credential_ref!;
    const removed = createProviderConfigSnapshot({
      agent_defaults: {}, defaults: {}, profiles: [], revision: 2, schema_version: 6,
    });
    const dispatch = Promise.withResolvers<ProviderHttpRequestInput>();
    const response = Promise.withResolvers<ProviderHttpResponse>();
    http.operation = (request) => {
      dispatch.resolve(request);
      return response.promise;
    };
    const reply: ProviderHttpResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Original provider stayed usable" } }],
        model: selection.model_id,
      })),
      headers: {}, status: 200,
    };
    await host.applyStartupSnapshot(SNAPSHOT_A);
    const original = host.retainCurrent();
    const generate = (correlation_id: string) => original.resolveText(selection).generate({
      correlation_id, task_id: "task_01j00000000000000000000000", selection,
      prompt: "Continue", max_output_tokens: 64, temperature: 0, response_format: "text",
    }, new AbortController().signal);
    const pending = generate("correlation_01j00000000000000000000000");
    try {
      await Promise.race([dispatch.promise, pending.then(() => { throw new Error("Expected an in-flight request"); })]);
      const candidate = await host.prepareSnapshot(removed);
      await host.activatePrepared(candidate.prepared_id);
      const current = host.retainCurrent();
      try { expect(current.catalog).toEqual([]); } finally { current.release(); }
      await expect(barrier.reserveCredential(credential, [])).resolves.toEqual({ referenced: true });

      response.resolve(reply);
      await expect(pending).resolves.toMatchObject({ response: "Original provider stayed usable" });
      await expect(generate("correlation_01j00000000000000000000001"))
        .resolves.toMatchObject({ response: "Original provider stayed usable" });
      expect(http.requests.map((request) => request.credential?.credential_ref)).toEqual([credential, credential]);
      await expect(barrier.reserveCredential(credential, [])).resolves.toEqual({ referenced: true });
    } finally {
      response.resolve(reply);
      await pending.catch(() => undefined);
      original.release();
      host.dispose();
    }
    const reservation = await barrier.reserveCredential(credential, []);
    expect(reservation).toMatchObject({ referenced: false, reservation_id: expect.any(String) });
    barrier.release(reservation.reservation_id!);
  });

  it("scopes recoverable fresh video to the original Ark Agent Plan Seedance reference request", async () => {
    const created = createProfileFromTemplate({ alias: "Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const profile = { ...created, enabled: true, credential_ref: "credential_01j00000000000000000000000",
      models: created.models.filter(row => row.model_id === "doubao-seedance-2.0" || row.model_id === "doubao-seedance-2.5") };
    const original = createProviderConfigSnapshot({ schema_version: 6, revision: 120, profiles: [profile], defaults: {}, agent_defaults: {} });
    const task_id = "task_01j00000000000000000000000", adapter = { id: "volcengine-agent-plan", version: "1.0.0" };
    const request = { task_id, selection: { profile_id: PROFILE_ID, provider_id: "volcengine-agent-plan", model_id: "doubao-seedance-2.0" },
      width: 1080, height: 1920, correlation_id: "correlation_01j00000000000000000000000", prompt: "Fictional reference", parameters: { duration: 9 },
      inputs: [{ kind: "reference_image", resource: { task_id, schema_version: 1, id: "res_01j00000000000000000000000", digest: "a".repeat(64) } }] };
    const output = { task_id, adapter, diagnostics: [], width: 1080, height: 1920, duration_seconds: 9, mime_type: "video/mp4",
      artifact: { task_id, schema_version: 1, id: "art_01j00000000000000000000000", digest: "b".repeat(64), kind: "video" } };
    const generate = vi.fn(async () => output as never), scoped: unknown[] = [];
    const recover = vi.fn(async () => undefined);
    const { host, http } = hostHarness({ directMedia: { recover, validate() {}, createRegistration(input) {
      scoped.push(input.recoverable_fresh_submission);
      const registration = createArkAgentPlanRegistration(input.profile, createArkAgentPlanBindings(input.profile), {
        clock: new ManualClock(), concurrency: input.concurrency, http: input.http, snapshot_id: input.snapshot.snapshot_id,
      });
      return { ...registration, createVideo: () => ({ generate }) };
    } } });
    try {
      const signal = new AbortController().signal;
      await expect(host.generateRecoverableArkVideo({ snapshot: original, request }, signal)).resolves.toEqual(output);
      await expect(host.generateRecoverableArkVideo({ snapshot: original, request: { ...request, selection: { ...request.selection, model_id: "doubao-seedance-2.5" } } }, signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      await expect(host.generateRecoverableArkVideo({ snapshot: original, request: { ...request, inputs: [] } }, signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      expect(scoped).toEqual([true]);
      expect(generate).toHaveBeenCalledOnce();
      expect(recover).not.toHaveBeenCalled();
      expect(http.requests).toEqual([]);
    } finally { host.dispose(); }
  });

  it("restores an exact Creator snapshot without filling catalog defaults into its runtime identity", async () => {
    const created = createProfileFromTemplate({ alias: "Captured Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const { model_catalog_edition: _edition, ...config } = created.config;
    const profile = provenEvaluationProfile({ ...created, config, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: created.models.filter(model => model.model_id === "deepseek-v4.1-flash") });
    const original = createProviderConfigSnapshot({ schema_version: 6, revision: 119, profiles: [profile], defaults: {}, agent_defaults: {} });
    const selection = { profile_id: PROFILE_ID, provider_id: "volcengine-agent-plan", model_id: "deepseek-v4.1-flash" };
    const identity = creationModelIdentitySchema.parse({ schema_version: 1, reasoning_mode: "auto", selection, provider_snapshot: original, snapshot_id: original.snapshot_id,
      model_digest: createHash("sha256").update(`${PROFILE_ID}\0volcengine-agent-plan\0deepseek-v4.1-flash\0${original.snapshot_id}`).digest("hex") });
    const { host, http } = hostHarness({ directMedia: {
      createRegistration(input) { return createArkAgentPlanRegistration(input.profile, createArkAgentPlanBindings(input.profile), {
        clock: new ManualClock(), concurrency: input.concurrency, http: input.http, snapshot_id: input.snapshot.snapshot_id,
      }); },
      async recover() { return undefined; }, validate() {},
    } });
    try {
      await host.applyStartupSnapshot(SNAPSHOT_A);
      const factory = createAgentRuntimeFactory({ executionMode: "development", providerHost: host });
      const restored = await factory.restoreCreation(identity);
      try {
        expect(restored.identity).toEqual(identity);
        expect(restored.executionInputs().provider_snapshot.id).toBe(original.snapshot_id);
        expect(host.currentSnapshotId()).toBe(SNAPSHOT_A.snapshot_id);
        expect(restored.identity.provider_snapshot.profiles[0]!.config).toEqual({ base_path: "/api/plan/v3" });
        expect(http.requests).toEqual([]);
      } finally { restored.release(); }
    } finally { host.dispose(); }
  });

  it("resolves Agent Plan text, speech and ASR through combined supplier composition", async () => {
    const created = createProfileFromTemplate({ alias: "Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
    const profile = { ...created, enabled: true, credential_ref: "credential_01j00000000000000000000000" };
    const model = profile.models[0]!;
    const selection = { profile_id: PROFILE_ID, provider_id: profile.provider_id, model_id: model.model_id };
    const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 88, profiles: [profile], defaults: {}, agent_defaults: {} });
    const clock = new ManualClock();
    const http = new ScriptedHttp();
    http.operation = async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ model: model.model_id, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Plan ready" } }] })) });
    const { host } = hostHarness({ clock, http,
      directSpeech:{finalizer:{async finalize(){throw Error("unexpected finalization");}},http:{async request(){throw Error("unexpected speech HTTP");}}},
      directMedia: {
      createRegistration(input) { return createArkAgentPlanRegistration(input.profile, createArkAgentPlanBindings(input.profile), {
        clock, concurrency: input.concurrency, http: input.http, snapshot_id: input.snapshot.snapshot_id,
        ...(input.speech?{speech:input.speech}:{}),
        transcription:{audio_source:{async prepare(){return new Uint8Array([1,2,3,4]);}},transport:{async recognize(){return{result:{text:"recognized",utterances:[]}};}}},
      }); },
      async recover() { return undefined; }, validate() {},
    } });
    await host.applyStartupSnapshot(snapshot);
    expect(http.requests).toHaveLength(0);
    const direct = host.retainCurrent();
    expect(direct.resolveText(selection)).toBeDefined();
    expect(direct.resolveSpeech({...selection,model_id:"doubao-seed-tts-2.0"})).toBeDefined();
    expect(direct.resolveTranscription({...selection,model_id:"doubao-seed-asr-2.0"})).toBeDefined();
    expect(direct.speechConfiguration!({...selection,model_id:"doubao-seed-tts-2.0"})).toMatchObject({speed:{min:0.5,max:2},reference_audio:false});
    expect((await host.listVoices(PROFILE_ID,"doubao-seed-tts-2.0")).catalog?.voices.map(voice=>voice.voice_id).sort()).toEqual(["zh_female_gaolengyujie_uranus_bigtts","zh_female_vv_uranus_bigtts"]);
    direct.release();
    const agent = host.retainAgentCurrent();
    try {
      await expect(agent.resolveText(selection).generate({ correlation_id: "correlation_00000000000000000000000000", task_id: "task_00000000000000000000000000", selection, prompt: "Status", max_output_tokens: 128, temperature: 0, response_format: "text" }, new AbortController().signal)).resolves.toMatchObject({ response: "Plan ready" });
      expect(http.requests).toHaveLength(1);
      expect("target" in http.requests[0]! && String(http.requests[0].target)).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions");
    } finally { agent.release(); host.dispose(); }
  });

  it("refreshes the Agent Plan control-plane catalog independently of an invocation key or enabled state",async()=>{
    const created=createProfileFromTemplate({alias:"Plan catalog",profile_id:PROFILE_ID,template_id:"volcengine-agent-plan"});
    const profile={...created,model_catalog_credential_ref:"credential_01j00000000000000000000009"};
    const snapshot=createProviderConfigSnapshot({schema_version:6,revision:89,profiles:[profile],defaults:{},agent_defaults:{}});
    const clock=new ManualClock(),http=new ScriptedHttp();
    http.operation=async()=>({status:200,headers:{},body:new TextEncoder().encode(JSON.stringify({Result:{Datas:[{ModelID:"doubao-seed-tts-2.0"},{ModelID:"future-plan-model"}]}}))});
    const {host}=hostHarness({clock,http,directMedia:{createRegistration(input){return createArkAgentPlanRegistration(input.profile,createArkAgentPlanBindings(input.profile),{clock,concurrency:input.concurrency,http:input.http,snapshot_id:input.snapshot.snapshot_id});},async recover(){return undefined;},validate(){}}});
    try{
      await host.applyStartupSnapshot(snapshot);
      expect(http.requests).toHaveLength(0);
      const result=await host.refreshModels(PROFILE_ID,new AbortController().signal);
      expect(result.models.find(model=>model.model_id==="doubao-seed-tts-2.0")?.capabilities).toEqual(["speech"]);
      expect(result.models.find(model=>model.model_id==="future-plan-model")).toMatchObject({catalog_status:"pending",verified:false,capabilities:[]});
      expect(http.requests).toHaveLength(1);
      expect(http.requests[0]).toMatchObject({origin:"https://ark.cn-beijing.volcengineapi.com",path:"/",query:{Action:"ListArkAgentPlanModel",Version:"2024-01-01"},method:"POST",json:{Edition:"personal"},credential:{credential_ref:profile.model_catalog_credential_ref,purpose:{kind:"provider-model-catalog",authorization:"volcengine-access-secret"}}});
    }finally{host.dispose();}
  });

  it("exposes only the reviewed validation factory beside the strict LLM registration factory", () => {
    expect(Object.keys(publicProviderAdapters).filter((name) =>
      name.includes("Llm") && name.endsWith("Registration")
    ).sort()).toEqual([
      "createDormantLlmRegistration",
      "createLlmRegistration",
    ]);
  });

  it("rejects an enabled credentialless profile at the dormant public factory without resources", () => {
    const { credential_ref: _credentialRef, ...enabledWithoutCredential } =
      namedLlmProfile(0, true);
    const clock = new ManualClock();
    const http = new ScriptedHttp();

    expect(createDormantLlmRegistration).toBeTypeOf("function");
    expect(() => createDormantLlmRegistration(
      enabledWithoutCredential,
      NAMED_LLM_BINDINGS[0]!,
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        http,
        snapshot_id: namedLlmSnapshot(69, false).snapshot_id,
      },
    )).toThrow(TypeError);
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);
  });

  it("treats every named LLM model as protocol-verified while rejecting enabled sentinels", () => {
    expect(NAMED_LLM_BINDINGS).toHaveLength(20);

    for (const [index, binding] of NAMED_LLM_BINDINGS.entries()) {
      const dormant = createProfileFromTemplate({
        alias: `Authority ${index + 1}`,
        profile_id: indexedId("provider_profile", index + 200),
        template_id: binding.template_id,
      });
      if (binding.provider_id === "alibaba-qwen") {
        expect(dormant.models.map(row => row.model_id)).toContain("qwen4-max");
        expect(dormant.models.every(row => row.verified)).toBe(true);
      } else expect(dormant.models).toHaveLength(1);
      expect(dormant.models[0]!.verified).toBe(true);
      expect(namedLlmProfile(index, true).models[0]!.verified).toBe(true);
      expect(() => assertProfileMatchesTemplate({
        ...dormant,
        enabled: true,
      })).toThrow(TypeError);
    }
  });

  it("composes and resolves all twenty enabled named LLM templates without construction I/O", async () => {
    const { clock, host, http } = hostHarness();
    const enabled = namedLlmSnapshot(70, true);

    await expect(host.applyStartupSnapshot(enabled)).resolves.toEqual({
      snapshot_id: enabled.snapshot_id,
    });
    await expect(host.listConnectionCapabilities()).resolves.toEqual(
      enabled.profiles.map(({ profile_id, provider_id }) => ({
        mode: provider_id === "alibaba-qwen" ? "local-validation" : "remote-safe", profile_id,
      })),
    );
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);

    const lease = host.retainCurrent();
    for (const profile of enabled.profiles) {
      expect(lease.resolveText({
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      })).toBeDefined();
    }
    lease.release();
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);
  }, 20_000);

  it("resolves verified image inputs through both the desktop and Agent leases for every chat template", async () => {
    const { host, http } = hostHarness({
      textImageResources: { async resolve() { throw new Error("No image requested"); } },
    });
    const profiles = NAMED_LLM_BINDINGS.map((_, index) => {
      const base = namedLlmProfile(index, true);
      return assertProfileMatchesTemplate({
        ...base,
        models: base.models.map(model => ({
          ...model, capabilities: ["text", "vision"], input_modalities: ["text", "image"], vision_override: true,
        })),
      });
    });
    const selection = (profile: SafeProviderProfileV4) => ({
      model_id: profile.models[0]!.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id,
    });
    const defaults = { vision: selection(profiles[0]!) };
    await host.applyStartupSnapshot(createProviderConfigSnapshot({ profiles, defaults, agent_defaults: {}, revision: 71, schema_version: 6 }));
    for (const lease of [host.retainCurrent(), host.retainAgentCurrent()]) {
      try {
        expect(lease.defaults.vision).toEqual(defaults.vision);
        for (const profile of profiles) {
          expect(lease.resolveVision(selection(profile)).analyze).toBeTypeOf("function");
          expect(lease.resolveText(selection(profile)).generateWithImages).toBeTypeOf("function");
        }
      } finally { lease.release(); }
    }
    expect(http.requests).toEqual([]);
  });

  it("retains the owned image resolver on a Creator text route that supports inline images", async () => {
    const { host, http } = hostHarness({
      textImageResources: {
        async resolve() { throw new Error("Resolving the route must not load an image"); },
      },
    });
    const base = namedLlmProfile(NAMED_LLM_BINDINGS.findIndex(binding => binding.provider_id === "openai"), true);
    const model = { ...base.models[0]!, model_id: "provider-multimodal-model" };
    const profile = assertProfileMatchesTemplate({
      ...base,
      models: [{ ...model, capability_observations: [{
        schema_version: 1, feature: "vision", state: "supported", source: "probe", reason: "verified-image-input",
        observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(base, model),
      }] }],
    });
    const configured = createProviderConfigSnapshot({ defaults: {}, profiles: [profile], revision: 72, agent_defaults: {}, schema_version: 6 });
    await host.applyStartupSnapshot(configured);
    const lease = host.retainAgentCurrent();
    try {
      const port = lease.resolveText({ model_id: model.model_id, profile_id: profile.profile_id, provider_id: profile.provider_id });
      expect(port.generateWithImages).toBeTypeOf("function");
      expect(http.requests).toEqual([]);
    } finally {
      lease.release();
    }
  });

  it("composes every enabled direct TTS profile without replacing existing Speech routing", async () => {
    const profiles = DIRECT_TTS_BINDINGS.map((_, index) => directTtsProfile(index, true));
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 701,
      agent_defaults: {},
      schema_version: 6,
    });
    const speechRequests: ProviderHttpRequestInput[] = [];
    const { host, http } = hostHarness({
      directSpeech: {
        finalizer: {
          async finalize(): Promise<never> {
            throw new Error("Direct Speech execution is outside this composition test");
          },
        },
        http: {
          async request(input): Promise<never> {
            speechRequests.push(input);
            throw new Error("Direct Speech execution is outside this composition test");
          },
        },
      },
    });

    await expect(host.applyStartupSnapshot(configured)).resolves.toEqual({
      snapshot_id: configured.snapshot_id,
    });
    await expect(host.listConnectionCapabilities()).resolves.toEqual(
      profiles.map(({ profile_id }) => ({ mode: "local-validation", profile_id })),
    );
    const lease = host.retainCurrent();
    for (const profile of profiles) {
      expect(lease.resolveSpeech({
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      })).toBeDefined();
    }
    lease.release();
    expect(speechRequests).toEqual([]);
    expect(http.requests).toEqual([]);
  });

  it("prepares an enabled direct TTS profile without Speech resources when its model list is empty", async () => {
    const created = createProfileFromTemplate({
      alias: "Chatterbox",
      profile_id: PROFILE_ID,
      template_id: "chatterbox-local",
    });
    const profile = assertProfileMatchesTemplate({ ...created, enabled: true, models: [] });
    const snapshot = createProviderConfigSnapshot({
      defaults: {}, profiles: [profile], revision: 702, agent_defaults: {}, schema_version: 6,
    });
    const { host, http } = hostHarness();
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        expect(lease.catalog).toEqual([]);
      } finally {
        lease.release();
      }
      await expect(host.testConnection(PROFILE_ID, new AbortController().signal)).resolves.toEqual({
        mode: "local-validation",
        provider_id: "chatterbox-local",
      });
      expect(http.requests).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it("prepares the dormant Alibaba Qwen profile created by the add form", async () => {
    const { clock, host, http } = hostHarness();
    const created = createProfileFromTemplate({
      alias: "Alibaba Qwen",
      profile_id: PROFILE_ID,
      template_id: "alibaba-qwen",
    });
    const profile = assertProfileMatchesTemplate({
      ...created,
      config: { base_path: "/compatible-mode/v1" },
      endpoint: {
        kind: "https",
        origin: "https://dashscope.aliyuncs.com",
        proxy: null,
      },
      models: created.models.filter(model => model.model_id === "deepseek-v4-pro-0813"),
    });
    const candidate = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });

    await expect(host.prepareSnapshot(candidate)).resolves.toMatchObject({
      snapshot_id: candidate.snapshot_id,
    });
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);
  });

  it("prepares the dormant Token Plan profile created by the add form", async () => {
    const { clock, host, http } = hostHarness({
      withTokenPlanDirectMedia: true,
    });
    const profile = createProfileFromTemplate({
      alias: "Token Plan Personal",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const candidate = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 1,
      schema_version: 6,
    });

    await expect(host.prepareSnapshot(candidate)).resolves.toMatchObject({
      snapshot_id: candidate.snapshot_id,
    });
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);
  });

  it("rejects capability probing the pending Token Plan catalog entry without a provider call", async () => {
    const { host, http } = hostHarness({ withTokenPlanDirectMedia: true });
    const created = createProfileFromTemplate({ alias: "Token Plan pending", profile_id: PROFILE_ID, template_id: "aliyun-token-plan-personal" });
    const profile = { ...created, credential_ref: "credential_01j00000000000000000000000" };
    const candidate = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] });
    const prepared = await host.prepareSnapshot(candidate); await host.activatePrepared(prepared.prepared_id);
    await expect(host.probeModelCapabilities(profile.profile_id, profile.models[0]!.model_id, new AbortController().signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(http.requests).toHaveLength(0); host.dispose();
  });

  it("probes the exact credentialless local model after activating its current snapshot", async () => {
    const { host, http } = hostHarness();
    const created = createProfileFromTemplate({ alias: "Local capability probe", profile_id: PROFILE_ID, template_id: "ollama" });
    const profile: SafeProviderProfileV4 = { ...created, enabled: true, endpoint: { kind: "local-http", origin: "http://127.0.0.1:9876", proxy: null }, models: [{ ...created.models[0]!, model_id: "entry-model" }] };
    const candidate = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] });
    http.operation = async request => {
      const body = JSON.parse(new TextDecoder().decode(request.body)) as { messages: { content: string }[]; model: string };
      const nonce = /nonce ([a-f0-9]{32})/u.exec(body.messages[0]!.content)?.[1];
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ nonce, result: { ok: true, values: [1, 2] } }) } }] })) };
    };
    const prepared = await host.prepareSnapshot(candidate); await host.activatePrepared(prepared.prepared_id);
    try {
      await expect(host.probeModelCapabilities(profile.profile_id, "entry-model", new AbortController().signal)).resolves.toMatchObject({ snapshot_id: candidate.snapshot_id, profile_id: profile.profile_id, model_id: "entry-model", observation: { state: "supported", source: "probe" } });
      expect(http.requests).toHaveLength(1); expect(http.requests[0]!.credential).toBeUndefined();
    } finally { host.dispose(); }
  });

  it("discovers Token Plan models for a disabled credentialed profile with one safe GET", async () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan Personal",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: "credential_01j00000000000000000000000",
    });
    const active = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 2,
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        data: [{ id: "qwen-future-text", object: "model", owned_by: "system" }],
        object: "list",
      })),
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http, withTokenPlanDirectMedia: true });
    await host.applyStartupSnapshot(active);

    const refreshed = await host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    );

    expect(refreshed.models).toContainEqual(expect.objectContaining({
      capabilities: ["text"],
      model_id: "qwen-future-text",
      output_modalities: ["text"],
      verified: true,
    }));
    expect(refreshed.models.map(({ model_id }) => model_id)).toEqual([
      "deepseek-v4-pro-0813",
      "happyhorse-1.1-i2v",
      "happyhorse-1.1-r2v",
      "happyhorse-1.1-t2v",
      "happywan",
      "qwen-audio-3.0-asr-flash",
      "qwen-future-text",
      "qwen-image-3.0-pro",
    ]);
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "GET",
      operation: "read",
      origin: "https://token-plan.cn-beijing.maas.aliyuncs.com",
      path: "/compatible-mode/v1/models",
    });
    expect(http.requests[0]).not.toHaveProperty("query");
  });

  it("keeps catalog discovery available for a media-only Token Plan profile", async () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan Media",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const body = new TextEncoder().encode(JSON.stringify({
      data: [{ id: "future-image-only", object: "model", owned_by: "system" }],
      object: "list",
    }));
    const model = parseTokenPlanOpenAiModelCatalog(body)
      .find(({ model_id }) => model_id === "future-image-only")!;
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: "credential_01j00000000000000000000000",
      models: [model],
    });
    const active = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 3,
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body,
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http, withTokenPlanDirectMedia: true });
    await host.applyStartupSnapshot(active);

    await expect(host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    )).resolves.toMatchObject({
      models: expect.arrayContaining([expect.objectContaining({
        capabilities: ["image"],
        model_id: "future-image-only",
      })]),
    });
  });

  it("tests a disabled Token Plan key without applying the discovered models", async () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: "credential_01j00000000000000000000000",
      models: [],
    });
    const snapshot = createProviderConfigSnapshot({
      defaults: {}, profiles: [profile], revision: 83, agent_defaults: {}, schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode('{"object":"list","data":[{"id":"qwen-new","object":"model"}]}'),
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http, withTokenPlanDirectMedia: true });
    try {
      await host.applyStartupSnapshot(snapshot);
      await expect(host.testConnection(PROFILE_ID, new AbortController().signal)).resolves.toEqual({
        mode: "remote-safe",
        provider_id: "aliyun-token-plan",
      });
      expect(http.requests).toHaveLength(1);
      expect(http.requests[0]).toMatchObject({
        method: "GET",
        path: "/compatible-mode/v1/models",
        credential: { credential_ref: profile.credential_ref },
      });
      expect(host.currentSnapshotId()).toBe(snapshot.snapshot_id);
    } finally {
      host.dispose();
    }
  });

  it("composes Token Plan Text, Speech, and ASR into Direct and Agent leases", async () => {
    const created = createProfileFromTemplate({
      alias: "My Token Plan",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: "credential_01j00000000000000000000000",
      enabled: true,
      models: listTokenPlanReviewedModelDescriptors(),
    });
    const selection = {
      model_id: "qwen3.8-max",
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const speechModel = profile.models.find(({ model_id }) =>
      model_id === "qwen-audio-3.0-tts-plus"
    )!;
    const speechSelection = {
      model_id: speechModel.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const transcriptionModel = profile.models.find(({ model_id }) =>
      model_id === "qwen-audio-3.0-asr-flash"
    )!;
    const transcriptionSelection = {
      model_id: transcriptionModel.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    };
    const candidate = createProviderConfigSnapshot({
      agent_defaults: { planning: selection },
      defaults: {},
      profiles: [profile],
      revision: 79,
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        choices: [{
          finish_reason: "stop",
          index: 0,
          logprobs: null,
          message: { content: "Agent ready.", role: "assistant" },
        }],
        created: 1,
        id: "chatcmpl-host-token-plan",
        model: "qwen3.8-max",
        object: "chat.completion",
        system_fingerprint: null,
        usage: { completion_tokens: 2, prompt_tokens: 2, total_tokens: 4 },
      })),
      headers: {},
      status: 200,
    });
    const speechRequests: ProviderHttpRequestInput[] = [];
    const { host } = hostHarness({
      directSpeech: {
        finalizer: {
          async finalize(input) {
            return {
              artifact: {
                digest: "a".repeat(64),
                id: "art_01j00000000000000000000000",
                kind: "audio" as const,
                schema_version: 1 as const,
                task_id: input.task_id,
              },
              channels: 1,
              duration_seconds: 1,
              format: input.requested_format,
              sample_rate: 24_000,
            };
          },
        },
        http: {
          async request(input) {
            speechRequests.push(input);
            return {
              body: Uint8Array.of(0x49, 0x44, 0x33),
              headers: { "content-type": "audio/mpeg" },
              status: 200,
            };
          },
        },
      },
      http,
      withTokenPlanDirectMedia: true,
    });

    await expect(host.applyStartupSnapshot(candidate)).resolves.toEqual({
      snapshot_id: candidate.snapshot_id,
    });
    expect(http.requests).toEqual([]);
    const direct = host.retainCurrent();
    expect(direct.catalog.flatMap(({ model }) => model.capabilities))
      .not.toContain("realtime-speech");
    expect(direct.resolveText(selection).generate).toBeTypeOf("function");
    expect(direct.resolveSpeech(speechSelection).synthesize).toBeTypeOf("function");
    expect(direct.resolveTranscription(transcriptionSelection).transcribe)
      .toBeTypeOf("function");
    direct.release();

    const agent = host.retainAgentCurrent();
    expect(agent.resolveTranscription(transcriptionSelection).transcribe)
      .toBeTypeOf("function");
    await expect(agent.resolveText(selection).generate({
      correlation_id: "correlation_01j00000000000000000000000",
      max_output_tokens: 16,
      prompt: "Confirm Agent status.",
      response_format: "text",
      selection,
      task_id: "task_01j00000000000000000000000",
      temperature: 0,
    }, new AbortController().signal)).resolves.toMatchObject({
      response: "Agent ready.",
    });
    await expect(agent.resolveSpeech(speechSelection).synthesize({
      budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
      correlation_id: "correlation_01j00000000000000000000000",
      format: "mp3",
      speed: 1,
      task_id: "task_01j00000000000000000000000",
      text: "一素已就绪。",
      voice: "longanhuan_v3.6",
    }, new AbortController().signal)).resolves.toMatchObject({
      artifact: { kind: "audio" },
      format: "mp3",
      sample_rate: 24_000,
    });
    agent.release();
    expect(http.requests).toHaveLength(1);
    expect(speechRequests).toHaveLength(1);
  });

  it("exposes real configured Token Plan speech choices through the retained and restored Creator lease without I/O",async()=>{
    const created=createProfileFromTemplate({alias:"Creator speech",profile_id:PROFILE_ID,template_id:"aliyun-token-plan-personal"});
    const reviewed=listTokenPlanReviewedModelDescriptors();
    const profile=provenEvaluationProfile(assertProfileMatchesTemplate({...created,credential_ref:"credential_01j00000000000000000000000",enabled:true,models:reviewed.filter(model=>model.capabilities.includes("text")||model.capabilities.includes("speech"))}));
    const text=profile.models.find(model=>model.capabilities.includes("text"))!;
    const speech=profile.models.find(model=>model.capabilities.includes("speech"))!;
    const select=(model:typeof text)=>({model_id:model.model_id,profile_id:profile.profile_id,provider_id:profile.provider_id});
    const configured=createProviderConfigSnapshot({schema_version:6,revision:81,profiles:[profile],agent_defaults:{planning:select(text)},defaults:{speech:select(speech)}});
    const {host,http}=hostHarness({withTokenPlanDirectMedia:true});await host.applyStartupSnapshot(configured);
    const catalogue=await host.listVoices(profile.profile_id,speech.model_id);
    const factory=createAgentRuntimeFactory({executionMode:"development",providerHost:host});
    const overrides={schema_version:2 as const,execution:{speech:select(speech)}};
    const creator=(await factory.beginCreation(overrides))!;expect(creator).toBeDefined();
    const inputs=creator.executionInputs(overrides),identity=creator.identity;
    expect(inputs.capability_catalog.find(row=>row.model_id===speech.model_id)?.speech_configuration).toMatchObject({voice_ids:catalogue.catalog!.voices.map(row=>row.voice_id),custom_voice_id_allowed:false});
    expect(inputs.capability_catalog.find(row=>row.model_id===speech.model_id)?.production_capabilities).toMatchObject([{model_id:speech.model_id,model_version:speech.version,capability:"speech",routes:[{id:"speech",subjects:["human","animal","object","scene","other"],lip_sync:"none"}]}]);
    expect(inputs.capability_defaults.speech).toEqual(select(speech));expect(inputs.provider_snapshot.id).toBe(configured.snapshot_id);
    creator.release();const restored=await factory.restoreCreation(identity);
    expect(restored.executionInputs(overrides)).toEqual(inputs);restored.release();expect(http.requests).toEqual([]);
  });

  it("registers a separate built-in voice catalog for every discovered Token Plan TTS model", async () => {
    const created = createProfileFromTemplate({
      alias: "Token Plan Speech",
      profile_id: PROFILE_ID,
      template_id: "aliyun-token-plan-personal",
    });
    const reviewedSpeech = listTokenPlanReviewedModelDescriptors().find(
      ({ capabilities }) => capabilities.includes("speech"),
    )!;
    const futureSpeech = {
      ...reviewedSpeech,
      model_id: "qwen-audio-future-tts",
    };
    const profile = assertProfileMatchesTemplate({
      ...created,
      credential_ref: "credential_01j00000000000000000000000",
      enabled: true,
      models: [reviewedSpeech, futureSpeech],
    });
    const configured = createProviderConfigSnapshot({
      agent_defaults: {},
      defaults: {},
      profiles: [profile],
      revision: 80,
      schema_version: 6,
    });
    const { host } = hostHarness({ withTokenPlanDirectMedia: true });

    await host.applyStartupSnapshot(configured);

    for (const speechModel of profile.models) {
      await expect(host.listVoices(profile.profile_id, speechModel.model_id))
        .resolves.toMatchObject({
          catalog: {
            model_id: speechModel.model_id,
            voices: speechModel.model_id === "qwen-audio-3.0-tts-plus"
              ? [{ voice_id: "longanhuan_v3.6" }, { voice_id: "longanlingxin" }, { voice_id: "longanlufeng" }]
              : [{ voice_id: "longanhuan_v3.6" }],
          },
          custom_voice_id_allowed: false,
        });
    }
  });

  it("validates dormant direct TTS profiles without constructing Speech resources", async () => {
    const profiles = DIRECT_TTS_BINDINGS.map((_, index) => directTtsProfile(index, false));
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 702,
      agent_defaults: {},
      schema_version: 6,
    });
    const { host, http } = hostHarness();

    await expect(host.applyStartupSnapshot(configured)).resolves.toEqual({
      snapshot_id: configured.snapshot_id,
    });
    await expect(host.listConnectionCapabilities()).resolves.toEqual([]);
    const lease = host.retainCurrent();
    for (const profile of profiles) {
      expect(() => lease.resolveSpeech({
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      })).toThrow(ProviderOperationError);
    }
    lease.release();
    expect(http.requests).toEqual([]);
  });

  it("lists repository voices and validated custom IDs without provider I/O", async () => {
    const providerIds = ["xiaomi-mimo-tts", "siliconflow-speech"] as const;
    const profiles = providerIds.map((providerId) => directTtsProfile(
      DIRECT_TTS_BINDINGS.findIndex((binding) => binding.provider_id === providerId),
      true,
    ));
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 704,
      agent_defaults: {},
      schema_version: 6,
    });
    const speechRequests: ProviderHttpRequestInput[] = [];
    const { host, http } = hostHarness({
      directSpeech: {
        finalizer: { async finalize(): Promise<never> { throw new Error("unused"); } },
        http: {
          async request(input): Promise<never> {
            speechRequests.push(input);
            throw new Error("Voice listing must not call HTTP");
          },
        },
      },
    });
    await host.applyStartupSnapshot(configured);

    const builtIn = await host.listVoices(
      profiles[0]!.profile_id,
      profiles[0]!.models[0]!.model_id,
    );
    const custom = await host.listVoices(
      profiles[1]!.profile_id,
      profiles[1]!.models[0]!.model_id,
    );

    expect(builtIn.custom_voice_id_allowed).toBe(false);
    expect(builtIn.catalog?.voices.map(({ voice_id }) => voice_id)).toContain(
      "mimo_default",
    );
    expect(custom).toMatchObject({
      catalog: { stale: false, voices: [] },
      custom_voice_id_allowed: true,
    });
    expect(speechRequests).toEqual([]);
    expect(http.requests).toEqual([]);
  });

  it("refreshes one remote catalog through the exact Speech transport", async () => {
    const bindingIndex = DIRECT_TTS_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "elevenlabs",
    );
    const profile = directTtsProfile(bindingIndex, true);
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 705,
      agent_defaults: {},
      schema_version: 6,
    });
    const speechRequests: ProviderHttpRequestInput[] = [];
    const { host, http } = hostHarness({
      directSpeech: {
        finalizer: { async finalize(): Promise<never> { throw new Error("unused"); } },
        http: {
          async request(input) {
            speechRequests.push(input);
            return {
              body: new TextEncoder().encode(JSON.stringify({
                voices: [
                  { name: "Zulu", voice_id: "voice-z" },
                  { name: "Alpha", voice_id: "voice-a" },
                  { name: "Duplicate", voice_id: "voice-a" },
                ],
              })),
              headers: { "content-type": "application/json" },
              status: 200,
            };
          },
        },
      },
    });
    await host.applyStartupSnapshot(configured);

    await expect(host.listVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
    )).resolves.toEqual({ catalog: null, custom_voice_id_allowed: false });
    const refreshed = await host.refreshVoices(
      profile.profile_id,
      profile.models[0]!.model_id,
      new AbortController().signal,
    );

    expect(refreshed.catalog?.voices.map(({ voice_id }) => voice_id)).toEqual([
      "voice-a",
      "voice-z",
    ]);
    expect(refreshed.catalog?.voices.every((voice) =>
      voice.profile_id === profile.profile_id &&
      voice.provider_id === profile.provider_id &&
      voice.model_id === profile.models[0]!.model_id
    )).toBe(true);
    expect(speechRequests).toHaveLength(1);
    expect(speechRequests[0]).toMatchObject({ method: "GET", operation: "read" });
    expect("target" in speechRequests[0]!
      ? speechRequests[0].target.href
      : undefined).toBe("https://api.elevenlabs.io/v1/voices");
    expect(http.requests).toEqual([]);
  });

  it("rejects malformed, oversized, overlong, and pre-aborted remote voice catalogs", async () => {
    const bindingIndex = DIRECT_TTS_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "elevenlabs",
    );
    const profile = directTtsProfile(bindingIndex, true);
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 706,
      agent_defaults: {},
      schema_version: 6,
    });
    let body = new Uint8Array();
    let requests = 0;
    const { host, http } = hostHarness({
      directSpeech: {
        finalizer: { async finalize(): Promise<never> { throw new Error("unused"); } },
        http: {
          async request() {
            requests += 1;
            return {
              body,
              headers: { "content-type": "application/json" },
              status: 200,
            };
          },
        },
      },
    });
    await host.applyStartupSnapshot(configured);
    const refresh = (signal = new AbortController().signal) =>
      host.refreshVoices(
        profile.profile_id,
        profile.models[0]!.model_id,
        signal,
      );

    for (const unsafeBody of [
      new TextEncoder().encode('{"voices":[],"voices":[]}'),
      new TextEncoder().encode(`{"voices":[],"padding":"${"x".repeat(1_048_576)}"}`),
      new TextEncoder().encode(JSON.stringify({
        voices: Array.from({ length: 10_001 }, (_, index) => ({
          voice_id: `voice-${index}`,
        })),
      })),
    ]) {
      body = unsafeBody;
      await expect(refresh()).rejects.toThrow();
    }

    const controller = new AbortController();
    controller.abort();
    await expect(refresh(controller.signal)).rejects.toThrow();
    expect(requests).toBe(3);
    expect(http.requests).toEqual([]);
  });

  it("isolates two direct TTS instances by credential, concurrency lane, and task artifact", async () => {
    const bindingIndex = DIRECT_TTS_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "siliconflow-speech",
    );
    const canonical = directTtsProfile(bindingIndex, true);
    const profiles = [0, 1].map((offset) => assertProfileMatchesTemplate({
      ...canonical,
      alias: `SiliconFlow ${offset + 1}`,
      credential_ref: indexedId("credential", 800 + offset),
      profile_id: indexedId("provider_profile", 800 + offset),
    }));
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 703,
      agent_defaults: {},
      schema_version: 6,
    });
    const speechRequests: ProviderHttpRequestInput[] = [];
    const releases: Array<(response: ProviderHttpResponse) => void> = [];
    const finalizedTasks: string[] = [];
    const { host, http } = hostHarness({
      directSpeech: {
        finalizer: {
          async finalize(input) {
            finalizedTasks.push(input.task_id);
            return {
              artifact: {
                digest: "a".repeat(64),
                id: `art_01j8${String(finalizedTasks.length).padStart(22, "0")}`,
                kind: "audio",
                schema_version: 1,
                task_id: input.task_id,
              },
              channels: 1,
              duration_seconds: 1,
              format: input.requested_format,
              sample_rate: 24_000,
            };
          },
        },
        http: {
          request(input) {
            speechRequests.push(input);
            return new Promise((resolve) => releases.push(resolve));
          },
        },
      },
    });
    await host.applyStartupSnapshot(configured);
    const lease = host.retainCurrent();
    const pending = profiles.map((profile, index) => lease.resolveSpeech({
      model_id: profile.models[0]!.model_id,
      profile_id: profile.profile_id,
      provider_id: profile.provider_id,
    }).synthesize({
      budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
      correlation_id: `correlation_01j8${String(index).padStart(22, "0")}`,
      format: "wav",
      speed: 1,
      task_id: `task_01j8${String(index).padStart(22, "0")}`,
      text: `isolated-${index}`,
      voice: "voice-safe",
    }, new AbortController().signal));

    await vi.waitFor(() => expect(speechRequests).toHaveLength(2));
    expect(speechRequests.map((request) => request.credential?.purpose.profile_id))
      .toEqual(profiles.map(({ profile_id }) => profile_id));
    expect(speechRequests.map((request) => request.credential?.credential_ref))
      .toEqual(profiles.map(({ credential_ref }) => credential_ref));
    for (const release of releases) {
      release({
        body: Uint8Array.of(0x52, 0x49, 0x46, 0x46),
        headers: { "content-type": "audio/wav" },
        status: 200,
      });
    }
    const results = await Promise.all(pending);
    expect(results.map(({ artifact }) => artifact.task_id)).toEqual([
      "task_01j80000000000000000000000",
      "task_01j80000000000000000000001",
    ]);
    expect(finalizedTasks).toEqual(results.map(({ artifact }) => artifact.task_id));
    expect(http.requests).toEqual([]);
    lease.release();
  });

  it("refreshes one exact active LLM profile through its reviewed models route", async () => {
    const openAiIndex = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const configured = namedLlmProfile(openAiIndex, true);
    const profile = { ...configured, models: [{ ...configured.models[0]!, model_id: "gpt-4.1-mini" }] };
    const active = createProviderConfigSnapshot({
      defaults: {
        text: {
          model_id: profile.models[0]!.model_id,
          profile_id: profile.profile_id,
          provider_id: profile.provider_id,
        },
      },
      profiles: [profile],
      revision: 73,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        data: [
          { id: "gpt-6.1-sol", object: "model" },
          { id: profile.models[0]!.model_id, object: "model" },
          { id: "chat-latest", object: "model" },
          { id: "gpt-6.1-sol", object: "model" },
          { id: "chatgpt-image-latest", object: "model" },
        ],
        object: "list",
      })),
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(active);

    const refreshed = await host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    );

    expect(refreshed).toMatchObject({
      profile_id: profile.profile_id,
      stale: false,
    });
    expect(refreshed.models.map(({ model_id }) => model_id)).toEqual([
      "chat-latest",
      profile.models[0]!.model_id,
      "gpt-6.1-sol",
    ].sort());
    expect(refreshed.models).toEqual(refreshed.models.map((modelValue) => ({
      ...profile.models[0],
      model_id: modelValue.model_id,
      capabilities: ["text", "vision"],
      input_modalities: ["text", "image"],
    })));
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      method: "GET",
      operation: "read",
    });
    expect(http.requests[0]).not.toHaveProperty("body");
  });

  it("fails a null models route before HTTP and keeps the active profile catalog", async () => {
    const unsupportedIndex = NAMED_LLM_BINDINGS.findIndex(
      ({ models_path }) => models_path === null,
    );
    const profile = namedLlmProfile(unsupportedIndex, true);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 74,
      agent_defaults: {},
      schema_version: 6,
    });
    const { host, http } = hostHarness();
    await host.applyStartupSnapshot(active);

    await expect(host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CONFIG_INVALID" });

    expect(http.requests).toEqual([]);
    const lease = host.retainCurrent();
    expect(lease.catalog.map(({ model }) => model.model_id)).toEqual([
      profile.models[0]!.model_id,
    ]);
    lease.release();
  });

  it("filters invalid model IDs while keeping the valid remainder sorted and unique", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, true);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 75,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        data: [
          { id: "gpt-6.2-sol", object: "model" },
          { id: "x".repeat(129), object: "model" },
          { id: "gpt-4.1-mini", object: "model" },
          { id: "gpt-6.2-sol", object: "model" },
        ],
        object: "list",
      })),
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(active);

    const refreshed = await host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    );

    expect(refreshed.models.map(({ model_id }) => model_id)).toEqual([
      "gpt-4.1-mini",
      "gpt-6.2-sol",
    ]);
    expect(http.requests).toHaveLength(1);
  });

  it.each([
    {
      body: new TextEncoder().encode(JSON.stringify({
        data: Array.from({ length: 10_001 }, (_, index) => ({
          id: `model-${String(index).padStart(5, "0")}`,
          object: "model",
        })),
        object: "list",
      })),
      label: "more than 10,000 strict entries",
    },
    {
      body: new Uint8Array(1_048_577),
      label: "a body larger than 1 MiB",
    },
    {
      body: new TextEncoder().encode(JSON.stringify({
        data: [{ id: "x".repeat(129), object: "model" }],
        object: "list",
      })),
      label: "no valid model ID",
    },
    {
      body: new TextEncoder().encode(JSON.stringify({
        data: [{ id: "gpt-4.1-mini", object: "unexpected" }],
        object: "list",
      })),
      label: "an entry with a malformed object type",
    },
  ])("rejects $label and leaves the last valid active catalog unchanged", async ({ body }) => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, true);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 76,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    http.operation = async () => ({ body, headers: {}, status: 200 });
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(active);

    await expect(host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "OUTPUT_INVALID" });

    expect(http.requests).toHaveLength(1);
    const lease = host.retainCurrent();
    expect(lease.catalog.map(({ model }) => model.model_id)).toEqual([
      profile.models[0]!.model_id,
    ]);
    lease.release();
  });

  it("strips unreviewed model metadata and leaves the active catalog unchanged", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, true);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 76,
      agent_defaults: {},
      schema_version: 6,
    });
    const modelId = "gpt-4.1-mini";
    const http = new ScriptedHttp();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        data: [{
          id: modelId,
          object: "model",
          owner: "unreviewed",
          capabilities: ["vision"],
          context_window_tokens: 999_999,
        }],
        object: "list",
      })),
      headers: {},
      status: 200,
    });
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(active);

    await expect(host.refreshModels(profile.profile_id, new AbortController().signal))
      .resolves.toEqual({
        models: [{ ...profile.models[0], model_id: modelId, capabilities: ["text", "vision"], input_modalities: ["text", "image"] }],
        profile_id: profile.profile_id,
        stale: false,
      });

    expect(http.requests).toHaveLength(1);
    const lease = host.retainCurrent();
    try {
      expect(lease.catalog.map(({ model }) => model)).toEqual(profile.models);
    } finally {
      lease.release();
    }
  });

  it("honors a pre-aborted refresh without issuing the reviewed models request", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, true);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 77,
      agent_defaults: {},
      schema_version: 6,
    });
    const { host, http } = hostHarness();
    await host.applyStartupSnapshot(active);
    const controller = new AbortController();
    controller.abort();

    await expect(host.refreshModels(profile.profile_id, controller.signal))
      .rejects.toMatchObject({ code: "CANCELLED" });
    expect(http.requests).toEqual([]);
  });

  it("validates twenty disabled named LLM profiles without credentials, connections, I/O, or concurrency", async () => {
    let credentialResolutions = 0;
    const dormantResolver: CredentialResolverPort = {
      async resolve(): Promise<CredentialLease> {
        credentialResolutions += 1;
        throw new Error("Disabled profiles must not resolve credentials");
      },
    };
    const { clock, host, http } = hostHarness({ credentialResolver: dormantResolver });
    const dormant = namedLlmSnapshot(71, false);

    await expect(host.applyStartupSnapshot(dormant)).resolves.toEqual({
      snapshot_id: dormant.snapshot_id,
    });
    await expect(host.listConnectionCapabilities()).resolves.toEqual([]);
    expect(credentialResolutions).toBe(0);
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);

    const lease = host.retainCurrent();
    expect(lease.catalog).toHaveLength(dormant.profiles.flatMap(profile => profile.models).length);
    for (const profile of dormant.profiles) {
      expect(() => lease.resolveText({
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      })).toThrow(ProviderOperationError);
    }
    lease.release();
    expect(credentialResolutions).toBe(0);
    expect(http.requests).toEqual([]);
    expect(clock.timeoutCalls).toBe(0);
  });

  it("does not resolve adapter dependencies before the catalog credential is configured", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, false);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 78,
      agent_defaults: {},
      schema_version: 6,
    });
    let dependencyReads = 0;
    const dependencies = {
      get clock(): never {
        dependencyReads += 1;
        throw new Error("Adapter dependencies must remain lazy");
      },
      get concurrency(): never {
        dependencyReads += 1;
        throw new Error("Adapter dependencies must remain lazy");
      },
      get http(): never {
        dependencyReads += 1;
        throw new Error("Adapter dependencies must remain lazy");
      },
      profile,
      snapshot: active,
    };

    expect(createUtilityLlmModelRefresher(dependencies)).toBeUndefined();
    expect(dependencyReads).toBe(0);
  });

  it("rejects a model refresh without the required credential before HTTP", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    const profile = namedLlmProfile(index, false);
    const active = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 80,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(active);
    expect(http.requests).toEqual([]);

    await expect(host.refreshModels(
      profile.profile_id,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CONFIG_INVALID" });

    expect(http.requests).toEqual([]);
  });

  it.each([
    { template: "openai", enabled: false, target: "https://api.openai.com/v1/models", requiredCredential: true },
    { template: "openai", enabled: true, target: "https://api.openai.com/v1/models", requiredCredential: true },
    { template: "ollama", enabled: false, target: "http://127.0.0.1:11434/v1/models", requiredCredential: false },
    { template: "openai-compatible", enabled: false, target: "https://compatible.example/v1/models", requiredCredential: true },
  ])("discovers $template models with an empty catalog (enabled=$enabled)", async ({
    template, enabled, target, requiredCredential,
  }) => {
    const created = createProfileFromTemplate({
      alias: template,
      profile_id: PROFILE_ID,
      template_id: template,
    });
    const credential = "credential_01j00000000000000000000000";
    const profile = assertProfileMatchesTemplate({
      ...created,
      ...(requiredCredential ? { credential_ref: credential } : {}),
      ...(template === "openai-compatible" ? {
        endpoint: { kind: "https", origin: "https://compatible.example", proxy: { origin: "https://proxy.example" } },
        result_origins: ["https://compatible.example"],
      } : {}),
      enabled,
      models: [],
    });
    const snapshot = createProviderConfigSnapshot({
      defaults: {},
      profiles: [profile],
      revision: 81,
      agent_defaults: {},
      schema_version: 6,
    });
    const modelId = template === "openai" ? "gpt-6.1-sol" : "new-text-model";
    const { host, http } = hostHarness();
    http.operation = async () => ({
      body: new TextEncoder().encode(JSON.stringify({
        data: [{ id: modelId, object: "model" }],
        object: "list",
      })),
      headers: {},
      status: 200,
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      const lease = host.retainCurrent();
      try {
        expect(lease.catalog).toEqual([]);
      } finally {
        lease.release();
      }
      expect(http.requests).toEqual([]);

      await expect(host.refreshModels(PROFILE_ID, new AbortController().signal)).resolves.toMatchObject({
        models: [{ capabilities: template === "openai" ? ["text", "vision"] : ["text"], model_id: modelId, provider_id: template }],
        profile_id: PROFILE_ID,
        stale: false,
      });
      expect(http.requests).toHaveLength(1);
      const request = http.requests[0]!;
      expect(request).toMatchObject({ method: "GET", operation: "read" });
      expect("target" in request && request.target.href).toBe(target);
      if (template === "openai-compatible") {
        expect(request.proxy).toEqual({ origin: "https://proxy.example" });
      }
      if (requiredCredential) {
        expect(request.credential).toMatchObject({
          credential_ref: credential,
          placements: [{ kind: "bearer" }],
          purpose: { kind: "provider-http", profile_id: PROFILE_ID, provider_id: template },
        });
      } else {
        expect(request.credential).toBeUndefined();
        expect(request.redirectPolicy).toBe("reject");
      }
    } finally {
      host.dispose();
    }
  });

  it("returns a successful empty model list from a valid provider response", async () => {
    const index = NAMED_LLM_BINDINGS.findIndex(({ provider_id }) => provider_id === "openai");
    const profile = namedLlmProfile(index, true);
    const snapshot = createProviderConfigSnapshot({
      defaults: {}, profiles: [profile], revision: 82, agent_defaults: {}, schema_version: 6,
    });
    const { host, http } = hostHarness();
    http.operation = async () => ({
      body: new TextEncoder().encode('{"object":"list","data":[]}'),
      headers: {},
      status: 200,
    });
    try {
      await host.applyStartupSnapshot(snapshot);
      await expect(host.refreshModels(profile.profile_id, new AbortController().signal)).resolves.toEqual({
        models: [],
        profile_id: profile.profile_id,
        stale: false,
      });
    } finally {
      host.dispose();
    }
  });

  it("keeps two OneAPI profiles isolated by exact endpoint, credential purpose, and concurrency lane", async () => {
    const oneApiIndex = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "oneapi",
    );
    expect(oneApiIndex).toBeGreaterThanOrEqual(0);
    const canonical = namedLlmProfile(oneApiIndex, true);
    const profiles = [0, 1].map((offset) => assertProfileMatchesTemplate({
      ...canonical,
      alias: `OneAPI ${offset + 1}`,
      credential_ref: indexedId("credential", 400 + offset),
      endpoint: {
        kind: "local-http" as const,
        origin: `http://127.0.0.1:${4101 + offset}`,
        proxy: null,
      },
      profile_id: indexedId("provider_profile", 400 + offset),
    }));
    const isolated = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 72,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    const releases: Array<(response: ProviderHttpResponse) => void> = [];
    http.operation = async () => new Promise((resolve) => releases.push(resolve));
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(isolated);

    const lease = host.retainCurrent();
    const pending = profiles.map((profile, index) => {
      const selection = {
        model_id: profile.models[0]!.model_id,
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
      };
      return lease.resolveText(selection).generate({
        correlation_id: `correlation_01j7${String(index).padStart(22, "0")}`,
        max_output_tokens: 64,
        prompt: `isolation-${index}`,
        response_format: "text",
        selection,
        task_id: `task_01j7${String(index).padStart(22, "0")}`,
        temperature: 0.2,
      }, new AbortController().signal);
    });
    await vi.waitFor(() => expect(http.requests).toHaveLength(2));
    expect(http.requests.map((request) =>
      "target" in request ? request.target.origin : undefined
    )).toEqual([
      "http://127.0.0.1:4101",
      "http://127.0.0.1:4102",
    ]);
    expect(http.requests.map((request) => request.credential?.purpose.profile_id)).toEqual(
      profiles.map(({ profile_id }) => profile_id),
    );
    expect(http.requests.map((request) => request.credential?.credential_ref)).toEqual(
      profiles.map(({ credential_ref }) => credential_ref),
    );
    for (const release of releases) {
      release({
        body: new TextEncoder().encode(JSON.stringify({
          choices: [{
            finish_reason: "stop",
            index: 0,
            message: { content: "isolated", role: "assistant" },
          }],
          model: canonical.models[0]!.model_id,
        })),
        headers: {},
        status: 200,
      });
    }
    await expect(Promise.all(pending)).resolves.toHaveLength(2);
    lease.release();
  });

  it("routes simultaneous named LLM connection probes by exact profile identity", async () => {
    const openAiIndex = NAMED_LLM_BINDINGS.findIndex(
      ({ provider_id }) => provider_id === "openai",
    );
    expect(openAiIndex).toBeGreaterThanOrEqual(0);
    const canonical = namedLlmProfile(openAiIndex, true);
    const profiles = [0, 1].map((offset) => assertProfileMatchesTemplate({
      ...canonical,
      alias: `OpenAI ${offset + 1}`,
      credential_ref: indexedId("credential", 500 + offset),
      profile_id: indexedId("provider_profile", 500 + offset),
    }));
    const configured = createProviderConfigSnapshot({
      defaults: {},
      profiles,
      revision: 73,
      agent_defaults: {},
      schema_version: 6,
    });
    const http = new ScriptedHttp();
    const releases: Array<(response: ProviderHttpResponse) => void> = [];
    http.operation = async () => new Promise((resolve) => releases.push(resolve));
    const { host } = hostHarness({ http });
    await host.applyStartupSnapshot(configured);

    const signal = new AbortController().signal;
    const pending = profiles.map(({ profile_id }) =>
      host.testConnection(profile_id, signal)
    );
    await vi.waitFor(() => expect(http.requests).toHaveLength(2));
    expect(http.requests.map((request) => request.credential?.purpose.profile_id)).toEqual(
      profiles.map(({ profile_id }) => profile_id),
    );
    expect(http.requests.map((request) => request.credential?.credential_ref)).toEqual(
      profiles.map(({ credential_ref }) => credential_ref),
    );
    for (const release of releases) {
      release({
        body: new TextEncoder().encode(JSON.stringify({
          data: [{ id: canonical.models[0]!.model_id, object: "model" }],
          object: "list",
        })),
        headers: {},
        status: 200,
      });
    }
    await expect(Promise.all(pending)).resolves.toEqual(
      profiles.map((profile) => ({
        mode: "remote-safe",
        model_id: profile.models[0]!.model_id,
        provider_id: "openai",
      })),
    );
  });

  it("rejects mismatched named LLM adapter, provider, or template version before resources", async () => {
    const canonical = namedLlmProfile(0, true);
    const candidates: SafeProviderProfileV4[] = [
      {
        ...canonical,
        adapter: ADAPTER,
        models: canonical.models.map((modelValue) => ({
          ...modelValue,
          adapter: ADAPTER,
        })),
      },
      {
        ...canonical,
        models: canonical.models.map((modelValue) => ({
          ...modelValue,
          provider_id: "moonshot",
        })),
        provider_id: "moonshot",
      },
      { ...canonical, template_version: 2 },
    ];

    for (const [index, candidate] of candidates.entries()) {
      let credentialResolutions = 0;
      const http = new ScriptedHttp();
      const clock = new ManualClock();
      const host = hostHarness({
        clock,
        credentialResolver: {
          async resolve(): Promise<CredentialLease> {
            credentialResolutions += 1;
            throw new Error("Mismatched authority must not resolve credentials");
          },
        },
        http,
      }).host;
      const mismatched = createProviderConfigSnapshot({
        defaults: {},
        profiles: [candidate],
        revision: 80 + index,
        agent_defaults: {},
        schema_version: 6,
      });
      await expect(host.applyStartupSnapshot(mismatched)).rejects.toMatchObject({
        code: "CONFIG_INVALID",
      });
      expect(credentialResolutions).toBe(0);
      expect(http.requests).toEqual([]);
      expect(clock.timeoutCalls).toBe(0);
    }
  });

  it("tracks every retained/restored lease against a removal reservation", async () => {
    const reservations = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        async hasCredentialReferences() { return false; },
        async hasProfileReferences() { return false; },
      },
      reservationTimeoutMs: 5_000,
      timer: {
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      },
    });
    const { host } = hostHarness({ removalReservations: reservations });
    await host.applyStartupSnapshot(SNAPSHOT_A);

    const active = host.retainCurrent();
    await expect(reservations.reserveProfile(PROFILE_ID, []))
      .resolves.toEqual({ referenced: true });
    active.release();

    const reserved = await reservations.reserveProfile(PROFILE_ID, []);
    expect(reserved.referenced).toBe(false);
    expect(() => host.retainCurrent()).toThrow();
    await expect(host.restore(SNAPSHOT_A)).rejects.toThrow();

    reservations.release(reserved.reservation_id!);
    const restored = await host.restore(SNAPSHOT_A);
    restored.release();
  });

  it("issues an Agent-scoped current lease with the independent planning default", async () => {
    const { host } = hostHarness();
    await host.applyStartupSnapshot(AGENT_SNAPSHOT_A);

    const direct = host.retainCurrent();
    const agent = host.retainAgentCurrent();
    expect(direct.defaults.text).toEqual(SNAPSHOT_A.defaults.text);
    expect(agent.snapshot.agent_defaults.planning).toEqual(
      SNAPSHOT_A.defaults.text,
    );
    expect(agent.resolveText(AGENT_SNAPSHOT_A.agent_defaults.planning!))
      .toBeDefined();
    const restoredAgent = await host.restore(
      AGENT_SNAPSHOT_A,
      "task_agent_scope_restore",
      "agent-interactive",
    );
    expect(restoredAgent.resolveText(
      AGENT_SNAPSHOT_A.agent_defaults.planning!,
    )).toBeDefined();
    direct.release();
    agent.release();
    restoredAgent.release();
  });

  it("prepares without activation and activates only the selected token", async () => {
    const { host } = hostHarness();
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    expect(host.currentSnapshotId()).toBeNull();
    await expect(host.activatePrepared(prepared.prepared_id)).resolves.toEqual({
      snapshot_id: SNAPSHOT_A.snapshot_id,
    });
    await expect(host.prepareSnapshot(INVALID_SNAPSHOT)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(host.currentSnapshotId()).toBe(SNAPSHOT_A.snapshot_id);
  });

  it("lists I2V capabilities only from the active immutable registry", async () => {
    const { host } = hostHarness();

    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
    await host.activatePrepared(prepared.prepared_id);
    await expect(host.listImageToVideoCapabilities()).resolves.toEqual([]);
  });

  it("lists Action Transfer capabilities only from the active immutable registry", async () => {
    const { host } = hostHarness();

    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
    const prepared = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
    await host.activatePrepared(prepared.prepared_id);
    await expect(host.listActionTransferCapabilities()).resolves.toEqual([]);
  });

  it("discards before activation and rejects unknown, reused, and superseded IDs", async () => {
    const { host } = hostHarness();
    const discarded = await host.prepareSnapshot(SNAPSHOT_A);
    await expect(host.discardPrepared(discarded.prepared_id)).resolves.toBeUndefined();
    await expect(host.activatePrepared(discarded.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });

    const superseded = await host.prepareSnapshot(SNAPSHOT_A);
    const current = await host.prepareSnapshot(SNAPSHOT_B);
    await expect(host.activatePrepared(superseded.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
    await expect(host.activatePrepared("provider_prepared_01j00000000000000000000999"))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await host.activatePrepared(current.prepared_id);
    await expect(host.activatePrepared(current.prepared_id)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("starts with no Provider capability and performs no I/O while constructing or preparing", async () => {
    const { host, http, transportConstructions } = hostHarness();
    const initial = host.retainCurrent();
    expect(initial.catalog).toEqual([]);
    try {
      initial.resolveText({
        model_id: "none",
        profile_id: "provider_profile_01j00000000000000000000999",
        provider_id: "none",
      });
      throw new Error("Expected the empty Registry to reject Text resolution");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderOperationError);
      expect((error as ProviderOperationError).failure.code).toBe("CAPABILITY_UNAVAILABLE");
    }
    initial.release();

    await host.prepareSnapshot(SNAPSHOT_A);
    expect(transportConstructions()).toBeGreaterThan(0);
    expect(http.requests).toEqual([]);
  });

  it("activates unrelated providers beside dormant RunningHub without I/O or workflow execution", async () => {
    const { host, http } = hostHarness();

    await expect(host.applyStartupSnapshot(SNAPSHOT_WITH_DORMANT_RUNNINGHUB))
      .resolves.toEqual({
        snapshot_id: SNAPSHOT_WITH_DORMANT_RUNNINGHUB.snapshot_id,
      });

    expect(http.requests).toEqual([]);
    const lease = host.retainCurrent();
    expect(lease.catalog.map(({ model }) => model.provider_id)).toEqual([
      "fixture-provider",
      "runninghub",
    ]);
    expect(lease.workflow_catalog).toEqual([]);
    expect(() => lease.resolveWorkflow({
      model_id: "workflow-runtime",
      profile_id: DORMANT_PROFILE_ID,
      provider_id: "runninghub",
      workflow_id: "image-flux",
    }, "image-flux")).toThrow(ProviderOperationError);
    lease.release();
  });

  it("restores an old snapshot lease without replacing the active snapshot", async () => {
    const { host } = hostHarness();
    await host.applyStartupSnapshot(SNAPSHOT_A);
    await host.applyStartupSnapshot(SNAPSHOT_B);

    const restored = await host.restore(SNAPSHOT_A);
    expect(restored.snapshot_id).toBe(SNAPSHOT_A.snapshot_id);
    expect(host.currentSnapshotId()).toBe(SNAPSHOT_B.snapshot_id);
    restored.release();
  });

  it("runs zero-request local validation and returns only safe identity", async () => {
    const { host, http } = hostHarness();
    await host.applyStartupSnapshot(SNAPSHOT_A);

    await expect(host.listConnectionCapabilities()).resolves.toEqual([{
      mode: "local-validation",
      profile_id: PROFILE_ID,
    }]);

    await expect(host.testConnection(PROFILE_ID, new AbortController().signal))
      .resolves.toEqual({
        mode: "local-validation",
        model_id: SNAPSHOT_A.profiles[0]!.models[0]!.model_id,
        provider_id: "fixture-provider",
      });
    expect(http.requests).toHaveLength(0);
  });

  it("composes direct media without construction I/O and validates locally", async () => {
    const { host, http, lifecycle } = directHostHarness();

    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_A);
    await expect(host.listConnectionCapabilities()).resolves.toEqual([{
      mode: "local-validation",
      profile_id: DIRECT_PROFILE.profile_id,
    }]);
    await expect(host.testConnection(
      DIRECT_PROFILE.profile_id,
      new AbortController().signal,
    )).resolves.toEqual({
      mode: "local-validation",
      model_id: DIRECT_MODEL.model_id,
      provider_id: DIRECT_MODEL.provider_id,
    });

    expect(http.requests).toEqual([]);
    expect(lifecycle).toContain(
      `validate:${DIRECT_SNAPSHOT_A.snapshot_id}:${DIRECT_PROFILE.profile_id}`,
    );
  });

  it("retains old direct leases and requests recovery from the original snapshot", async () => {
    const { host, lifecycle, recovered } = directHostHarness();
    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_A);
    const oldLease = host.retainCurrent();
    await host.applyStartupSnapshot(DIRECT_SNAPSHOT_B);

    expect(oldLease.snapshot_id).toBe(DIRECT_SNAPSHOT_A.snapshot_id);
    expect(oldLease.catalog.map(({ model }) => model.model_id)).toEqual([
      DIRECT_MODEL.model_id,
    ]);
    const restored = await host.restore(
      DIRECT_SNAPSHOT_A,
      "task_direct_media_host_recovery",
    );
    expect(restored.snapshot_id).toBe(DIRECT_SNAPSHOT_A.snapshot_id);
    expect(recovered()).toBeUndefined();
    expect(lifecycle).toContain(
      `recover:task_direct_media_host_recovery:${DIRECT_SNAPSHOT_A.snapshot_id}`,
    );

    restored.release();
    oldLease.release();
  });

  it("rejects pre-aborted local validation without HTTP", async () => {
    const cancelled = hostHarness();
    await cancelled.host.applyStartupSnapshot(SNAPSHOT_A);
    const controller = new AbortController();
    controller.abort();
    await expect(cancelled.host.testConnection(PROFILE_ID, controller.signal)).rejects.toMatchObject({
      code: "CANCELLED",
      message: "Provider operation failed",
    });
    expect(cancelled.http.requests).toHaveLength(0);
  });

  it("cannot activate or locally validate an OpenAI-compatible non-bearer profile", async () => {
    const { host, http } = hostHarness();

    await expect(host.applyStartupSnapshot(INCOMPATIBLE_CREDENTIAL_SNAPSHOT))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(host.testConnection(PROFILE_ID, new AbortController().signal))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(host.currentSnapshotId()).toBeNull();
    expect(http.requests).toHaveLength(0);
  });
});

it("restores exact task provider bindings by read only lookup without global migration",async()=>{
 const migration=vi.fn(async()=>{throw Error("restore_must_not_migrate");}),lookup=vi.fn(async()=>Object.freeze([]));
 const workflows={bindings:{migrateLegacyBindings:migration,runningHubMappingsForTask:lookup},catalog:{entries:[],comfyUiBundles:[],runningHubMappings:[],runningHubSources:[]},clientId:()=>"unused",createComfyUiRuntime:()=>{throw Error("unused");},resources:{},runningHubMaterializer:{}} as unknown as NonNullable<UtilityProviderHostDependencies["workflows"]>;
 const {host}=hostHarness({workflows});await host.applyStartupSnapshot(SNAPSHOT_A);
 const lease=await host.restore(SNAPSHOT_A,"task_original_recovery");
 expect(lease.snapshot_id).toBe(SNAPSHOT_A.snapshot_id);expect(lookup).toHaveBeenCalledWith("task_original_recovery",SNAPSHOT_A.snapshot_id);expect(migration).not.toHaveBeenCalled();lease.release();
});
