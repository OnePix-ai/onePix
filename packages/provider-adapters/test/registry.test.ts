import { withJsonObjectEvidence } from "./fixtures/capability-evidence.js";
import { describe, expect, it } from "vitest";

import {
  type AudioTranscriptionPort,
  ProviderOperationError,
  type ImageGenerationPort,
  type ManagedTextGenerationPort,
  type ModelDescriptor,
  type ProviderCapability,
  type ProviderConfigSnapshot,
  type ProviderDescriptor,
  type ProviderInvocationScope,
  type RealtimeSpeechPort,
  type SpeechSynthesisPort,
  type StrictJsonRecord,
  type TextGenerationPort,
  type VideoGenerationPort,
  type VisionAnalysisPort,
  type WorkflowDescriptor,
  type WorkflowExecutionPort,
} from "@onepix/model-ports";

import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderRegistryManager,
  type DirectMediaModelBinding,
  type ProviderAdapterContext,
  type ProviderAdapterRegistration,
  type ProviderConnectionCapability,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";

const CLOCK: ProviderSemaphoreClock = {
  now: () => 0,
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const CONCURRENCY = new ProviderConcurrencyRegistry(CLOCK);
const HTTP = {} as never;
const PROFILE_A = "provider_profile_01j00000000000000000000000";
const PROFILE_B = "provider_profile_01j00000000000000000000001";

function profileId(entry: Pick<ModelDescriptor, "model_id" | "provider_id">): string {
  const identity = `${entry.provider_id}\u0000${entry.model_id}`;
  let bucket = 0;
  for (const character of identity) {
    bucket = (bucket * 31 + character.charCodeAt(0)) % 1_000_000;
  }
  return `provider_profile_01j${String(bucket).padStart(23, "0")}`;
}

function selection(
  entry: Pick<ModelDescriptor, "model_id" | "provider_id">,
  workflow_id?: string,
) {
  return {
    model_id: entry.model_id,
    profile_id: profileId(entry),
    provider_id: entry.provider_id,
    ...(workflow_id === undefined ? {} : { workflow_id }),
  };
}

function model(input: {
  readonly adapter?: { readonly id: string; readonly version: string };
  readonly capabilities?: readonly ProviderCapability[];
  readonly model_id?: string;
  readonly parameter_schema?: StrictJsonRecord;
  readonly provider_id?: string;
  readonly verified?: boolean;
  readonly version?: string;
} = {}): ModelDescriptor {
  return {
    adapter: input.adapter ?? { id: "adapter-a", version: "1.0.0" },
    capabilities: input.capabilities ?? ["text"],
    input_modalities: ["text"],
    model_id: input.model_id ?? "model-a",
    output_modalities: ["text"],
    parameter_schema: input.parameter_schema ?? {},
    provider_id: input.provider_id ?? "provider-a",
    verified: input.verified ?? true,
    version: input.version ?? "2026-07-28",
  };
}

function descriptor(input: {
  readonly adapter?: { readonly id: string; readonly version: string };
  readonly capabilities?: readonly ProviderCapability[];
  readonly provider_id?: string;
} = {}): ProviderDescriptor {
  return {
    adapter: input.adapter ?? { id: "adapter-a", version: "1.0.0" },
    capabilities: input.capabilities ?? ["text"],
    config_schema_version: 1,
    display_name: input.provider_id ?? "provider-a",
    provider_id: input.provider_id ?? "provider-a",
    transport_kinds: ["https"],
  };
}

function snapshot(
  profiles: readonly ModelDescriptor[],
  defaults: Readonly<Partial<Record<ProviderCapability, {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string;
  }>>> = {},
  revision = 1,
  agentDefault?: ModelDescriptor,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: Object.fromEntries(Object.entries(defaults).map(([capability, value]) => {
      const profile = profiles.find((entry) =>
        entry.model_id === value.model_id && entry.provider_id === value.provider_id
      );
      if (profile === undefined) return [capability, { ...value, profile_id: PROFILE_A }];
      return [capability, { ...value, profile_id: profileId(profile) }];
    })),
    profiles: profiles.map((entry, index) => ({
      adapter: entry.adapter,
      alias: `${entry.provider_id}-${entry.model_id}`,
      config: {},
      credential_kind: "bearer" as const,
      credential_ref: `credential_01j0000000000000000000000${index}`,
      display_name: entry.provider_id,
      enabled: true,
      limits: {
        concurrency: 1,
        connect_timeout_ms: 1_000,
        first_byte_timeout_ms: 1_000,
        idle_timeout_ms: 1_000,
        max_attempts: 1,
        retry_base_delay_ms: 1,
        retry_max_delay_ms: 1,
        total_timeout_ms: 1_000,
      },
      models: [entry],
      endpoint: { kind: "https", origin: `https://${entry.provider_id}.example`, proxy: null },
      profile_id: profileId(entry),
      provider_id: entry.provider_id,
      result_origins: [`https://${entry.provider_id}.example`],
      template_id: `template-${index}`,
      template_version: 1,
    })),
    revision,
    agent_defaults: agentDefault === undefined
      ? {}
      : { planning: selection(agentDefault) },
    schema_version: 6,
  });
}

function registration(
  entry = model(),
  options: {
    readonly descriptor?: ProviderDescriptor;
    readonly connection?: ProviderConnectionCapability;
    readonly directMediaBindings?: readonly DirectMediaModelBinding[];
    readonly dispose?: () => void;
    readonly createImage?: (model: ModelDescriptor, context: ProviderAdapterContext) => ImageGenerationPort;
    readonly createManagedText?: (
      model: ModelDescriptor,
      context: ProviderAdapterContext,
    ) => ManagedTextGenerationPort;
    readonly createRealtimeSpeech?: (
      model: ModelDescriptor,
      context: ProviderAdapterContext,
    ) => RealtimeSpeechPort;
    readonly createSpeech?: (model: ModelDescriptor, context: ProviderAdapterContext) => SpeechSynthesisPort;
    readonly createText?: (model: ModelDescriptor, context: ProviderAdapterContext) => TextGenerationPort;
    readonly createTranscription?: (
      model: ModelDescriptor,
      context: ProviderAdapterContext,
    ) => AudioTranscriptionPort;
    readonly createVideo?: (model: ModelDescriptor, context: ProviderAdapterContext) => VideoGenerationPort;
    readonly createVision?: (model: ModelDescriptor, context: ProviderAdapterContext) => VisionAnalysisPort;
    readonly createWorkflow?: (
      model: ModelDescriptor,
      workflow: WorkflowDescriptor,
      context: ProviderAdapterContext,
    ) => WorkflowExecutionPort;
    readonly workflows?: readonly WorkflowDescriptor[];
    readonly profile_id?: string;
  } = {},
): ProviderAdapterRegistration {
  return {
    connection: options.connection ?? Object.freeze({ mode: "local-validation" as const }),
    descriptor: options.descriptor ?? descriptor({
      adapter: entry.adapter,
      capabilities: entry.capabilities as readonly ProviderCapability[],
      provider_id: entry.provider_id,
    }),
    models: [entry],
    profile_id: options.profile_id ?? profileId(entry),
    dispose: options.dispose ?? (() => undefined),
    ...(entry.capabilities.includes("text")
      ? {
          createText: options.createText === undefined
            ? () => ({ generate: async () => { throw new Error("not used"); } })
            : (registered: ModelDescriptor, context: ProviderAdapterContext) =>
                options.createText!(registered, context),
        }
      : {}),
    ...(options.createImage === undefined ? {} : { createImage: options.createImage }),
    ...(options.createManagedText === undefined
      ? {}
      : { createManagedText: options.createManagedText }),
    ...(options.createRealtimeSpeech === undefined
      ? {}
      : { createRealtimeSpeech: options.createRealtimeSpeech }),
    ...(options.createSpeech === undefined ? {} : { createSpeech: options.createSpeech }),
    ...(options.createTranscription === undefined
      ? {}
      : { createTranscription: options.createTranscription }),
    ...(options.createVideo === undefined ? {} : { createVideo: options.createVideo }),
    ...(options.createVision === undefined ? {} : { createVision: options.createVision }),
    ...(options.createWorkflow === undefined ? {} : { createWorkflow: options.createWorkflow }),
    ...(options.directMediaBindings === undefined ? {} : { directMediaBindings: options.directMediaBindings }),
    ...(options.workflows === undefined ? {} : { workflows: options.workflows }),
  };
}

