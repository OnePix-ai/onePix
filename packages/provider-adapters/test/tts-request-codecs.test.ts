import { describe, expect, it } from "vitest";

import {
  safeProviderProfileV4Schema,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";

import {
  buildAzureSpeechSsml,
  buildTtsRequest,
  createProfileFromTemplate,
  directTtsProtocolBindingForProfile,
  listTokenPlanReviewedModelDescriptors,
  type DirectTtsProtocolBinding,
} from "../src/index.js";

const PROFILE_ID = "provider_profile_01j20000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j20000000000000000000000" as const;
const TEXT = "Hello <world> & friends";
const REQUEST: SpeechSynthesisRequest = {
  budget: {
    max_duration_seconds: 60,
    max_text_characters: 1_000,
  },
  correlation_id: "correlation_01j20000000000000000000000",
  format: "wav",
  speed: 1,
  task_id: "task_01j20000000000000000000000",
  text: TEXT,
  voice: "voice-test",
};
const DEADLINE = { deadline_at_ms: 10_000, now_ms: 1_000 } as const;

function profileFor(templateId: string): SafeProviderProfileV4 {
  const resolvedTemplateId = templateId === "aliyun-token-plan"
    ? "aliyun-token-plan-personal"
    : templateId;
  const created = createProfileFromTemplate({
    alias: `Test ${templateId}`,
    profile_id: PROFILE_ID,
    template_id: resolvedTemplateId,
  });
  const endpoint = templateId === "azure-ai-speech"
    ? {
        kind: "https" as const,
        origin: "https://eastus.tts.speech.microsoft.com",
        proxy: null,
      }
    : created.endpoint;
  return safeProviderProfileV4Schema.parse({
    ...created,
    ...(created.credential_kind === "none"
      ? {}
      : { credential_ref: CREDENTIAL_REF }),
    enabled: true,
    endpoint,
    ...(templateId === "aliyun-token-plan"
      ? {
          models: listTokenPlanReviewedModelDescriptors().filter((model) =>
            model.capabilities.includes("speech")
          ),
        }
      : {}),
  }) as SafeProviderProfileV4;
}

function bindingAndProfile(templateId: string): {
  binding: DirectTtsProtocolBinding;
  profile: SafeProviderProfileV4;
} {
  const profile = profileFor(templateId);
  return {
    binding: directTtsProtocolBindingForProfile(profile),
    profile,
  };
}

function bodyText(value: ReturnType<typeof buildTtsRequest>): string {
  if (value.body === undefined) throw new TypeError("Missing request body");
  return new TextDecoder().decode(value.body);
}

describe("bounded direct TTS request codecs", () => {
  it("escapes XML-significant text and attributes without accepting raw SSML", () => {
    const text = new TextDecoder().decode(buildAzureSpeechSsml({
      speed: 1.25,
      text: "A < B & C > D \"quoted\" 'single' <speak>raw</speak>",
      voice: "en-US-AriaNeural",
    }));
    expect(text).toBe(
      '<speak version="1.0" xml:lang="en-US"><voice name="en-US-AriaNeural"><prosody rate="+25%">A &lt; B &amp; C &gt; D &quot;quoted&quot; &apos;single&apos; &lt;speak&gt;raw&lt;/speak&gt;</prosody></voice></speak>',
    );
    expect(text).not.toContain("A < B");
    expect(text).not.toContain("<speak>raw</speak>");
  });

  it.each([
    [
      "azure-ai-speech",
      "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1",
      [{ kind: "header-api-key", name: "ocp-apim-subscription-key" }],
      "application/ssml+xml",
    ],
    [
      "chatterbox-local",
      "http://127.0.0.1:5001/v1/audio/speech",
      undefined,
      "application/json",
    ],
    [
      "elevenlabs",
      "https://api.elevenlabs.io/v1/text-to-speech/voice-test",
      [{ kind: "header-api-key", name: "xi-api-key" }],
      "application/json",
    ],
    [
      "google-gemini-tts",
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      [{ kind: "header-api-key", name: "x-goog-api-key" }],
      "application/json",
    ],
    [
      "minimax-tts",
      "https://api.minimax.io/v1/t2a_v2",
      [{ kind: "bearer" }],
      "application/json",
    ],
    [
      "siliconflow-speech",
      "https://api.siliconflow.cn/v1/audio/speech",
      [{ kind: "bearer" }],
      "application/json",
    ],
    [
      "xiaomi-mimo-tts",
      "https://api.xiaomimimo.com/v1/chat/completions",
      [{ kind: "header-api-key", name: "api-key" }],
      "application/json",
    ],
  ] as const)(
    "builds a target-only profile-scoped request for %s",
    (templateId, href, placements, contentType) => {
      const { binding, profile } = bindingAndProfile(templateId);
      const built = buildTtsRequest(binding, profile, REQUEST, DEADLINE);
      expect(Object.keys(built).sort()).toEqual([
        "body",
        ...(placements === undefined ? [] : ["credential"]),
        "headers",
        "limits",
        "method",
        "operation",
        "proxy",
        "redirectPolicy",
        "target",
      ]);
      expect(built).not.toHaveProperty("origin");
      expect(built).not.toHaveProperty("path");
      expect(built).not.toHaveProperty("query");
      expect("target" in built ? built.target.href : undefined).toBe(href);
      expect(built.headers).toMatchObject({ "content-type": contentType });
      expect(built.method).toBe("POST");
      expect(built.operation).toBe("non-idempotent-submit");
      expect(built.redirectPolicy).toBe("reject");
      expect(built.limits).toEqual({
        connect_timeout_ms: 5_000,
        first_byte_timeout_ms: 9_000,
        idle_timeout_ms: 9_000,
        total_timeout_ms: 9_000,
      });
      if (placements === undefined) {
        expect(built.credential).toBeUndefined();
      } else {
        expect(built.credential).toEqual({
          credential_ref: CREDENTIAL_REF,
          placements,
          purpose: {
            authorization: binding.auth === "api-key" ? "api-key" : "bearer",
            kind: "provider-http",
            profile_id: PROFILE_ID,
            provider_id: templateId,
          },
        });
      }
    },
  );

  it("emits stable closed payloads for every JSON codec", () => {
    const build = (templateId: string) => {
      const { binding, profile } = bindingAndProfile(templateId);
      return bodyText(buildTtsRequest(binding, profile, REQUEST, DEADLINE));
    };
    expect(build("chatterbox-local")).toBe(
      '{"input":"Hello <world> & friends","model":"chatterbox","response_format":"wav","speed":1,"voice":"voice-test"}',
    );
    expect(build("siliconflow-speech")).toBe(
      '{"input":"Hello <world> & friends","model":"fnlp/MOSS-TTSD-v0.5","response_format":"wav","speed":1,"voice":"voice-test"}',
    );
    expect(build("google-gemini-tts")).toBe(
      '{"generation_config":{"speech_config":[{"voice":"voice-test"}]},"input":"Hello <world> & friends","model":"gemini-3.1-flash-tts-preview","response_format":{"type":"audio"}}',
    );
    expect(build("xiaomi-mimo-tts")).toBe(
      '{"audio":{"format":"wav","voice":"voice-test"},"messages":[{"content":"Hello <world> & friends","role":"assistant"}],"model":"mimo-v2.5-tts","stream":false}',
    );
    expect(build("minimax-tts")).toBe(
      '{"audio_setting":{"bitrate":128000,"channel":1,"format":"wav","sample_rate":32000},"model":"speech-2.8-hd","output_format":"hex","stream":false,"text":"Hello <world> & friends","voice_setting":{"pitch":0,"speed":1,"vol":1,"voice_id":"voice-test"}}',
    );
    expect(build("elevenlabs")).toBe(
      '{"model_id":"eleven_multilingual_v2","text":"Hello <world> & friends","voice_settings":{"speed":1}}',
    );
  });

  it("maps the exact Token Plan TTS authority, credential, and binary payload", () => {
    const { binding, profile } = bindingAndProfile("aliyun-token-plan");
    const built = buildTtsRequest(binding, profile, {
      ...REQUEST,
      format: "mp3",
      voice: "longanhuan_v3.6",
    }, DEADLINE);

    expect("target" in built ? built.target.href : undefined).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
    );
    expect(built.credential).toEqual({
      credential_ref: CREDENTIAL_REF,
      placements: [{ kind: "bearer" }],
      purpose: {
        authorization: "bearer",
        kind: "provider-http",
        profile_id: PROFILE_ID,
        provider_id: "aliyun-token-plan",
      },
    });
    expect(built.headers).toEqual({
      accept: "audio/mpeg",
      "content-type": "application/json",
    });
    expect(bodyText(built)).toBe(
      '{"model":"qwen-audio-3.0-tts-plus","input":{"text":"Hello <world> & friends","voice":"longanhuan_v3.6","format":"mp3","sample_rate":24000}}',
    );
  });

  it("rejects Token Plan TTS voice, format, speed, and binding drift", () => {
    const { binding, profile } = bindingAndProfile("aliyun-token-plan");
    const exact = {
      ...REQUEST,
      format: "mp3" as const,
      voice: "longanhuan_v3.6",
    };
    for (const run of [
      () => buildTtsRequest(binding, profile, { ...exact, format: "wav" }, DEADLINE),
      () => buildTtsRequest(binding, profile, { ...exact, voice: "unknown" }, DEADLINE),
      () => buildTtsRequest(binding, profile, { ...exact, speed: 1.1 }, DEADLINE),
      () => buildTtsRequest(
        { ...binding, synthesize_path: "/services/audio/tts/forged" },
        profile,
        exact,
        DEADLINE,
      ),
    ]) {
      expect(run).toThrowError(
        new TypeError("Direct TTS request configuration is invalid"),
      );
    }
  });

  it("pins Azure format headers and keeps escaped text inside SSML bytes", () => {
    const { binding, profile } = bindingAndProfile("azure-ai-speech");
    const built = buildTtsRequest(binding, profile, REQUEST, DEADLINE);
    expect(built.headers).toEqual({
      accept: "audio/wav",
      "content-type": "application/ssml+xml",
      "x-microsoft-outputformat": "riff-24khz-16bit-mono-pcm",
    });
    expect(bodyText(built)).toContain("Hello &lt;world&gt; &amp; friends");
  });

  it("rejects reference audio, expired deadlines, forged bindings, and profile mismatch", () => {
    const { binding, profile } = bindingAndProfile("elevenlabs");
    const referenceAudio = {
      digest: "a".repeat(64),
      id: "res_01j20000000000000000000000",
      schema_version: 1 as const,
      task_id: REQUEST.task_id,
    };
    const cases: Array<() => unknown> = [
      () => buildTtsRequest(binding, profile, {
        ...REQUEST,
        reference_audio: referenceAudio,
      }, DEADLINE),
      () => buildTtsRequest(binding, profile, REQUEST, {
        deadline_at_ms: 1_000,
        now_ms: 1_000,
      }),
      () => buildTtsRequest({ ...binding, synthesize_path: "/forged" }, profile, REQUEST, DEADLINE),
      () => buildTtsRequest(binding, { ...profile, provider_id: "openai" }, REQUEST, DEADLINE),
      () => buildTtsRequest(binding, { ...profile, credential_ref: undefined }, REQUEST, DEADLINE),
    ];
    for (const run of cases) expect(run).toThrowError(
      new TypeError("Direct TTS request configuration is invalid"),
    );
  });

  it("contains hostile input without reading accessors", () => {
    const { binding, profile } = bindingAndProfile("siliconflow-speech");
    let getterReads = 0;
    const hostile = { ...REQUEST };
    Object.defineProperty(hostile, "text", {
      enumerable: true,
      get() {
        getterReads += 1;
        return "secret";
      },
    });
    expect(() => buildTtsRequest(binding, profile, hostile, DEADLINE)).toThrowError(
      new TypeError("Direct TTS request configuration is invalid"),
    );
    expect(getterReads).toBe(0);
  });

  it("isolates target and body from later caller mutation", () => {
    const original = bindingAndProfile("chatterbox-local");
    const profile = structuredClone(original.profile) as SafeProviderProfileV4;
    const request = structuredClone(REQUEST);
    const built = buildTtsRequest(original.binding, profile, request, DEADLINE);
    (profile.endpoint as { origin: string }).origin = "http://127.0.0.1:65535";
    (request as { text: string }).text = "mutated";
    expect("target" in built ? built.target.href : undefined)
      .toBe("http://127.0.0.1:5001/v1/audio/speech");
    expect(bodyText(built)).not.toContain("mutated");
    expect(Object.isFrozen(built)).toBe(true);
    expect(Object.isFrozen(built.headers)).toBe(true);
  });
});
