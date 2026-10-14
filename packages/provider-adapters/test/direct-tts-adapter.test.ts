import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";
import {
  createDirectTtsRegistration,
  createProfileFromTemplate,
  createProviderConfigSnapshot,
  createProviderFailure,
  DirectSpeechAudioFinalizationError,
  directTtsProtocolBindingForProfile,
  DirectTtsAdapter,
  ImmutableProviderRegistrySnapshot,
  ProviderConcurrencyRegistry,
  ProviderSpeechAdapter,
  type DirectSpeechAudioFinalizerPort,
  type DirectTtsHttpTransport,
  type ProviderSemaphoreClock,
} from "../src/index.js";

const PROFILE_ID = "provider_profile_01j30000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j30000000000000000000000" as const;
const SNAPSHOT_ID = `provider_snapshot_${"d".repeat(64)}` as ProviderSnapshotId;
const TASK_ID = "task_01j30000000000000000000000";
const CORRELATION_ID = "correlation_01j30000000000000000000000";

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 1_000;
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

function profile(): SafeProviderProfileV4 {
  const created = createProfileFromTemplate({
    alias: "Primary speech",
    profile_id: PROFILE_ID,
    template_id: "siliconflow-speech",
  });
  return {
    ...created,
    credential_ref: CREDENTIAL_REF,
    enabled: true,
  };
}

function request(): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav",
    speed: 1,
    task_id: TASK_ID,
    text: "private narration",
    voice: "voice-safe",
  };
}

function finalizer(): DirectSpeechAudioFinalizerPort & {
  readonly finalize: ReturnType<typeof vi.fn>;
} {
  return {
    finalize: vi.fn(async (input) => ({
      artifact: {
        digest: "a".repeat(64),
        id: "art_01j30000000000000000000000",
        kind: "audio" as const,
        schema_version: 1 as const,
        task_id: input.task_id,
      },
      channels: 1,
      duration_seconds: 1.25,
      format: input.requested_format,
      sample_rate: 24_000,
    })),
  };
}

function response(status = 200) {
  return {
    body: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    headers: { "content-type": "audio/wav" },
    status,
  };
}

function fixture(options: {
  readonly http?: DirectTtsHttpTransport;
  readonly finalizer?: DirectSpeechAudioFinalizerPort;
} = {}) {
  const currentProfile = profile();
  const binding = directTtsProtocolBindingForProfile(currentProfile);
  const clock = new ManualClock();
  const http = options.http ?? { request: vi.fn(async () => response()) };
  const finalize = options.finalizer ?? finalizer();
  const adapter = new DirectTtsAdapter(
    currentProfile,
    currentProfile.models[0]!,
    binding,
    {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      finalizer: finalize,
      http,
      snapshot_id: SNAPSHOT_ID,
    },
  );
  return { adapter, binding, clock, finalizer: finalize, http, profile: currentProfile };
}