function workflow(
  entry: ModelDescriptor,
  workflow_id = "image-flux",
  adapter = entry.adapter,
): WorkflowDescriptor {
  return {
    adapter,
    capabilities: ["image"],
    digest: "a".repeat(64),
    display_name: workflow_id,
    model_id: entry.model_id,
    parameter_schema: {},
    provider_id: entry.provider_id,
    supports_cancel: true,
    version: "1.0.0",
    workflow_id,
  };
}

function build(
  config: ProviderConfigSnapshot,
  registrations: readonly ProviderAdapterRegistration[] = config.profiles.map((profile) =>
    registration(profile.models[0]!, { profile_id: profile.profile_id }),
  ),
  invocationScopes: Readonly<Record<string, readonly ProviderInvocationScope[]>> =
    Object.freeze(Object.fromEntries(config.profiles.map((profile) => [
      profile.profile_id,
      Object.freeze(["agent-interactive", "direct"] as const),
    ]))),
): ImmutableProviderRegistrySnapshot {
  return new ImmutableProviderRegistrySnapshot({
    concurrency: CONCURRENCY,
    http: HTTP,
    invocation_scopes_by_profile: invocationScopes,
    registrations,
    snapshot: config,
  });
}

function expectCapabilityUnavailable(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderOperationError);
    expect((error as ProviderOperationError).failure).toMatchObject({
      code: "CAPABILITY_UNAVAILABLE",
      phase: "configure",
      retryable: false,
    });
    return;
  }
  throw new Error("Expected CAPABILITY_UNAVAILABLE");
}

function expectUnavailableState(action: () => unknown): void {
  expect(action).toThrowError(TypeError);
  expect(action).toThrow("Provider registry is unavailable");
}

