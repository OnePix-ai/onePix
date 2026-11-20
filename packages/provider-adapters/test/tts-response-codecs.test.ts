import { describe, expect, it } from "vitest";

import type { ProviderHttpResponse } from "../src/http/contracts.js";
import {
  decodeTtsResponse,
  listTtsProviderBindings,
  MAX_DIRECT_TTS_AUDIO_BYTES,
  type DirectTtsProtocolBinding,
} from "../src/index.js";

function bindingFor(providerId: string): DirectTtsProtocolBinding {
  const binding = listTtsProviderBindings().find(({ provider_id }) =>
    provider_id === providerId
  );
  if (binding?.kind !== "direct-http") throw new TypeError("Missing test binding");
  return binding;
}

function response(
  body: Uint8Array | string,
  contentType = "application/json",
  status = 200,
): ProviderHttpResponse {
  return {
    body: typeof body === "string" ? new TextEncoder().encode(body) : body,
    headers: { "content-type": contentType },
    status,
  };
}

describe("bounded direct TTS response codecs", () => {
  it("decodes each reviewed response envelope into owned bytes", () => {
    const fixtures = [
      {
        binding: bindingFor("siliconflow-speech"),
        expectedFormat: "auto",
        response: response(Uint8Array.of(1, 2, 3, 4), "audio/mpeg"),
      },
      {
        binding: bindingFor("google-gemini-tts"),
        expectedFormat: "pcm-s16le-24000-mono",
        response: response(JSON.stringify({
          created: 1787100000,
          model: "gemini-tts-backend-20261012",
          usage: {future_counter:"unavailable"},
          object: "interaction",
          status: "completed",
          steps: [{
            content: [{
              channels: 1,
              data: "AQIDBA==",
              mime_type: "audio/l16",
              sample_rate: 24_000,
              type: "audio",
            }],
            type: "model_output",
          }],

        })),
      },
      {
        binding: bindingFor("minimax-tts"),
        expectedFormat: "auto",
        response: response(JSON.stringify({
          base_resp: { status_code: 0 },
          data: { audio: "01020304", status: 2 },
          extra_info: {
            audio_channel: 1,
            audio_format: "mp3",
            audio_length: 10,
            audio_sample_rate: 32000,
            audio_size: 4,
            bitrate: 128000,
            usage_characters: 4,
            word_count: 2,
          },
          trace_id: "trace-safe",
        })),
      },
      {
        binding: bindingFor("xiaomi-mimo-tts"),
        expectedFormat: "auto",
        response: response(JSON.stringify({
          choices: [{
            finish_reason: "stop",
            index: 0,
            message: {
              audio: {
                data: "AQIDBA==",
                expires_at: 1_787_078_400,
              },
              content: "",
              role: "assistant",
              tool_calls: null,
            },
          }],

          model: "mimo-tts-release",
          object: "chat.completion",
          usage: {
            completion_tokens: 4,
            completion_tokens_details: { reasoning_tokens: 0 },
            prompt_tokens: 4,
            prompt_tokens_details: null,
            total_tokens: 8,
          },
        })),
      },
    ] as const;

    for (const fixture of fixtures) {
      const original = fixture.response.body;
      const decoded = decodeTtsResponse(fixture.binding, fixture.response);
      const wire = fixture.response.headers["content-type"] === "application/json" ? JSON.parse(new TextDecoder().decode(original)) : {};
      if (wire.model) expect(decoded).toHaveProperty("reported_model_id",wire.model);
      expect(decoded.kind).toBe("bytes");
      if (decoded.kind !== "bytes") throw new TypeError("Expected inline TTS audio");
      expect([...decoded.bytes]).toEqual([1, 2, 3, 4]);
      expect(decoded.bytes).not.toBe(original);
      expect(decoded.source_audio_format).toBe(fixture.expectedFormat);
      expect(Object.isFrozen(decoded)).toBe(true);
      original.fill(9);
      expect([...decoded.bytes]).toEqual([1, 2, 3, 4]);
    }
  });

  it("decodes MiMo audio with null accompanying text", () => {
    const wire = {
      object: "chat.completion",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: null, audio: { data: "AQIDBA==" } } }],
    };
    expect(decodeTtsResponse(bindingFor("xiaomi-mimo-tts"), response(JSON.stringify(wire)))).toMatchObject({ kind: "bytes", bytes: Uint8Array.of(1, 2, 3, 4) });
  });

  it.each([
    ["empty binary", "siliconflow-speech", response(new Uint8Array(), "audio/mpeg")],
    ["wrong binary content type", "siliconflow-speech", response(Uint8Array.of(1), "text/plain")],
    ["non-success status", "siliconflow-speech", response(Uint8Array.of(1), "audio/mpeg", 429)],
    ["base64 data URL", "google-gemini-tts", response(JSON.stringify({
      created: "2026-08-19T00:00:00Z",
      id: "interaction-safe",
      model: "gemini-3.1-flash-tts-preview",
      object: "interaction",
      status: "completed",
      steps: [{ content: [{ data: "data:audio/wav;base64,AQ==", mime_type: "audio/l16", type: "audio" }], type: "model_output" }],
      updated: "2026-08-19T00:00:01Z",
    }))],
    ["whitespace base64", "google-gemini-tts", response(JSON.stringify({
      created: "2026-08-19T00:00:00Z",
      id: "interaction-safe",
      model: "gemini-3.1-flash-tts-preview",
      object: "interaction",
      status: "completed",
      steps: [{ content: [{ data: "AQID BA==", mime_type: "audio/l16", type: "audio" }], type: "model_output" }],
      updated: "2026-08-19T00:00:01Z",
    }))],
    ["odd hex", "minimax-tts", response(JSON.stringify({
      base_resp: { status_code: 0, status_msg: "success" },
      data: { audio: "123", status: 2 },
    }))],
    ["uppercase hex", "minimax-tts", response(JSON.stringify({
      base_resp: { status_code: 0, status_msg: "success" },
      data: { audio: "A1", status: 2 },
    }))],
    ["duplicate JSON key", "xiaomi-mimo-tts", response(
      '{"choices":[],"choices":[]}',
    )],
    ["invalid MiMo audio with null text", "xiaomi-mimo-tts", response(JSON.stringify({
      object: "chat.completion",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: null, audio: { data: "invalid" } } }],
    }))],
    ["additional Gemini failure", "google-gemini-tts", response(JSON.stringify({
      created: "2026-08-19T00:00:00Z",
      id: "interaction-safe",
      model: "gemini-3.1-flash-tts-preview",
      object: "interaction",
      status: "completed",
      steps: [{ content: [{ data: "AQ==", mime_type: "audio/l16", type: "audio" }], type: "model_output" }],
      error: {code:"failed"},
      updated: "2026-08-19T00:00:01Z",
    }))],
  ])("rejects %s", (_name, providerId, input) => {
    expect(() => decodeTtsResponse(bindingFor(providerId), input)).toThrowError(
      new TypeError("Direct TTS response was invalid"),
    );
  });

  it("contains hostile response accessors without reading them", () => {
    let getterReads = 0;
    const hostile = response(Uint8Array.of(1), "audio/mpeg");
    Object.defineProperty(hostile, "status", {
      enumerable: true,
      get() {
        getterReads += 1;
        return 200;
      },
    });
    expect(() => decodeTtsResponse(bindingFor("siliconflow-speech"), hostile))
      .toThrowError(new TypeError("Direct TTS response was invalid"));
    expect(getterReads).toBe(0);
  });

  it("publishes the exact audio byte ceiling", () => {
    expect(MAX_DIRECT_TTS_AUDIO_BYTES).toBe(64 * 1024 * 1024);
  });
});
