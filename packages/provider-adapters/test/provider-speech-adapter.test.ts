import { describe, expect, it, vi } from "vitest";

import {
  ProviderOperationError,
  SpeechSynthesisError,
  type SpeechDiagnostic,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "@onepix/model-ports";
import { createProviderFailure, ProviderSpeechAdapter } from "@onepix/provider-adapters";

const ADAPTER = { id: "edge-speech", version: "1.0.0" } as const;
const TASK_ID = "task_01j00000000000000000000000";
const CORRELATION_ID = "correlation_01j00000000000000000000000";

function request(): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav",
    speed: 1,
    task_id: TASK_ID,
    text: "private speech source",
    voice: "en-US-AriaNeural",
  };
}

function result(): SpeechSynthesisResult {
  return {
    adapter: ADAPTER,
    artifact: {
      digest: "a".repeat(64),
      id: "art_01j00000000000000000000000",
      kind: "audio",
      schema_version: 1,
      task_id: TASK_ID,
    },
    channels: 1,
    diagnostics: [],
    duration_seconds: 1.25,
    format: "wav",
    sample_rate: 24_000,
  };
}

function adapter(inner: SpeechSynthesisPort): ProviderSpeechAdapter {
  return new ProviderSpeechAdapter({
    adapter: ADAPTER,
    inner,
    model_id: "edge-read-aloud",
    provider_id: "edge-speech",
  });
}

describe("ProviderSpeechAdapter", () => {
  it.each([
    ["MEDIA_CANCELLED", "CANCELLED", "cancel", false],
    ["MEDIA_INPUT_INVALID", "CONFIG_INVALID", "configure", false],
    ["MEDIA_OUTPUT_INVALID", "OUTPUT_INVALID", "decode", false],
    ["SPEECH_UNAVAILABLE", "NETWORK_UNAVAILABLE", "connect", true],
  ] as const)("normalizes %s to one safe Provider failure", async (
    speechCode,
    providerCode,
    phase,
    retryable,
  ) => {
    const inner: SpeechSynthesisPort = {
      synthesize: vi.fn(async () => {
        const diagnostic: SpeechDiagnostic = {
          adapter: ADAPTER,
          code: speechCode,
          correlation_id: CORRELATION_ID,
          detail: "private speech source Bearer provider-secret https://secret.example /private/audio.wav",
          retryable: true,
          stage: "speech",
        };
        throw new SpeechSynthesisError(diagnostic);
      }),
    };

    let failure: unknown;
    try {
      await adapter(inner).synthesize(request(), new AbortController().signal);
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      failure: {
        adapter: ADAPTER,
        code: providerCode,
        correlation_id: CORRELATION_ID,
        detail: "Speech provider operation failed",
        model_id: "edge-read-aloud",
        phase,
        provider_id: "edge-speech",
        retryable,
      },
    });
    expect(JSON.stringify(failure)).not.toMatch(
      /private speech source|provider-secret|secret\.example|audio\.wav/,
    );
  });

  it("returns only a canonical result owned by the request", async () => {
    const inner = { synthesize: vi.fn(async () => result()) };

    const value = await adapter(inner).synthesize(
      request(),
      new AbortController().signal,
    );

    expect(value).toEqual(result());
    expect(Object.isFrozen(value)).toBe(true);
  });

  it("maps malformed output and unknown failures to fixed summaries", async () => {
    const cases = [
      {
        expected: { code: "OUTPUT_INVALID", phase: "decode", retryable: false },
        inner: { synthesize: vi.fn(async () => ({ token: "provider-secret" })) },
      },
      {
        expected: { code: "UPSTREAM_UNAVAILABLE", phase: "connect", retryable: true },
        inner: { synthesize: vi.fn(async () => {
          throw new Error("/private/audio.wav Bearer provider-secret");
        }) },
      },
    ];

    for (const { expected, inner } of cases) {
      let failure: unknown;
      try {
        await adapter(inner as unknown as SpeechSynthesisPort).synthesize(
          request(),
          new AbortController().signal,
        );
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({
        failure: {
          ...expected,
          adapter: ADAPTER,
          correlation_id: CORRELATION_ID,
          model_id: "edge-read-aloud",
          provider_id: "edge-speech",
        },
      });
      expect(JSON.stringify(failure)).not.toMatch(/private|provider-secret|audio\.wav/);
    }
  });

  it("lets an aborted caller win over every inner failure", async () => {
    const controller = new AbortController();
    const inner: SpeechSynthesisPort = {
      synthesize: vi.fn(async () => {
        controller.abort(new Error("private abort"));
        throw new Error("unknown provider failure");
      }),
    };

    await expect(adapter(inner).synthesize(request(), controller.signal))
      .rejects.toMatchObject({
        failure: {
          code: "CANCELLED",
          phase: "cancel",
          retryable: false,
        },
      });
  });

  it("preserves matching provider failure codes while replacing private detail", async () => {
    const inner: SpeechSynthesisPort = {
      synthesize: vi.fn(async () => {
        throw new ProviderOperationError(createProviderFailure({
          adapter: ADAPTER,
          code: "RATE_LIMITED",
          correlation_id: CORRELATION_ID,
          detail: "private provider response",
          model_id: "edge-read-aloud",
          phase: "submit",
          provider_id: "edge-speech",
          retry_after_ms: 2_000,
          retryable: true,
        }));
      }),
    };

    await expect(adapter(inner).synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          code: "RATE_LIMITED",
          detail: "Speech provider operation failed",
          retry_after_ms: 2_000,
          retryable: true,
        },
      });
  });
});