describe("ImmutableProviderRegistrySnapshot", () => {
  it.each(["unknown", "supported"] as const)("resolves custom unverified Text with %s structured evidence without promoting identity", (state) => {
    const explicit = model({ verified: false, model_id: "manual-custom-model", provider_id: "openai-compatible" });
    const unselected = snapshot([explicit]);
    const configured = state === "supported" ? withJsonObjectEvidence(unselected.profiles[0]!).models[0]! : explicit;
    const config = snapshot([configured], { text: { model_id: configured.model_id, provider_id: configured.provider_id } }, 1, configured);
    const text: TextGenerationPort = { generate: async () => { throw new Error("Generation is not called by resolution"); } };
    const registry = build(config, [registration(configured, { createText: () => text })]);
    const direct = registry.retainForScope("direct");
    const agent = registry.retainForScope("agent-interactive");
    expect(registry.resolveText(selection(configured))).toBe(text);
    expect(direct.resolveText(selection(configured))).toBe(text);
    expect(agent.resolveText(selection(configured))).toBe(text);
    expect(config.profiles[0]?.models[0]?.verified).toBe(false);
    expect(config.profiles[0]?.models[0]?.capability_observations).toEqual(configured.capability_observations);
    expect(direct.defaults.text).toEqual(selection(configured));
    direct.release();
    agent.release();
  });

  it.each([true, false])("keeps pending catalog Text unavailable when identity verified is %s", (verified) => {
    const configured = { ...model({ verified }), catalog_status: "pending" as const };
    const registry = build(snapshot([configured]), [registration(configured)]);
    expectCapabilityUnavailable(() => registry.resolveText(selection(configured)));
  });

  it("does not turn an unverified nontext declaration into a candidate through Text evidence", () => {
    const explicit = model({ capabilities: ["text", "speech"], verified: false });
    const configured = withJsonObjectEvidence(snapshot([explicit]).profiles[0]!).models[0]!;
    const registry = build(snapshot([configured]), [registration(configured, { createSpeech: () => ({} as SpeechSynthesisPort) })]);
    expect(registry.resolveText(selection(configured))).toBeDefined();
    expectCapabilityUnavailable(() => registry.resolveSpeech(selection(configured)));
  });

  it("resolves provider-managed text only from an Agent-interactive lease", () => {
    const configured = model({ model_id: "managed-model", provider_id: "managed-provider" });
    const config = snapshot([configured]);
    const managed: ManagedTextGenerationPort = {
      async generate() { throw new Error("not used"); },
      async generateManaged() { throw new Error("not used"); },
    };
    const registry = build(config, [registration(configured, {
      createManagedText: () => managed,
    })]);
    const direct = registry.retainForScope("direct");
    const agent = registry.retainForScope("agent-interactive");

    expectCapabilityUnavailable(() => registry.resolveManagedText(selection(configured)));
    expectCapabilityUnavailable(() => direct.resolveManagedText!(selection(configured)));
    expect(agent.resolveManagedText!(selection(configured))).toBe(managed);
    direct.release();
    agent.release();
  });

  it("resolves realtime speech from every declared invocation scope", () => {
    const configured = {
      ...model({
        capabilities: ["realtime-speech"],
        model_id: "realtime-model",
        provider_id: "realtime-provider",
      }),
      input_modalities: ["audio", "text"] as const,
      output_modalities: ["audio", "text"] as const,
    };
    const realtime = {} as RealtimeSpeechPort;
    const registry = build(
      snapshot([configured], {
        "realtime-speech": {
          model_id: configured.model_id,
          provider_id: configured.provider_id,
        },
      }),
      [registration(configured, {
        createRealtimeSpeech: () => realtime,
      })],
      Object.freeze({
        [profileId(configured)]: Object.freeze([
          "agent-interactive",
          "direct",
        ] as const),
      }),
    );
    const direct = registry.retainForScope("direct");
    const agent = registry.retainForScope("agent-interactive");

    expect(direct.defaults).toMatchObject({ "realtime-speech": selection(configured) });
    expect(agent.defaults).toMatchObject({ "realtime-speech": selection(configured) });
    expect(registry.resolveRealtimeSpeech(selection(configured))).toBe(realtime);
    expect(direct.resolveRealtimeSpeech!(selection(configured))).toBe(realtime);
    expect(agent.resolveRealtimeSpeech!(selection(configured))).toBe(realtime);
    direct.release();
    agent.release();

    const unverified = { ...configured, verified: false };
    const unverifiedRegistry = build(
      snapshot([unverified]),
      [registration(unverified, { createRealtimeSpeech: () => realtime })],
      Object.freeze({
        [profileId(unverified)]: Object.freeze([
          "agent-interactive",
          "direct",
        ] as const),
      }),
    );
    const unverifiedAgent = unverifiedRegistry.retainForScope("agent-interactive");
    expectCapabilityUnavailable(() =>
      unverifiedAgent.resolveRealtimeSpeech!(selection(unverified))
    );
    unverifiedAgent.release();
  });

  it("rejects a realtime speech default without its exact factory", () => {
    const configured = model({
      capabilities: ["realtime-speech"],
      model_id: "realtime-model",
      provider_id: "realtime-provider",
    });

    expect(() => build(snapshot([configured], {
      "realtime-speech": {
        model_id: configured.model_id,
        provider_id: configured.provider_id,
      },
    }))).toThrow();
  });

  it("isolates Agent-only registrations in scope-bound retained leases", () => {
    const ordinary = model({ model_id: "ordinary", provider_id: "ordinary" });
    const agentOnly = model({ model_id: "token-plan", provider_id: "token-plan" });
    const configured = snapshot([ordinary, agentOnly], {
      text: {
        model_id: ordinary.model_id,
        provider_id: ordinary.provider_id,
      },
    });
    const registry = build(
      configured,
      configured.profiles.map((profile) =>
        registration(profile.models[0]!, { profile_id: profile.profile_id })
      ),
      Object.freeze({
        [profileId(agentOnly)]: Object.freeze(["agent-interactive"] as const),
        [profileId(ordinary)]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
    );

    const direct = registry.retainForScope("direct");
    const agent = registry.retainForScope("agent-interactive");
    const retainedAgent = agent.retain();
    expect(direct.catalog.map(({ model }) => model.model_id)).toEqual(["ordinary"]);
    expect(direct.defaults.text).toEqual(selection(ordinary));
    expectCapabilityUnavailable(() => direct.resolveText(selection(agentOnly)));
    expect(agent.catalog.map(({ model }) => model.model_id)).toEqual([
      "ordinary",
      "token-plan",
    ]);
    expect(agent.resolveText(selection(ordinary))).toBeDefined();
    expect(agent.resolveText(selection(agentOnly))).toBeDefined();
    expect(retainedAgent.catalog.map(({ model }) => model.model_id)).toEqual([
      "ordinary",
      "token-plan",
    ]);
    direct.release();
    retainedAgent.release();
    agent.release();
  });

  it("rejects incomplete, non-canonical, or mismatched scope authority", () => {
    const configured = model();
    const config = snapshot([configured]);
    const exact = {
      [profileId(configured)]: Object.freeze(["agent-interactive", "direct"] as const),
    };
    expect(() => build(config, undefined, null as never)).toThrow();
    expect(() => build(config, undefined, {})).toThrow();
    expect(() => build(config, undefined, {
      ...exact,
      [PROFILE_B]: ["direct"],
    })).toThrow();
    expect(() => build(config, undefined, {
      [profileId(configured)]: [],
    })).toThrow();
    expect(() => build(config, undefined, {
      [profileId(configured)]: ["direct", "agent-interactive"],
    })).toThrow();
    expect(() => build(config, undefined, {
      [profileId(configured)]: ["direct", "direct"],
    } as never)).toThrow();
    expect(() => build(
      snapshot([configured], {}, 1, configured),
      undefined,
      { [profileId(configured)]: ["direct"] },
    )).toThrow();
  });

  it("resolves the same provider and model through two profile registrations", () => {
    const configured = model();
    const profiles = [
      { alias: "Production", profile_id: PROFILE_A },
      { alias: "Staging", profile_id: PROFILE_B },
    ] as const;
    const config = createProviderConfigSnapshot({
      defaults: {},
      profiles: profiles.map(({ alias, profile_id }) => ({
        adapter: configured.adapter,
        alias,
        config: {},
        credential_kind: "bearer" as const,
        credential_ref: "credential_01j00000000000000000000000",
        display_name: configured.provider_id,
        enabled: true,
        endpoint: { kind: "https" as const, origin: "https://provider-a.example", proxy: null },
        limits: {
          concurrency: 1,
          connect_timeout_ms: 1_000,
          first_byte_timeout_ms: 1_000,
          idle_timeout_ms: 1_000,
          max_attempts: 1,
          retry_base_delay_ms: 1,
          retry_max_delay_ms: 1,
          total_timeout_ms: 1_000,
        },
        models: [configured],
        profile_id,
        provider_id: configured.provider_id,
        result_origins: ["https://provider-a.example"],
        template_id: "provider-a",
        template_version: 1,
      })),
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const textA = {} as TextGenerationPort;
    const textB = {} as TextGenerationPort;
    const registrations = [
      {
        ...registration(configured, { createText: () => textA }),
        profile_id: PROFILE_A,
      },
      {
        ...registration(configured, { createText: () => textB }),
        profile_id: PROFILE_B,
      },
    ];
    const registry = build(config, registrations);

    expect(registry.resolveText({
      model_id: configured.model_id,
      profile_id: PROFILE_A,
      provider_id: configured.provider_id,
    })).toBe(textA);
    expect(registry.resolveText({
      model_id: configured.model_id,
      profile_id: PROFILE_B,
      provider_id: configured.provider_id,
    })).toBe(textB);
    expect(registry.catalog.map(({ alias, profile_id }) => ({ alias, profile_id })))
      .toEqual(profiles);
  });

  it("rejects a profile/provider mismatch without searching another instance", () => {
    const configured = model();
    const config = createProviderConfigSnapshot({
      defaults: {},
      profiles: [{
        adapter: configured.adapter,
        alias: "Production",
        config: {},
        credential_kind: "bearer",
        credential_ref: "credential_01j00000000000000000000000",
        display_name: configured.provider_id,
        enabled: true,
        endpoint: { kind: "https", origin: "https://provider-a.example", proxy: null },
        limits: {
          concurrency: 1,
          connect_timeout_ms: 1_000,
          first_byte_timeout_ms: 1_000,
          idle_timeout_ms: 1_000,
          max_attempts: 1,
          retry_base_delay_ms: 1,
          retry_max_delay_ms: 1,
          total_timeout_ms: 1_000,
        },
        models: [configured],
        profile_id: PROFILE_A,
        provider_id: configured.provider_id,
        result_origins: ["https://provider-a.example"],
        template_id: "provider-a",
        template_version: 1,
      }],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const registry = build(config, [{
      ...registration(configured),
      profile_id: PROFILE_A,
    }]);

    expectCapabilityUnavailable(() => registry.resolveText({
      model_id: configured.model_id,
      profile_id: PROFILE_A,
      provider_id: "other",
    }));
  });

  it("sorts and freezes its catalog while passing the exact registration context to Text", () => {
    const alpha = model({ model_id: "alpha", provider_id: "provider-a" });
    const beta = model({
      adapter: { id: "adapter-b", version: "1.0.0" },
      model_id: "beta",
      provider_id: "provider-b",
    });
    const config = snapshot([beta, alpha]);
    let created: {
      readonly model_id: string;
      readonly profile: ProviderConfigSnapshot["profiles"][number];
      readonly snapshot_id: string;
    } | undefined;
    const registry = build(config, [
      registration(beta),
      registration(alpha, {
        createText: (registered, context) => {
          created = {
            model_id: registered.model_id,
            profile: context.profile,
            snapshot_id: context.snapshot_id,
          };
          return { generate: async () => { throw new Error("not used"); } };
        },
      }),
    ]);

    registry.resolveText(selection(alpha));

    expect(registry.catalog.map(({ model: entry }) => `${entry.provider_id}:${entry.model_id}`))
      .toEqual(["provider-b:beta", "provider-a:alpha"]);
    expect(created).toEqual({
      model_id: "alpha",
      profile: registry.snapshot.profiles.find(({ provider_id }) => provider_id === "provider-a"),
      snapshot_id: config.snapshot_id,
    });
    expect(Object.isFrozen(created?.profile)).toBe(true);
    expect(Object.isFrozen(created?.profile.limits)).toBe(true);
    expect(Object.isFrozen(created?.profile.models)).toBe(true);
    expect(Object.isFrozen(registry.catalog)).toBe(true);
    expect(Object.isFrozen(registry.catalog[0]!)).toBe(true);
    expect(Object.isFrozen(registry.defaults)).toBe(true);
    expect(Object.isFrozen(registry.snapshot.profiles[0]!.adapter)).toBe(true);
    expect(() => Reflect.apply(Array.prototype.push, registry.catalog, [registry.catalog[0]]))
      .toThrow();
  });

  it("rejects duplicate registration providers and duplicate configured model identities", () => {
    const configured = model();
    expect(() => build(snapshot([configured]), [registration(configured), registration(configured)])).toThrow();

    const duplicate = model({ model_id: configured.model_id, provider_id: configured.provider_id });
    expect(() => build(snapshot([configured, duplicate]))).toThrow();
  });

  it("rejects defaults that do not resolve to one enabled exact model candidate", () => {
    const configured = model();
    const safe = snapshot([configured]);
    const missing = {
      ...safe,
      defaults: { text: { model_id: "missing", profile_id: profileId(configured), provider_id: configured.provider_id } },
    } as ProviderConfigSnapshot;
    const mismatchedProvider = {
      ...safe,
      defaults: { text: { ...selection(configured), provider_id: "other-provider" } },
    } as ProviderConfigSnapshot;
    const disabled = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({ ...profile, enabled: false })),
    } as ProviderConfigSnapshot;
    expect(() => build(missing)).toThrow();
    expect(() => build(mismatchedProvider)).toThrow();
    expect(() => build({ ...disabled, defaults: { text: selection(configured) } })).toThrow();
  });

  it("does not resolve a disabled profile", () => {
    const configured = model();
    const safe = snapshot([configured]);
    const disabled = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({ ...profile, enabled: false })),
    } as ProviderConfigSnapshot;
    const registry = build(disabled);

    expectCapabilityUnavailable(() => registry.resolveText({
      model_id: configured.model_id,
      profile_id: profileId(configured),
      provider_id: configured.provider_id,
    }));
  });

  it("rejects provider, model, and capability mismatches before exposing a resolver", () => {
    const configured = model();
    const wrongModel = model({ model_id: "other" });
    expect(() => build(snapshot([configured]), [registration(wrongModel)])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      descriptor: descriptor({ capabilities: ["image"] }),
    })])).toThrow();

    const registry = build(snapshot([configured]));
    expectCapabilityUnavailable(() => registry.resolveText({
      model_id: "other",
      profile_id: profileId(configured),
      provider_id: configured.provider_id,
    }));
  });

  it("rejects non-default Text declarations without a Text factory", () => {
    const configured = model({ model_id: "non-default-text" });
    const { createText: _createText, ...withoutTextFactory } = registration(configured);

    expect(() => build(snapshot([configured]), [withoutTextFactory])).toThrow();
  });

  it("rejects a Text factory when the registration does not declare Text", () => {
    const configured = model({
      capabilities: ["speech"],
      model_id: "speech-only",
    });
    const speechRegistration = registration(configured, {
      createSpeech: () => ({} as SpeechSynthesisPort),
    });

    expect(() => build(snapshot([configured]), [{
      ...speechRegistration,
      createText: () => ({} as TextGenerationPort),
    }])).toThrow();
  });

  it("returns typed capability failures for every non-Text registry resolver", () => {
    const registry = build(snapshot([model()]));
    const unavailableSelection = selection(model());

    expectCapabilityUnavailable(() => registry.resolveVision(unavailableSelection));
    expectCapabilityUnavailable(() => registry.resolveImage(unavailableSelection));
    expectCapabilityUnavailable(() => registry.resolveVideo(unavailableSelection));
    expectCapabilityUnavailable(() => registry.resolveSpeech(unavailableSelection));
    expectCapabilityUnavailable(() => registry.resolveTranscription(unavailableSelection));
    expectCapabilityUnavailable(() => registry.resolveWorkflow(unavailableSelection, "image-flux"));
  });

  it("resolves Transcription only through its exact Agent-scoped factory", () => {
    const configured = model({
      capabilities: ["transcription"],
      model_id: "asr-model",
      provider_id: "asr-provider",
    });
    const transcriptionPort = {} as AudioTranscriptionPort;
    const config = snapshot([configured], {
      transcription: {
        model_id: configured.model_id,
        provider_id: configured.provider_id,
      },
    });
    const registry = build(
      config,
      [registration(configured, {
        createTranscription: () => transcriptionPort,
      })],
      Object.freeze({
        [profileId(configured)]: Object.freeze(["agent-interactive"] as const),
      }),
    );
    const direct = registry.retainForScope("direct");
    const agent = registry.retainForScope("agent-interactive");

    expect(direct.defaults.transcription).toBeUndefined();
    expectCapabilityUnavailable(() =>
      direct.resolveTranscription(selection(configured))
    );
    expect(agent.defaults.transcription).toEqual(selection(configured));
    expect(agent.resolveTranscription(selection(configured))).toBe(
      transcriptionPort,
    );
    direct.release();
    agent.release();
  });

  it("resolves Vision, Image, Video, and Speech only through their exact factories", () => {
    const parameters = createDirectMediaParameterValidator({
      quality: { kind: "enum", values: ["standard", "high"] },
    });
    const configured = model({
      adapter: { id: "dashscope-media", version: "1.0.0" },
      capabilities: ["vision", "image", "video", "speech"],
      model_id: "exact-media-model",
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      version: "2026-08-01",
    });
    const protocol = (input: {
      readonly capability: "vision" | "image" | "video";
      readonly operation: "dashscope-vision" | "dashscope-image" | "dashscope-video";
      readonly protocol: string;
      readonly submission: "synchronous" | "async-task";
    }) => createDirectMediaModelBinding({
      model: configured,
      parameters,
      profile_id: profileId(configured),
      protocol: createDirectMediaProtocolBinding({
        adapter: configured.adapter,
        capability: input.capability,
        input_roles: input.capability === "image" ? ["reference_image"] : [],
        model_id: configured.model_id,
        model_version: configured.version,
        operation: input.operation,
        output_policy: input.capability === "vision" ? "none" : "dashscope-managed",
        protocol: input.protocol,
        provider_id: configured.provider_id,
        submission: input.submission,
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
    const visionPort = {} as VisionAnalysisPort;
    const imagePort = {} as ImageGenerationPort;
    const videoPort = {} as VideoGenerationPort;
    const speechPort = {} as SpeechSynthesisPort;
    const registry = build(snapshot([configured], {
      image: { model_id: configured.model_id, provider_id: configured.provider_id },
      speech: { model_id: configured.model_id, provider_id: configured.provider_id },
      video: { model_id: configured.model_id, provider_id: configured.provider_id },
      vision: { model_id: configured.model_id, provider_id: configured.provider_id },
    }), [registration(configured, {
      createImage: () => imagePort,
      createSpeech: () => speechPort,
      createVideo: () => videoPort,
      createVision: () => visionPort,
      directMediaBindings: [
        protocol({ capability: "vision", operation: "dashscope-vision", protocol: "dashscope-vl-sync", submission: "synchronous" }),
        protocol({ capability: "image", operation: "dashscope-image", protocol: "dashscope-image-sync", submission: "synchronous" }),
        protocol({ capability: "video", operation: "dashscope-video", protocol: "dashscope-video-async", submission: "async-task" }),
      ],
    })]);
    const configuredSelection = selection(configured);

    expect(registry.resolveVision(configuredSelection)).toBe(visionPort);
    expect(registry.resolveImage(configuredSelection)).toBe(imagePort);
    expect(registry.resolveVideo(configuredSelection)).toBe(videoPort);
    expect(registry.resolveSpeech(configuredSelection)).toBe(speechPort);
  });

  it("returns frozen exact video input roles only for a resolvable direct model", () => {
    const parameters = createDirectMediaParameterValidator({});
    const configured = model({
      adapter: { id: "dashscope-media", version: "1.0.0" },
      capabilities: ["video"],
      model_id: "wan2.7-i2v-2026-04-25",
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      version: "2026-04-25",
    });
    const binding = createDirectMediaModelBinding({
      model: configured,
      parameters,
      profile_id: profileId(configured),
      protocol: createDirectMediaProtocolBinding({
        adapter: configured.adapter,
        capability: "video",
        input_roles: ["first_frame", "last_frame", "driving_audio"],
        model_id: configured.model_id,
        model_version: configured.version,
        operation: "dashscope-video",
        output_policy: "dashscope-managed",
        protocol: "dashscope-video-wan-media",
        provider_id: configured.provider_id,
        submission: "async-task",
        supports_cancel: true,
        version: "1.0.0",
      }),
    });
    const registry = build(snapshot([configured]), [registration(configured, {
      createVideo: () => ({} as VideoGenerationPort),
      directMediaBindings: [binding],
    })]);
    const configuredSelection = selection(configured);

    const roles = registry.videoInputRoles(configuredSelection);

    expect(roles).toEqual(["first_frame", "last_frame", "driving_audio"]);
    expect(Object.isFrozen(roles)).toBe(true);
    expect(() => (roles as string[]).push("reference_image")).toThrow();
    expectCapabilityUnavailable(() => registry.videoInputRoles({
      ...configuredSelection,
      workflow_id: "i2v-ltx2",
    }));

    const unverified = { ...configured, verified: false };
    expect(() => build(snapshot([unverified]), [
      registration(configured, {
        createVideo: () => ({} as VideoGenerationPort),
        directMediaBindings: [binding],
      }),
    ])).toThrow();
  });

  it("rejects missing, duplicate, or identity-mismatched direct-media bindings and factories", () => {
    const parameters = createDirectMediaParameterValidator({});
    const configured = model({
      adapter: { id: "dashscope-media", version: "1.0.0" },
      capabilities: ["image"],
      model_id: "wan2.7-image",
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      version: "2026-01-01",
    });
    const exact = createDirectMediaModelBinding({
      model: configured,
      parameters,
      profile_id: profileId(configured),
      protocol: createDirectMediaProtocolBinding({
        adapter: configured.adapter,
        capability: "image",
        input_roles: ["reference_image"],
        model_id: configured.model_id,
        model_version: configured.version,
        operation: "dashscope-image",
        output_policy: "dashscope-managed",
        protocol: "dashscope-image-2.7-sync",
        provider_id: configured.provider_id,
        submission: "synchronous",
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
    const otherModel = { ...configured, model_id: "wan2.7-image-pro" };
    const { digest: _digest, ...otherProtocolBody } = exact.protocol;
    const other = createDirectMediaModelBinding({
      model: otherModel,
      parameters,
      profile_id: profileId(otherModel),
      protocol: createDirectMediaProtocolBinding({
        ...otherProtocolBody,
        model_id: otherModel.model_id,
      }),
    });
    const factory = () => ({} as ImageGenerationPort);

    expect(() => build(snapshot([configured]), [registration(configured, {
      createImage: factory,
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      directMediaBindings: [exact],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createImage: factory,
      directMediaBindings: [exact, exact],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createImage: factory,
      directMediaBindings: [other],
    })])).toThrow();
  });

  it("rejects an unverified direct-media default even when its exact binding exists", () => {
    const parameters = createDirectMediaParameterValidator({});
    const registered = model({
      adapter: { id: "dashscope-media", version: "1.0.0" },
      capabilities: ["image"],
      model_id: "wan2.7-image",
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      version: "2026-01-01",
    });
    const binding = createDirectMediaModelBinding({
      model: registered,
      parameters,
      profile_id: profileId(registered),
      protocol: createDirectMediaProtocolBinding({
        adapter: registered.adapter,
        capability: "image",
        input_roles: [],
        model_id: registered.model_id,
        model_version: registered.version,
        operation: "dashscope-image",
        output_policy: "dashscope-managed",
        protocol: "dashscope-image-text-sync",
        provider_id: registered.provider_id,
        submission: "synchronous",
        supports_cancel: false,
        version: "1.0.0",
      }),
    });
    const unverified = { ...registered, verified: false };

    expect(() => build(snapshot([unverified], {
      image: { model_id: registered.model_id, provider_id: registered.provider_id },
    }), [registration(registered, {
      createImage: () => ({} as ImageGenerationPort),
      directMediaBindings: [binding],
    })])).toThrow();
  });

  it("requires an exact immutable registration-owned connection capability", () => {
    const configured = model();
    const base = registration(configured);

    expect(() => build(snapshot([configured]), [{
      ...base,
      connection: undefined,
    } as never])).toThrow();
    expect(() => build(snapshot([configured]), [{
      ...base,
      connection: { mode: "remote-safe" },
    } as never])).toThrow();
    expect(() => build(snapshot([configured]), [{
      ...base,
      connection: { mode: "local-validation", probe: async () => undefined },
    } as never])).toThrow();
  });

  it("resolves only exact ready workflow registrations and exposes a frozen sorted catalog", () => {
    const alpha = model({ capabilities: ["workflow"], model_id: "workflow-runtime", provider_id: "provider-a" });
    const beta = model({
      adapter: { id: "adapter-b", version: "1.0.0" },
      capabilities: ["workflow"],
      model_id: "workflow-runtime",
      provider_id: "provider-b",
    });
    const alphaWorkflow = workflow(alpha, "image-alpha");
    const betaWorkflow = workflow(beta, "image-beta");
    const alphaPort = {} as WorkflowExecutionPort;
    let created: {
      readonly model: ModelDescriptor;
      readonly profile: ProviderConfigSnapshot["profiles"][number];
      readonly workflow: WorkflowDescriptor;
    } | undefined;
    const registry = build(snapshot([beta, alpha]), [
      registration(beta, { createWorkflow: () => ({} as WorkflowExecutionPort), workflows: [betaWorkflow] }),
      registration(alpha, {
        createWorkflow: (registered, registeredWorkflow, context) => {
          created = { model: registered, profile: context.profile, workflow: registeredWorkflow };
          return alphaPort;
        },
        workflows: [alphaWorkflow],
      }),
    ]);

    expect(registry.workflow_catalog.map(({ workflow: entry }) =>
      `${entry.provider_id}:${entry.model_id}:${entry.workflow_id}`
    ))
      .toEqual(["provider-b:workflow-runtime:image-beta", "provider-a:workflow-runtime:image-alpha"]);
    expect(Object.isFrozen(registry.workflow_catalog)).toBe(true);
    expect(Object.isFrozen(registry.workflow_catalog[0])).toBe(true);
    expect(registry.resolveWorkflow(
      selection(alpha, alphaWorkflow.workflow_id),
      alphaWorkflow.workflow_id,
    )).toBe(alphaPort);
    expect(created).toEqual({
      model: alpha,
      profile: registry.snapshot.profiles.find(({ provider_id }) => provider_id === alpha.provider_id),
      workflow: alphaWorkflow,
    });

    expectCapabilityUnavailable(() => registry.resolveWorkflow({
      model_id: alpha.model_id,
      profile_id: profileId(alpha),
      provider_id: alpha.provider_id,
    }, alphaWorkflow.workflow_id));
    expectCapabilityUnavailable(() => registry.resolveWorkflow({
      model_id: alpha.model_id,
      profile_id: profileId(alpha),
      provider_id: alpha.provider_id,
      workflow_id: betaWorkflow.workflow_id,
    }, alphaWorkflow.workflow_id));
    expectCapabilityUnavailable(() => registry.resolveWorkflow({
      model_id: alpha.model_id,
      profile_id: profileId(alpha),
      provider_id: alpha.provider_id,
      workflow_id: "missing-workflow",
    }, "missing-workflow"));
  });

  it("rejects invalid workflow registrations and workflow defaults", () => {
    const configured = model({ capabilities: ["workflow"], model_id: "workflow-runtime" });
    const ready = workflow(configured);
    const defaults = snapshot([configured], {
      workflow: {
        model_id: configured.model_id,
        provider_id: configured.provider_id,
        workflow_id: ready.workflow_id,
      },
    });
    const factory = () => ({} as WorkflowExecutionPort);

    expect(() => build(snapshot([configured]), [registration(configured, {
      createWorkflow: factory,
      workflows: [ready, ready],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createWorkflow: factory,
      workflows: [{ ...ready, provider_id: "provider-b" }],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createWorkflow: factory,
      workflows: [{ ...ready, model_id: "other" }],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createWorkflow: factory,
      workflows: [{ ...ready, adapter: { id: "adapter-b", version: "1.0.0" } }],
    })])).toThrow();
    expect(() => build(defaults, [registration(configured, { workflows: [ready] })])).toThrow();
    expect(() => build(snapshot([configured], {
      workflow: { model_id: configured.model_id, provider_id: configured.provider_id },
    }), [registration(configured, { createWorkflow: factory, workflows: [ready] })])).toThrow();
    expect(() => build(snapshot([configured], {
      workflow: {
        model_id: configured.model_id,
        provider_id: configured.provider_id,
        workflow_id: "missing-workflow",
      },
    }), [registration(configured, { createWorkflow: factory, workflows: [ready] })])).toThrow();
  });

  it("fails closed for disabled, unverified, or capability-mismatched workflow models", () => {
    const configured = model({ capabilities: ["workflow"], model_id: "workflow-runtime" });
    const ready = workflow(configured);
    const registrationWithWorkflow = registration(configured, {
      createWorkflow: () => ({} as WorkflowExecutionPort),
      workflows: [ready],
    });
    const safe = snapshot([configured]);
    const disabled = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({ ...profile, enabled: false })),
    } as ProviderConfigSnapshot;
    const unverified = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({
        ...profile,
        models: profile.models.map((entry) => ({ ...entry, verified: false })),
      })),
    } as ProviderConfigSnapshot;
    const capabilityMismatched = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({
        ...profile,
        models: profile.models.map((entry) => ({ ...entry, capabilities: ["image"] })),
      })),
    } as ProviderConfigSnapshot;
    const configuredSelection = selection(configured, ready.workflow_id);

    expectCapabilityUnavailable(() => build(disabled, [registrationWithWorkflow])
      .resolveWorkflow(configuredSelection, ready.workflow_id));
    expect(() => build(unverified, [registrationWithWorkflow])).toThrow();
    expect(() => build(capabilityMismatched, [registrationWithWorkflow])).toThrow();
  });

  it("includes only fully ready workflows in the catalog", () => {
    const configured = model({ capabilities: ["workflow"], model_id: "workflow-runtime" });
    const ready = workflow(configured);
    const readyRegistration = registration(configured, {
      createWorkflow: () => ({} as WorkflowExecutionPort),
      workflows: [ready],
    });
    const safe = snapshot([configured]);
    const disabled = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({ ...profile, enabled: false })),
    } as ProviderConfigSnapshot;
    const unverified = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({
        ...profile,
        models: profile.models.map((entry) => ({ ...entry, verified: false })),
      })),
    } as ProviderConfigSnapshot;
    const capabilityMismatched = {
      ...safe,
      profiles: safe.profiles.map((profile) => ({
        ...profile,
        models: profile.models.map((entry) => ({ ...entry, capabilities: ["image"] })),
      })),
    } as ProviderConfigSnapshot;
    const deferred = registration(configured, {
      descriptor: descriptor({ capabilities: ["workflow"] }),
    });

    expect(build(disabled, [readyRegistration]).workflow_catalog).toEqual([]);
    expect(() => build(unverified, [readyRegistration])).toThrow();
    expect(() => build(capabilityMismatched, [readyRegistration])).toThrow();
    expect(build(disabled, [deferred]).workflow_catalog).toEqual([]);
    expect(() => build(unverified, [deferred])).toThrow();
  });

  it("rejects active workflow-capable models without a ready workflow", () => {
    const configured = model({ capabilities: ["workflow"], model_id: "workflow-runtime" });
    const ready = workflow(configured);
    const factory = () => ({} as WorkflowExecutionPort);

    expect(() => build(snapshot([configured]), [registration(configured, {
      descriptor: descriptor({ capabilities: ["workflow"] }),
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      createWorkflow: factory,
      workflows: [],
    })])).toThrow();
    expect(() => build(snapshot([configured]), [registration(configured, {
      workflows: [ready],
    })])).toThrow();
  });

  it("indexes the same workflow ID independently for each provider and model", () => {
    const alpha = model({ capabilities: ["workflow"], model_id: "alpha", provider_id: "provider-a" });
    const beta = model({ capabilities: ["workflow"], model_id: "beta", provider_id: "provider-a" });
    const gamma = model({
      adapter: { id: "adapter-b", version: "1.0.0" },
      capabilities: ["workflow"],
      model_id: "alpha",
      provider_id: "provider-b",
    });
    const workflowId = "image-shared";
    const alphaPort = {} as WorkflowExecutionPort;
    const betaPort = {} as WorkflowExecutionPort;
    const gammaPort = {} as WorkflowExecutionPort;
    const registry = build(snapshot([gamma, beta, alpha]), [
      registration(gamma, {
        createWorkflow: () => gammaPort,
        workflows: [workflow(gamma, workflowId)],
      }),
      registration(beta, {
        createWorkflow: () => betaPort,
        workflows: [workflow(beta, workflowId)],
      }),
      registration(alpha, {
        createWorkflow: () => alphaPort,
        workflows: [workflow(alpha, workflowId)],
      }),
    ]);

    expect(registry.workflow_catalog.map(({ workflow: entry }) =>
      `${entry.provider_id}:${entry.model_id}:${entry.workflow_id}`
    ))
      .toEqual(["provider-a:beta:image-shared", "provider-b:alpha:image-shared", "provider-a:alpha:image-shared"]);
    expect(registry.resolveWorkflow(selection(alpha, workflowId), workflowId)).toBe(alphaPort);
    expect(registry.resolveWorkflow(selection(beta, workflowId), workflowId)).toBe(betaPort);
    expect(registry.resolveWorkflow(selection(gamma, workflowId), workflowId)).toBe(gammaPort);
  });

  it("rejects text defaults that registered capabilities or factories cannot resolve", () => {
    const configured = model();
    const withTextDefault = snapshot([configured], {
      text: { model_id: configured.model_id, provider_id: configured.provider_id },
    });
    const registeredWithoutText = model({ capabilities: ["image"] });
    const registered = registration(configured);
    const withoutTextFactory: ProviderAdapterRegistration = {
      connection: registered.connection,
      descriptor: registered.descriptor,
      dispose: registered.dispose,
      models: registered.models,
      profile_id: registered.profile_id,
    };

    expect(() => build(withTextDefault, [registration(registeredWithoutText)])).toThrow();
    expect(() => build(withTextDefault, [withoutTextFactory])).toThrow();
  });

  it("rejects every released lease resolver and retain while keeping release idempotent", () => {
    const configured = model();
    let disposeCalls = 0;
    const original = build(snapshot([configured]), [registration(configured, {
      dispose: () => { disposeCalls += 1; },
    })]);
    const manager = new ProviderRegistryManager(original);
    const lease = manager.retainCurrent();
    manager.activate(build(snapshot([model({ model_id: "next" })], {}, 2)));
    lease.release();
    lease.release();

    const configuredSelection = selection(configured);
    expectUnavailableState(() => lease.resolveText(configuredSelection));
    expectUnavailableState(() => lease.resolveVision(configuredSelection));
    expectUnavailableState(() => lease.resolveImage(configuredSelection));
    expectUnavailableState(() => lease.resolveVideo(configuredSelection));
    expectUnavailableState(() => lease.resolveSpeech(configuredSelection));
    expectUnavailableState(() => lease.resolveWorkflow(configuredSelection, "image-flux"));
    expectUnavailableState(() => lease.retain());
    expect(disposeCalls).toBe(1);
  });

  it("allows old retained leases until disposal and rejects direct resolver use after disposal", () => {
    const configured = model();
    const original = build(snapshot([configured]));
    const manager = new ProviderRegistryManager(original);
    const oldLease = manager.retainCurrent();
    manager.activate(build(snapshot([model({ model_id: "next" })], {}, 2)));

    expect(oldLease.resolveText(selection(configured))).toBeDefined();

    oldLease.release();
    const configuredSelection = selection(configured);
    expectUnavailableState(() => original.resolveText(configuredSelection));
    expectUnavailableState(() => original.resolveVision(configuredSelection));
    expectUnavailableState(() => original.resolveImage(configuredSelection));
    expectUnavailableState(() => original.resolveVideo(configuredSelection));
    expectUnavailableState(() => original.resolveSpeech(configuredSelection));
    expectUnavailableState(() => original.resolveWorkflow(configuredSelection, "image-flux"));
  });

  it("keeps a retired workflow factory usable through its retained lease until release", () => {
    const configured = model({ capabilities: ["workflow"], model_id: "workflow-runtime" });
    const ready = workflow(configured);
    const workflowPort = {} as WorkflowExecutionPort;
    let disposeCalls = 0;
    const original = build(snapshot([configured]), [registration(configured, {
      createWorkflow: () => workflowPort,
      dispose: () => { disposeCalls += 1; },
      workflows: [ready],
    })]);
    const manager = new ProviderRegistryManager(original);
    const oldLease = manager.retainCurrent();

    manager.activate(build(snapshot([model({ model_id: "next" })], {}, 2)));

    expect(oldLease.resolveWorkflow(
      selection(configured, ready.workflow_id),
      ready.workflow_id,
    )).toBe(workflowPort);
    expect(disposeCalls).toBe(0);

    oldLease.release();
    expect(disposeCalls).toBe(1);
    expectUnavailableState(() => oldLease.resolveWorkflow(
      selection(configured, ready.workflow_id),
      ready.workflow_id,
    ));
  });
});

