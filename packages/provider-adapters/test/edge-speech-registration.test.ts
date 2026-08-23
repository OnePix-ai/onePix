import { describe, expect, it, vi } from "vitest";

import {
  type SafeProviderProfileV4,
  type SpeechArtifactWriterPort,
  type SpeechSynthesisRequest,
  type SpeechTransportPort,
} from "@onepix/model-ports";
import {
  createEdgeSpeechRegistration,
  createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderSpeechAdapter,
  type EdgeSpeechRegistrationDependencies,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";

const ADAPTER = { id: "edge-speech", version: "1.0.0" } as const;
const MODEL_ID = "edge-read-aloud";
const TASK_ID = "task_01j00000000000000000000000";
const CORRELATION_ID = "correlation_01j00000000000000000000000";

const CLOCK: ProviderSemaphoreClock = {
  clearTimeout(handle: unknown) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
};

const PROFILE = {
  adapter: ADAPTER,
  alias: "edge-speech",
  config: {},
  credential_kind: "none",
  display_name: "Edge Speech",
  enabled: true,
  endpoint: {
    kind: "edge-speech",
    origin: "https://speech.platform.bing.com",
    proxy: null,
  },
  limits: {
    concurrency: 1,
    connect_timeout_ms: 5_000,
    first_byte_timeout_ms: 30_000,
    idle_timeout_ms: 30_000,
    max_attempts: 5,
    retry_base_delay_ms: 1,
    retry_max_delay_ms: 5_000,
    total_timeout_ms: 10_000,
  },
  models: [{
    adapter: ADAPTER,
    capabilities: ["speech"],
    input_modalities: ["text"],
    model_id: MODEL_ID,
    output_modalities: ["audio"],
    parameter_schema: {},
    provider_id: "edge-speech",
    verified: true,
    version: "1.0.0",
  }],
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "edge-speech",
  result_origins: [],
  template_id: "edge-speech",
  template_version: 1,
} satisfies SafeProviderProfileV4;

function request(): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav",
    speed: 1.25,
    task_id: TASK_ID,
    text: "Exact Edge narration",
    voice: "en-US-AriaNeural",
  };
}

function dependencies(
  transport: SpeechTransportPort = {
    async synthesize(input) {
      return { bytes: new Uint8Array([1, 2, 3]), format: input.format };
    },
  },
): EdgeSpeechRegistrationDependencies & {
  readonly artifactWriter: SpeechArtifactWriterPort;
} {
  return {
    artifactWriter: {
      async write(input) {
        return {
          digest: "a".repeat(64),
          id: "art_01j00000000000000000000000",
          kind: "audio",
          schema_version: 1,
          task_id: input.task_id,
        };
      },
    },
    connectionProbe: vi.fn(async () => undefined),
    network: { probe: vi.fn(async () => true) },
    probe: vi.fn(async () => ({
      channels: 1,
      duration_seconds: 1.5,
      sample_rate: 24_000,
    })),
    transport,
  };
}