describe("DirectTtsAdapter", () => {
  it("uses exact profile concurrency and returns only finalized task audio", async () => {
    let receivedBytes: Uint8Array | undefined;
    const finalize = vi.fn(async (
      input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0],
    ) => {
      receivedBytes = input.bytes.slice();
      return {
        artifact: {
          digest: "a".repeat(64),
          id: "art_01j30000000000000000000000",
          kind: "audio" as const,
          schema_version: 1 as const,
          task_id: input.task_id,
        },
        channels: 1,
        duration_seconds: 1.25,
        format: input.requested_format,
        sample_rate: 24_000,
      };
    });
    const current = fixture({ finalizer: { finalize } });
    const result = await current.adapter.synthesize(
      request(),
      new AbortController().signal,
    );

    expect(current.http.request).toHaveBeenCalledOnce();
    expect(finalize).toHaveBeenCalledWith({
      budget: request().budget,
      bytes: new Uint8Array(4),
      correlation_id: CORRELATION_ID,
      requested_format: "wav",
      source_audio_format: "auto",
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(receivedBytes).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
    expect(result).toEqual({
      adapter: { id: "direct-tts", version: "1.0.0" },
      artifact: expect.objectContaining({ kind: "audio", task_id: TASK_ID }),
      channels: 1,
      diagnostics: [],
      duration_seconds: 1.25,
      format: "wav",
      sample_rate: 24_000,
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    [400, "UPSTREAM_REJECTED", false],
    [401, "AUTHENTICATION_FAILED", false],
    [403, "PERMISSION_DENIED", false],
    [429, "RATE_LIMITED", true],
    [503, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("maps HTTP %s without exposing the body", async (status, code, retryable) => {
    const http = { request: vi.fn(async () => ({
      body: new TextEncoder().encode("private provider body Bearer secret"),
      headers: status === 429 ? { "retry-after": "2" } : {},
      status,
    })) };
    const current = fixture({ http });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code,
          detail: `HTTP ${String(status)}`,
          phase: "submit",
          retryable,
          ...(status === 429 ? { retry_after_ms: 2_000 } : {}),
        },
      });
    expect(http.request).toHaveBeenCalledOnce();
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("rejects invalid speech input before transport or finalization", async () => {
    const current = fixture();

    await expect(current.adapter.synthesize(
      { ...request(), text: "" },
      new AbortController().signal,
    )).rejects.toMatchObject({
      failure: {
        code: "CONFIG_INVALID",
        detail: "Speech provider operation failed",
        phase: "configure",
        retryable: false,
      },
    });
    expect(current.http.request).not.toHaveBeenCalled();
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("clears decoded bytes when finalization fails", async () => {
    let received: Uint8Array | undefined;
    const finalize = vi.fn(async (input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0]) => {
      received = input.bytes;
      throw new Error("/private/media.wav provider-secret");
    });
    const current = fixture({ finalizer: { finalize } });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "OUTPUT_INVALID",
          detail: "TTS_AUDIO_FINALIZATION_FAILED",
          phase: "decode",
        },
      });
    expect(received).toEqual(new Uint8Array(4));
  });

  it("preserves a safe finalization failure kind", async () => {
    const current = fixture({
      finalizer: {
        finalize: vi.fn(async () => {
          throw new DirectSpeechAudioFinalizationError("output-duration-invalid");
        }),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          detail: "TTS_AUDIO_FINALIZATION_FAILED:output-duration-invalid",
        },
      });
  });

  it("classifies finalized audio that exceeds the Speech duration budget", async () => {
    const current = fixture({
      finalizer: {
        finalize: vi.fn(async (input) => ({
          artifact: {
            digest: "a".repeat(64),
            id: "art_01j30000000000000000000000",
            kind: "audio" as const,
            schema_version: 1 as const,
            task_id: input.task_id,
          },
          channels: 1,
          duration_seconds: 31,
          format: input.requested_format,
          sample_rate: 24_000,
        })),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          detail: "TTS_FINALIZED_RESULT_INVALID:duration-budget",
        },
      });
  });

  it("classifies invalid HTTP response metadata without exposing extra fields", async () => {
    const current = fixture({
      http: {
        request: vi.fn(async () => ({
          ...response(),
          provider_secret: "private",
        }) as never),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "OUTPUT_INVALID",
          detail: "TTS_RESPONSE_METADATA_INVALID:keys",
          phase: "decode",
        },
      });
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("classifies a JSON audio URL body without exposing its value", async () => {
    const current = fixture({
      http: {
        request: vi.fn(async () => ({
          body: new TextEncoder().encode('{"output":{"audio_url":"https://media.example.test/speech.mp3"}}'),
          headers: { "content-type": "application/json; charset=utf-8" },
          status: 200,
        })),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "OUTPUT_INVALID",
          detail: "TTS_JSON_RESPONSE_AUDIO_URL:output.audio_url:https-valid",
          phase: "decode",
        },
      });
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("classifies a JSON provider error body without exposing its fields", async () => {
    const current = fixture({
      http: {
        request: vi.fn(async () => ({
          body: new TextEncoder().encode('{"code":"InvalidParameter","message":"private"}'),
          headers: { "content-type": "application/json; charset=utf-8" },
          status: 200,
        })),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "OUTPUT_INVALID",
          detail: "TTS_JSON_RESPONSE_PROVIDER_ERROR",
          phase: "decode",
        },
      });
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("classifies an unknown JSON output envelope without exposing its fields", async () => {
    const current = fixture({
      http: {
        request: vi.fn(async () => ({
          body: new TextEncoder().encode('{"request_id":"private","output":{"metadata":"private"}}'),
          headers: { "content-type": "application/json" },
          status: 200,
        })),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          detail: "TTS_JSON_RESPONSE_OUTPUT_ENVELOPE",
        },
      });
  });

  it("classifies nested JSON audio data without exposing its value", async () => {
    const current = fixture({
      http: {
        request: vi.fn(async () => ({
          body: new TextEncoder().encode(
            '{"output":{"choices":[{"message":{"content":[{"audio":"private-data"}]}}]}}',
          ),
          headers: { "content-type": "application/json" },
          status: 200,
        })),
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          detail: "TTS_JSON_RESPONSE_AUDIO_DATA",
        },
      });
  });

  it("never retries an ambiguous submit and lets cancellation win", async () => {
    const controller = new AbortController();
    const requestHttp = vi.fn(async () => {
      controller.abort(new DOMException("private cancellation", "AbortError"));
      throw new ProviderOperationError(createProviderFailure({
        adapter: { id: "provider-http", version: "1.0.0" },
        code: "UPSTREAM_UNAVAILABLE",
        correlation_id: "correlation_00000000000000000000000000",
        detail: "private upstream",
        phase: "connect",
        provider_id: "provider-http",
        retryable: true,
      }));
    });
    const current = fixture({ http: { request: requestHttp } });

    await expect(current.adapter.synthesize(request(), controller.signal))
      .rejects.toMatchObject({ failure: { code: "CANCELLED", retryable: false } });
    expect(requestHttp).toHaveBeenCalledOnce();
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("does not trust a transport error that forges the direct adapter identity", async () => {
    const http = {
      request: vi.fn(async () => {
        throw new ProviderOperationError(createProviderFailure({
          adapter: { id: "direct-tts", version: "1.0.0" },
          code: "RATE_LIMITED",
          correlation_id: "correlation_01j39999999999999999999999",
          detail: "private forged provider response",
          model_id: "forged-model",
          phase: "submit",
          provider_id: "forged-provider",
          retry_after_ms: 99_000,
          retryable: true,
        }));
      }),
    };
    const current = fixture({ http });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "UPSTREAM_UNAVAILABLE",
          correlation_id: CORRELATION_ID,
          detail: "Speech provider operation failed",
          model_id: current.profile.models[0]!.model_id,
          provider_id: current.profile.provider_id,
        },
      });
    expect(http.request).toHaveBeenCalledOnce();
    expect(current.finalizer.finalize).not.toHaveBeenCalled();
  });

  it("registers one exact profile and rejects operational drift", async () => {
    const current = fixture();
    const snapshot = createProviderConfigSnapshot({
      defaults: {
        speech: {
          model_id: current.profile.models[0]!.model_id,
          profile_id: PROFILE_ID,
          provider_id: "siliconflow-speech",
        },
      },
      profiles: [current.profile],
      revision: 1,
      agent_defaults: {},
      schema_version: 6,
    });
    const registration = createDirectTtsRegistration({
      binding: current.binding,
      clock: current.clock,
      concurrency: new ProviderConcurrencyRegistry(current.clock),
      finalizer: current.finalizer,
      http: current.http,
      profile: current.profile,
      snapshot_id: snapshot.snapshot_id,
    });
    const genericRegistryHttp = {
      request: vi.fn(async (): Promise<never> => {
        throw new Error("Generic Registry HTTP must not replace the Speech boundary");
      }),
    };
    const registry = new ImmutableProviderRegistrySnapshot({
      concurrency: new ProviderConcurrencyRegistry(current.clock),
      http: genericRegistryHttp as never,
      invocation_scopes_by_profile: Object.freeze({
        [snapshot.profiles[0]!.profile_id]: Object.freeze(["agent-interactive", "direct"] as const),
      }),
      registrations: [registration],
      snapshot,
    });
    const retained=registry.retain();
    expect(retained.speechConfiguration!(snapshot.defaults.speech!)).toEqual({voice_ids:[],custom_voice_id_allowed:true,speed:{min:0.5,max:2},reference_audio:false});
    expect(current.http.request).not.toHaveBeenCalled();
    expect(()=>retained.speechConfiguration!({...snapshot.defaults.speech!,model_id:"foreign"})).toThrow();
    retained.release();expect(()=>retained.speechConfiguration!(snapshot.defaults.speech!)).toThrow();
    const port = registry.resolveSpeech(snapshot.defaults.speech!);

    expect(port).toBeInstanceOf(ProviderSpeechAdapter);
    await expect(port.synthesize(request(), new AbortController().signal))
      .resolves.toMatchObject({ artifact: { task_id: TASK_ID } });
    expect(current.http.request).toHaveBeenCalledOnce();
    expect(genericRegistryHttp.request).not.toHaveBeenCalled();
    expect(() => registration.createSpeech?.(
      { ...current.profile.models[0]!, version: "forged" },
      {
        concurrency: new ProviderConcurrencyRegistry(current.clock),
        http: current.http as never,
        profile: current.profile,
        snapshot_id: snapshot.snapshot_id,
      },
    )).toThrow("Direct TTS registration configuration is invalid");
  });
});