describe("ProviderRegistryManager restore", () => {
  it("keeps activating and restoring the installed snapshot idempotent", () => {
    const installed = build(snapshot([model()], {}, 1));
    const manager = new ProviderRegistryManager(installed);

    expect(() => manager.activate(installed)).not.toThrow();
    const lease = manager.restore(installed, "agent-interactive");
    expect(lease.snapshot_id).toBe(installed.snapshot_id);
    lease.release();
  });

  it("leases a reconstructed old snapshot without replacing the current Registry", () => {
    const first = build(snapshot([model()], {}, 1));
    const secondModel = model({ model_id: "model-b" });
    const second = build(snapshot([secondModel], {}, 2));
    const restored = build(first.snapshot);
    const manager = new ProviderRegistryManager(first);
    manager.activate(second);

    const lease = manager.restore(restored);
    expect(lease.snapshot_id).toBe(first.snapshot_id);
    const current = manager.retainCurrent();
    expect(current.snapshot_id).toBe(second.snapshot_id);
    current.release();
    lease.release();
    expect(() => restored.retain()).toThrow("Provider registry is unavailable");
  });
});

describe("ProviderRegistryManager", () => {
  it("keeps the installed candidate usable when previous cleanup throws", () => {
    const first = model();
    const second = model({ model_id: "model-b" });
    const manager = new ProviderRegistryManager(build(snapshot([first]), [registration(first, {
      dispose: () => { throw new Error("retired provider secret"); },
    })]));
    const candidate = build(snapshot([second], {}, 2));

    expect(() => manager.activate(candidate)).not.toThrow();

    const lease = manager.retainCurrent();
    expect(lease.snapshot_id).toBe(candidate.snapshot_id);
    expect(lease.resolveText(selection(second))).toBeDefined();
    lease.release();
  });

  it("pins old leases while swapping new tasks to the candidate snapshot", () => {
    const first = model();
    const second = model({ model_id: "model-b" });
    let disposeA = 0;
    const manager = new ProviderRegistryManager(build(snapshot([first]), [registration(first, {
      dispose: () => { disposeA += 1; },
    })]));

    const oldLease = manager.retainCurrent();
    manager.activate(build(snapshot([second], {}, 2)));
    const newLease = manager.retainCurrent();

    expect(oldLease.snapshot_id).not.toBe(newLease.snapshot_id);
    oldLease.release();
    expect(disposeA).toBe(1);
    newLease.release();
  });

  it("preserves the active snapshot when candidate construction fails", () => {
    const configured = model();
    const manager = new ProviderRegistryManager(build(snapshot([configured])));

    expect(() => build(snapshot([configured]), [registration(model({ model_id: "other" }))])).toThrow();

    const lease = manager.retainCurrent();
    expect(lease.snapshot_id).toBe(snapshot([configured]).snapshot_id);
    lease.release();
  });

  it("releases once and permits an older retained snapshot to become current again", () => {
    const first = model();
    const second = model({ model_id: "model-b" });
    let disposeA = 0;
    const old = build(snapshot([first]), [registration(first, { dispose: () => { disposeA += 1; } })]);
    const manager = new ProviderRegistryManager(old);
    const heldOldLease = manager.retainCurrent();
    manager.activate(build(snapshot([second], {}, 2)));

    manager.activate(old);
    const restored = manager.retainCurrent();
    expect(restored.snapshot_id).toBe(old.snapshot_id);
    heldOldLease.release();
    heldOldLease.release();
    expect(disposeA).toBe(0);

    manager.activate(build(snapshot([second], {}, 3)));
    restored.release();
    restored.release();
    expect(disposeA).toBe(1);
  });

  it("shares one registration lifetime across overlapping snapshots and disposes it once", () => {
    const configured = model();
    let disposeCalls = 0;
    const shared = registration(configured, { dispose: () => { disposeCalls += 1; } });
    const original = build(snapshot([configured]), [shared]);
    const manager = new ProviderRegistryManager(original);
    const oldLease = manager.retainCurrent();
    const candidate = build(snapshot([configured], {}, 2), [shared]);

    manager.activate(candidate);
    oldLease.release();
    expect(disposeCalls).toBe(0);

    const candidateLease = manager.retainCurrent();
    manager.activate(build(snapshot([model({ model_id: "next" })], {}, 3)));
    candidateLease.release();
    candidateLease.release();
    expect(disposeCalls).toBe(1);
    expect(() => build(snapshot([configured], {}, 4), [shared])).toThrow();
  });

  it("releases partial candidate ownership when a later registration was disposed", () => {
    const first = model();
    const second = model({
      adapter: { id: "adapter-b", version: "1.0.0" },
      model_id: "second",
      provider_id: "provider-b",
    });
    const shared = registration(first);
    const disposed = registration(second);
    const disposedSnapshot = build(snapshot([second]), [disposed]);
    const manager = new ProviderRegistryManager(disposedSnapshot);
    manager.activate(build(snapshot([model({
      adapter: { id: "adapter-c", version: "1.0.0" },
      model_id: "third",
      provider_id: "provider-c",
    })], {}, 2)));

    expect(() => build(snapshot([first, second], {}, 3), [shared, disposed])).toThrow();
    expect(() => build(snapshot([first], {}, 4), [shared])).not.toThrow();
  });
});