function registryFor(
  registration: ReturnType<typeof createEdgeSpeechRegistration>,
): ImmutableProviderRegistrySnapshot {
  return new ImmutableProviderRegistrySnapshot({
    concurrency: new ProviderConcurrencyRegistry(CLOCK),
    http: {} as never,
    invocation_scopes_by_profile: Object.freeze({
      [PROFILE.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
    }),
    registrations: [registration],
    snapshot: createProviderConfigSnapshot({
      defaults: {
        speech: {
          model_id: MODEL_ID,
          profile_id: PROFILE.profile_id,
          provider_id: "edge-speech",
        },
      },
      profiles: [PROFILE],
      revision: 1,
      agent_defaults: {},
      schema_version: 5,
    }),
  });
}

describe("Edge Speech registration", () => {
  it("pins the exact profile, probes only on request, and resolves a canonical Speech port", async () => {
    const runtime = dependencies();
    const registration = createEdgeSpeechRegistration(PROFILE, runtime);

    expect(runtime.connectionProbe).not.toHaveBeenCalled();
    expect(registration.descriptor).toEqual({
      adapter: ADAPTER,
      capabilities: ["speech"],
      config_schema_version: 1,
      display_name: "Edge Speech",
      provider_id: "edge-speech",
      transport_kinds: ["websocket"],
    });
    expect(registration.models).toEqual(PROFILE.models);
    expect(Object.isFrozen(registration.models)).toBe(true);
    expect(registration.connection.mode).toBe("remote-safe");
    if (registration.connection.mode !== "remote-safe") throw new Error("Expected remote-safe probe");
    await expect(registration.connection.probe(new AbortController().signal))
      .resolves.toBeUndefined();
    expect(runtime.connectionProbe).toHaveBeenCalledOnce();

    const port = registryFor(registration).resolveSpeech({
      model_id: MODEL_ID,
      profile_id: PROFILE.profile_id,
      provider_id: "edge-speech",
    });
    expect(port).toBeInstanceOf(ProviderSpeechAdapter);
    await expect(port.synthesize(request(), new AbortController().signal))
      .resolves.toMatchObject({
        adapter: ADAPTER,
        artifact: { kind: "audio", task_id: TASK_ID },
        format: "wav",
      });
    expect(runtime.network.probe).toHaveBeenCalledOnce();
    expect(runtime.probe).toHaveBeenCalledOnce();
    expect(registration.dispose()).toBeUndefined();
    expect(registration.dispose()).toBeUndefined();
  });

  it("uses the exact profile retry budget and caps attempts at three", async () => {
    let attempts = 0;
    const transport: SpeechTransportPort = {
      async synthesize(input) {
        attempts += 1;
        if (attempts < 3) throw { retryable: true };
        return { bytes: new Uint8Array([1, 2, 3]), format: input.format };
      },
    };
    const port = registryFor(
      createEdgeSpeechRegistration(PROFILE, dependencies(transport)),
    ).resolveSpeech({
      model_id: MODEL_ID,
      profile_id: PROFILE.profile_id,
      provider_id: "edge-speech",
    });

    await expect(port.synthesize(request(), new AbortController().signal))
      .resolves.toMatchObject({ diagnostics: [
        expect.objectContaining({ retryable: true }),
        expect.objectContaining({ retryable: true }),
      ] });
    expect(attempts).toBe(3);
  });

  it("captures runtime dependency methods before caller mutation", async () => {
    const original = vi.fn(async (input: Parameters<SpeechTransportPort["synthesize"]>[0]) => ({
      bytes: new Uint8Array([1, 2, 3]),
      format: input.format,
    }));
    const transport: SpeechTransportPort = { synthesize: original };
    const runtime = dependencies(transport);
    const registration = createEdgeSpeechRegistration(PROFILE, runtime);
    (transport as { synthesize: SpeechTransportPort["synthesize"] }).synthesize = vi.fn(
      async () => { throw new Error("mutated runtime"); },
    );
    const port = registryFor(registration).resolveSpeech({
      model_id: MODEL_ID,
      profile_id: PROFILE.profile_id,
      provider_id: "edge-speech",
    });

    await expect(port.synthesize(request(), new AbortController().signal))
      .resolves.toMatchObject({ adapter: ADAPTER });
    expect(original).toHaveBeenCalledOnce();
  });

  it("rejects profile, endpoint, credential, and model drift", () => {
    const model = PROFILE.models[0]!;
    const cases: unknown[] = [
      { ...PROFILE, provider_id: "edge-other" },
      { ...PROFILE, adapter: { ...ADAPTER, version: "2.0.0" } },
      { ...PROFILE, endpoint: { kind: "https", origin: "https://speech.platform.bing.com", proxy: null } },
      { ...PROFILE, endpoint: { ...PROFILE.endpoint, origin: "https://example.com" } },
      { ...PROFILE, credential_kind: "bearer", credential_ref: "credential_01j00000000000000000000000" },
      { ...PROFILE, result_origins: ["https://speech.platform.bing.com"] },
      { ...PROFILE, models: [{ ...model, verified: false }] },
      { ...PROFILE, models: [{ ...model, capabilities: ["text"] }] },
      { ...PROFILE, models: [model, model] },
      { ...PROFILE, models: [{ ...model, output_modalities: ["text"] }] },
      { ...PROFILE, models: [{ ...model, input_modalities: ["audio"] }] },
      { ...PROFILE, models: [{ ...model, model_id: "other-model" }] },
      { ...PROFILE, models: [{ ...model, parameter_schema: { type: "object" } }] },
    ];

    for (const profile of cases) {
      expect(() => createEdgeSpeechRegistration(
        profile as SafeProviderProfileV4,
        dependencies(),
      )).toThrow("Edge Speech registration configuration is invalid");
    }
  });

  it("rejects forged operational profile and model identity", () => {
    const registration = createEdgeSpeechRegistration(PROFILE, dependencies());
    const concurrency = new ProviderConcurrencyRegistry(CLOCK);
    const context = {
      concurrency,
      http: {} as never,
      profile: PROFILE,
      snapshot_id: createProviderConfigSnapshot({
        defaults: {},
        profiles: [PROFILE],
        revision: 1,
        agent_defaults: {},
        schema_version: 5,
      }).snapshot_id,
    };

    expect(() => registration.createSpeech?.(
      { ...PROFILE.models[0]!, version: "forged" },
      context,
    )).toThrow("Edge Speech registration configuration is invalid");
    expect(() => registration.createSpeech?.(
      PROFILE.models[0]!,
      { ...context, profile: { ...PROFILE, display_name: "Forged" } },
    )).toThrow("Edge Speech registration configuration is invalid");
  });
});
