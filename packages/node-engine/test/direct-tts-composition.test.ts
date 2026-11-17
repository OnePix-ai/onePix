import { describe, expect, it, vi } from "vitest";
import { ProviderOperationError, type SafeProviderProfileV4 } from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  type DirectSpeechAudioFinalizerPort,
  type DirectTtsHttpTransport,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import { createUtilityTtsRegistration } from "../src/internal/utility/provider/tts-composition.js";

const profileId = "provider_profile_01j30000000000000000000000";
const configured = createProfileFromTemplate({
  alias: "Speech",
  profile_id: profileId,
  template_id: "siliconflow-speech",
});
const clock: ProviderSemaphoreClock = {
  now: () => 1_000,
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function snapshotFor(profile: SafeProviderProfileV4) {
  return createProviderConfigSnapshot({
    schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile],
  });
}

describe("utility direct TTS registration", () => {
  it("accepts a provider before any speech model is configured", () => {
    const profile = { ...configured, models: [] };
    const snapshot = snapshotFor(profile);
    const registration = createUtilityTtsRegistration({ profile, snapshot });

    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency: new ProviderConcurrencyRegistry(clock),
      http: { request: vi.fn() } as never,
      invocation_scopes_by_profile: { [profileId]: ["agent-interactive", "direct"] },
      registrations: [registration],
      snapshot,
    });
    expect(registry.catalog).toEqual([]);
    expect(() => registry.resolveSpeech({
      provider_id: "siliconflow-speech", profile_id: profileId, model_id: "manual-model",
    })).toThrow(ProviderOperationError);
  });

  it("binds each speech selection and request to its configured model ID", async () => {
    const modelIds = ["first-speech", "second-speech"];
    const profile = {
      ...configured,
      enabled: true,
      credential_ref: "credential_01j30000000000000000000000" as const,
      models: modelIds.map(model_id => ({ ...configured.models[0]!, model_id })),
    };
    const snapshot = snapshotFor(profile);
    const receivedModels: string[] = [];
    const http: DirectTtsHttpTransport = {
      async request(input) {
        const body = JSON.parse(new TextDecoder().decode(input.body)) as { model: string };
        receivedModels.push(body.model);
        return { status: 200, headers: { "content-type": "audio/wav" }, body: new Uint8Array([0x52, 0x49, 0x46, 0x46]) };
      },
    };
    const finalizer: DirectSpeechAudioFinalizerPort = {
      async finalize(input) {
        return {
          artifact: { schema_version: 1, id: "art_01j30000000000000000000000", digest: "a".repeat(64), kind: "audio", task_id: input.task_id },
          channels: 1,
          duration_seconds: 1,
          format: input.requested_format,
          sample_rate: 24_000,
        };
      },
    };
    const concurrency = new ProviderConcurrencyRegistry(clock);
    const registration = createUtilityTtsRegistration({ clock, concurrency, finalizer, http, profile, snapshot });
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency,
      http: { request: vi.fn() } as never,
      invocation_scopes_by_profile: { [profileId]: ["agent-interactive", "direct"] },
      registrations: [registration],
      snapshot,
    });
    const lease = registry.retain();
    try {
      for (const model_id of modelIds) {
        const selection = { provider_id: "siliconflow-speech", profile_id: profileId, model_id };
        expect(lease.speechConfiguration!(selection)).toMatchObject({ custom_voice_id_allowed: true });
        await expect(lease.resolveSpeech(selection).synthesize({
          budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
          correlation_id: "correlation_01j30000000000000000000000",
          format: "wav", speed: 1, task_id: "task_01j30000000000000000000000", text: "Narration", voice: "voice-safe",
        }, new AbortController().signal)).resolves.toMatchObject({ format: "wav" });
      }
      expect(receivedModels).toEqual(modelIds);
    } finally {
      lease.release();
    }
  });
});