it("reads image reference roles from the exact retained protocol binding, with no model-name inference",()=>{
 const parameters=createDirectMediaParameterValidator({}),configured=model({adapter:{id:"dashscope",version:"1.0.0"},capabilities:["image"],model_id:"image-arbitrary-name",provider_id:"dashscope",version:"2026-01-01",parameter_schema:parameters.parameter_schema});
 const binding=createDirectMediaModelBinding({model:configured,parameters,profile_id:profileId(configured),protocol:createDirectMediaProtocolBinding({adapter:configured.adapter,capability:"image",input_roles:["reference_image"],model_id:configured.model_id,model_version:configured.version,operation:"dashscope-image",output_policy:"dashscope-managed",protocol:"dashscope-image-2.7-sync",provider_id:configured.provider_id,submission:"synchronous",supports_cancel:false,version:"1.0.0"})});
 const registry=build(snapshot([configured]),[registration(configured,{createImage:()=>({} as ImageGenerationPort),directMediaBindings:[binding]})]),lease=registry.retain();
 expect(lease.imageInputRoles!(selection(configured))).toEqual(["reference_image"]);expect(Object.isFrozen(lease.imageInputRoles!(selection(configured)))).toBe(true);
 expectCapabilityUnavailable(()=>lease.imageInputRoles!({...selection(configured),model_id:"foreign"}));lease.release();expect(()=>lease.imageInputRoles!(selection(configured))).toThrow();
});

it("retains exact workflow resource/artifact slot order under its original workflow digest",()=>{
 const configured=model({capabilities:["workflow"],model_id:"workflow-runtime"}),ready=workflow(configured),source={workflow_digest:ready.digest,inputs:[{parameter:"first_frame",source:"resource" as const,required:true},{parameter:"reference_image",source:"artifact" as const,required:false}]};
 const create=(proof=source)=>build(snapshot([configured]),[{...registration(configured,{createWorkflow:()=>({} as WorkflowExecutionPort),workflows:[ready]}),workflow_reference_inputs:{[ready.workflow_id]:proof}}]);
 const registry=create(),lease=registry.retain(),chosen=selection(configured,ready.workflow_id);
 expect(lease.workflowReferenceInputs!(chosen)).toEqual(source);source.inputs.reverse();expect(lease.workflowReferenceInputs!(chosen)?.inputs[0]!.parameter).toBe("first_frame");
 expect(()=>create({...source,workflow_digest:"b".repeat(64)})).toThrow();expectCapabilityUnavailable(()=>lease.workflowReferenceInputs!({...chosen,workflow_id:"foreign"}));lease.release();expect(()=>lease.workflowReferenceInputs!(chosen)).toThrow();
});

it("reads image dimensions only through the exact original guarded lease",()=>{
 const parameters=createDirectMediaParameterValidator({}),configured=model({adapter:{id:"dashscope",version:"1.0.0"},capabilities:["image"],model_id:"image-arbitrary-name",provider_id:"dashscope",version:"2026-01-01",parameter_schema:parameters.parameter_schema}),configuration={schema_version:1 as const,id:"fixture.dimensions",version:"1",dimensions:{kind:"sizes" as const,sizes:[{width:1024,height:1024}]}};
 const binding=createDirectMediaModelBinding({model:configured,parameters,profile_id:profileId(configured),protocol:createDirectMediaProtocolBinding({adapter:configured.adapter,capability:"image",input_roles:["reference_image"],model_id:configured.model_id,model_version:configured.version,operation:"dashscope-image",output_policy:"dashscope-managed",protocol:"dashscope-image-2.7-sync",provider_id:configured.provider_id,submission:"synchronous",supports_cancel:false,version:"1.0.0"})});
 const registry=build(snapshot([configured]),[{...registration(configured,{directMediaBindings:[binding],createImage:()=>({generate:async()=>{throw Error("not dispatched");}})}),image_configurations:{[configured.model_id]:configuration}}]),lease=registry.retain();
 expect(lease.imageConfiguration!(selection(configured))).toEqual(configuration);expect(Object.isFrozen(lease.imageConfiguration!(selection(configured)))).toBe(true);
 expectCapabilityUnavailable(()=>lease.imageConfiguration!({...selection(configured),model_id:"foreign"}));
 lease.release();expect(()=>lease.imageConfiguration!(selection(configured))).toThrow();
});
it("characterizes lip-sync workflow production only under its exact compiled media slots and workflow digest",async()=>{
 const {productionCapabilitySchema}=await import("@onepix/domain"),configured=model({capabilities:["workflow"],model_id:"lip-runtime"}),ready={...workflow(configured,"characterized-lip"),capabilities:["video" as const]},references={workflow_digest:ready.digest,inputs:[{parameter:"video",source:"resource" as const,required:true,media_kind:"video" as const},{parameter:"audio",source:"resource" as const,required:true,media_kind:"audio" as const}]},characterized=productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:configured.adapter,model_id:configured.model_id,model_version:configured.version,capability:"video",workflow_binding:{workflow_id:ready.workflow_id,workflow_digest:ready.digest,inputs:[{role:"source_video",parameter:"video",source:"resource"},{role:"driving_audio",parameter:"audio",source:"resource"}]},routes:[{id:"postprocess-lip-sync",subjects:["human"],inputs:[{role:"source_video",min:1,max:1,media_types:["video/mp4"],max_bytes:512*1024*1024,streaming:false},{role:"driving_audio",min:1,max:1,media_types:["audio/wav"],max_bytes:16*1024*1024,streaming:false}],max_total_bytes:528*1024*1024,reference_derivation:false,lip_sync:"video-driving-audio",duration_seconds:[]}]});
 const create=(descriptor=characterized)=>build(snapshot([configured]),[{...registration(configured,{createWorkflow:()=>({} as WorkflowExecutionPort),workflows:[ready]}),workflow_reference_inputs:{[ready.workflow_id]:references},production_workflow_capabilities:{[ready.workflow_id]:descriptor}}]);
 const registry=create(),lease=registry.retain(),chosen=selection(configured,ready.workflow_id);expect(lease.productionCapabilities!(chosen,"video")).toEqual(characterized);expect(()=>create({...characterized,workflow_binding:{...characterized.workflow_binding!,workflow_digest:"b".repeat(64)}})).toThrow();
 const reversed=structuredClone(characterized);reversed.workflow_binding!.inputs.reverse();expect(()=>create(reversed)).toThrow();expectCapabilityUnavailable(()=>lease.productionCapabilities!({...chosen,workflow_id:"foreign"},"video"));lease.release();expect(()=>lease.productionCapabilities!(chosen,"video")).toThrow();
});

describe("embedding registry capability", () => {
  const embedded: import("@onepix/model-ports").TextEmbeddingPort = { embed: async texts => texts.map(() => [1, 0]) };
  function readyEmbedding(entry = model({ capabilities: ["embedding"], model_id: "embedding-model" })) {
    return { entry, registered: { ...registration(entry), createEmbedding: () => embedded } };
  }
  it("resolves explicit embedding defaults through direct and agent leases", async () => {
    const { entry, registered } = readyEmbedding();
    const registry = build(snapshot([entry], { embedding: { model_id: entry.model_id, provider_id: entry.provider_id } }), [registered]);
    expect(registry.defaults.embedding).toEqual(selection(entry));
    expect(await registry.resolveEmbedding!(selection(entry)).embed(["test"])).toEqual([[1, 0]]);
    const lease = registry.retainForScope("agent-interactive");
    expect(lease.defaults.embedding).toEqual(selection(entry));
    expect(lease.resolveEmbedding!(selection(entry))).toBe(embedded);
    lease.release();
    expectUnavailableState(() => lease.resolveEmbedding!(selection(entry)));
  });
  it("requires embedding factory readiness and never resolves unverified or disabled models", () => {
    const { entry, registered } = readyEmbedding();
    expect(() => build(snapshot([entry]), [registration(entry)])).toThrow();
    expect(() => build(snapshot([entry]), [{ ...registered, createEmbedding: 1 as never }])).toThrow();
    const configured = snapshot([entry]);
    const disabled = { ...configured, profiles: configured.profiles.map(profile => ({ ...profile, enabled: false })) };
    expectCapabilityUnavailable(() => build(disabled, [registered]).resolveEmbedding!(selection(entry)));
    const unverified = { ...entry, verified: false };
    expectCapabilityUnavailable(() => build(snapshot([unverified]), [readyEmbedding(unverified).registered]).resolveEmbedding!(selection(unverified)));
  });
  it("preserves embedding lease ownership across reloads and denies excluded scope", () => {
    const { entry, registered } = readyEmbedding();
    let disposed = 0;
    const registry = build(snapshot([entry]), [{ ...registered, dispose: () => { disposed++; } }]);
    const lease = registry.retainForScope("agent-interactive");
    const manager = new ProviderRegistryManager(registry);
    manager.activate(build(snapshot([model({ model_id: "next" })], {}, 2)));
    expect(lease.resolveEmbedding!(selection(entry))).toBe(embedded);
    expect(disposed).toBe(0);
    lease.release();
    expect(disposed).toBe(1);
    expectUnavailableState(() => registry.resolveEmbedding!(selection(entry)));
    const directOnly = build(snapshot([entry]), [registered], { [profileId(entry)]: ["direct"] });
    const agent = directOnly.retainForScope("agent-interactive");
    expectCapabilityUnavailable(() => agent.resolveEmbedding!(selection(entry)));
    agent.release();
  });
});
