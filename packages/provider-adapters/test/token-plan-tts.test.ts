import { describe, expect, it, vi } from "vitest";

import {
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createTokenPlanRegistration,
  createTtsVoiceCatalogSource,
  DirectSpeechAudioRetrievalError,
  directTtsProtocolBindingForProfile,
  ProviderConcurrencyRegistry,
  listTokenPlanReviewedModelDescriptors,
  type DirectSpeechAudioRetrieverPort,
  type DirectSpeechAudioFinalizerPort,
  type DirectTtsHttpTransport,
  type ProviderSemaphoreClock,
  validateTtsRequestAuthority,
} from "../src/index.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
  ProviderHttpTransport,
} from "../src/node/index.js";

const PROFILE_ID = "provider_profile_01js0000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01js0000000000000000000000" as const;
const TASK_ID = "task_01js0000000000000000000000" as const;
const SNAPSHOT_ID = `provider_snapshot_${"7".repeat(64)}` as ProviderSnapshotId;

class Clock implements ProviderSemaphoreClock {
  now(): number { return 1_000; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return globalThis.setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

const profile = safeProviderProfileV4Schema.parse({
  ...createProfileFromTemplate({
    alias: "Token Plan",
    profile_id: PROFILE_ID,
    template_id: "aliyun-token-plan-personal",
  }),
  credential_ref: CREDENTIAL_REF,
  enabled: true,
  models: listTokenPlanReviewedModelDescriptors(),
});
const model = profile.models.find(({ model_id }) =>
  model_id === "qwen-audio-3.0-tts-plus"
)!;

function request(overrides: Partial<SpeechSynthesisRequest> = {}): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: "correlation_01js0000000000000000000000",
    format: "mp3",
    speed: 1,
    task_id: TASK_ID,
    text: "你好，一素。",
    voice: "longanhuan_v3.6",
    ...overrides,
  };
}

function fixture(
  profileValue = profile,
  modelValue = model,
  options: {
    readonly response?: ProviderHttpResponse;
    readonly retriever?: DirectSpeechAudioRetrieverPort;
  } = {},
) {
  const clock = new Clock();
  const concurrency = new ProviderConcurrencyRegistry(clock);
  const llmRequest = vi.fn(async (): Promise<ProviderHttpResponse> => {
    throw new Error("Text transport must remain idle");
  });
  const llmHttp = { request: llmRequest } as unknown as ProviderHttpTransport;
  const speechRequests: ProviderHttpRequestInput[] = [];
  let finalizedBytes: Uint8Array | undefined;
  const speechHttp: DirectTtsHttpTransport = {
    async request(input): Promise<ProviderHttpResponse> {
      speechRequests.push(input);
      return options.response ?? {
        body: Uint8Array.of(0x49, 0x44, 0x33, 0x04),
        headers: { "content-type": "audio/mpeg" },
        status: 200,
      };
    },
  };
  const finalize = vi.fn(async (
    input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0],
  ) => {
    finalizedBytes = input.bytes.slice();
    return {
      artifact: {
        digest: "a".repeat(64),
        id: "art_01js0000000000000000000000",
        kind: "audio" as const,
        schema_version: 1 as const,
        task_id: input.task_id,
      },
      channels: 1,
      duration_seconds: 1,
      format: input.requested_format,
      sample_rate: 24_000,
    };
  });
  const registration = createTokenPlanRegistration({
    clock,
    concurrency,
    http: llmHttp,
    profile: profileValue,
    snapshot_id: SNAPSHOT_ID,
    speech: {
      finalizer: { finalize },
      http: speechHttp,
      ...(options.retriever === undefined ? {} : { retriever: options.retriever }),
    },
    vision: {
      http: { request: vi.fn() } as never,
      resources: { resolve: vi.fn() } as never,
    },
  });
  const createSpeech = registration.createSpeech;
  if (createSpeech === undefined) throw new TypeError("missing speech factory");
  const adapter = createSpeech(modelValue, {
    concurrency,
    http: llmHttp,
    profile: profileValue,
    snapshot_id: SNAPSHOT_ID,
  });
  return {
    adapter,
    finalize,
    finalizedBytes: () => finalizedBytes,
    llmRequest,
    registration,
    speechRequests,
  };
}

describe("Token Plan TTS", () => {
  it.each(["longanlingxin","longanlufeng"])("preserves the selected documented dialogue voice %s in the actual TTS request",async voice=>{
    const current=fixture();
    await current.adapter.synthesize(request({voice}),new AbortController().signal);
    expect(JSON.parse(new TextDecoder().decode(current.speechRequests[0]!.body))).toMatchObject({input:{voice,text:"你好，一素。"}});
    expect(current.finalize).toHaveBeenCalledOnce();
    expect(current.registration.speech_configurations?.[model.model_id]?.voice_ids).toContain(voice);
  });
  it("publishes the same real voice configuration through registration as its built-in catalogue without I/O",()=>{
    const current=fixture();
    const catalogue=createTtsVoiceCatalogSource(profile,model,directTtsProtocolBindingForProfile(profile),{clock:new Clock(),concurrency:new ProviderConcurrencyRegistry(new Clock()),http:{request:vi.fn()},snapshot_id:SNAPSHOT_ID}).list();
    expect(current.registration.speech_configurations?.[model.model_id]).toEqual({voice_ids:catalogue.catalog!.voices.map(row=>row.voice_id),custom_voice_id_allowed:catalogue.custom_voice_id_allowed,speed:{min:1,max:1},reference_audio:false});
    expect(current.llmRequest).not.toHaveBeenCalled();expect(current.speechRequests).toEqual([]);expect(current.finalize).not.toHaveBeenCalled();
  });

  it("registers and finalizes the fixed binary TTS response without leaking bytes", async () => {
    const current = fixture();

    const result = await current.adapter.synthesize(
      request(),
      new AbortController().signal,
    );

    expect(current.registration.descriptor.capabilities).toContain("speech");
    expect(current.llmRequest).not.toHaveBeenCalled();
    expect(current.speechRequests).toHaveLength(1);
    const sent = current.speechRequests[0]!;
    expect("target" in sent ? sent.target.href : undefined).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
    );
    expect(new TextDecoder().decode(sent.body)).toBe(
      '{"model":"qwen-audio-3.0-tts-plus","input":{"text":"你好，一素。","voice":"longanhuan_v3.6","format":"mp3","sample_rate":24000}}',
    );
    expect(current.finalize).toHaveBeenCalledOnce();
    expect(current.finalizedBytes()).toEqual(
      Uint8Array.of(0x49, 0x44, 0x33, 0x04),
    );
    expect(result).toMatchObject({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      format: "mp3",
      sample_rate: 24_000,
    });
    expect(result).not.toHaveProperty("bytes");
  });

  it("negotiates native MP3 while finalizing the WAV requested by the Pipeline", async () => {
    const current = fixture();

    const result = await current.adapter.synthesize(
      request({ format: "wav" }),
      new AbortController().signal,
    );

    expect(new TextDecoder().decode(current.speechRequests[0]?.body)).toContain(
      '"format":"mp3"',
    );
    expect(current.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        requested_format: "wav",
        source_audio_format: "auto",
      }),
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({ format: "wav", sample_rate: 24_000 });
  });

  it("retrieves and finalizes the fixed Token Plan JSON audio URL response", async () => {
    const retrievedBytes = Uint8Array.of(0x49, 0x44, 0x33, 0x04);
    const source = `http://dashscope-result.oss-cn-hangzhou.aliyuncs.com/speech.mp3?signature=${"a".repeat(9_000)}`;
    const upgradedSource = `https://${source.slice("http://".length)}`;
    const retrieve = vi.fn<DirectSpeechAudioRetrieverPort["retrieve"]>(async () => ({
      bytes: retrievedBytes,
      mime_type: "audio/mpeg",
    }));
    const current = fixture(profile, model, {
      response: {
        body: new TextEncoder().encode(JSON.stringify({ output: { audio: { url: source } } })),
        headers: { "content-type": "application/json" },
        status: 200,
      },
      retriever: { retrieve },
    });

    const result = await current.adapter.synthesize(
      request({ format: "wav" }),
      new AbortController().signal,
    );

    expect(retrieve).toHaveBeenCalledWith({
      correlation_id: request().correlation_id,
      source: upgradedSource,
      task_id: TASK_ID,
    }, expect.any(AbortSignal));
    expect(current.finalizedBytes()).toEqual(Uint8Array.of(0x49, 0x44, 0x33, 0x04));
    expect(result).toMatchObject({ format: "wav" });
    expect(retrievedBytes).toEqual(new Uint8Array(4));
  });

  it("preserves a safe Token Plan audio retrieval failure category", async () => {
    const current = fixture(profile, model, {
      response: {
        body: new TextEncoder().encode(JSON.stringify({
          output: {
            audio: {
              url: "http://dashscope-result.oss-cn-hangzhou.aliyuncs.com/speech.mp3",
            },
          },
        })),
        headers: { "content-type": "application/json" },
        status: 200,
      },
      retriever: {
        async retrieve(): Promise<never> {
          throw new DirectSpeechAudioRetrievalError("policy-denied");
        },
      },
    });

    await expect(current.adapter.synthesize(request(), new AbortController().signal))
      .rejects.toMatchObject({
        failure: {
          detail: "TTS_AUDIO_RETRIEVAL_FAILED:policy-denied",
        },
      });
  });

  it("pins the selected model when a refreshed catalog exposes multiple TTS models", async () => {
    const future = {
      ...model,
      model_id: "qwen-audio-4.0-tts-plus",
    };
    const profileWithTwoTtsModels = safeProviderProfileV4Schema.parse({
      ...profile,
      models: [...profile.models, future].sort((left, right) =>
        left.model_id.localeCompare(right.model_id, "en")
      ),
    });
    const current = fixture(profileWithTwoTtsModels, future);

    expect(() => validateTtsRequestAuthority(
      directTtsProtocolBindingForProfile(profileWithTwoTtsModels),
      profileWithTwoTtsModels,
      request(),
      future,
    )).not.toThrow();

    await current.adapter.synthesize(request(), new AbortController().signal);

    expect(new TextDecoder().decode(current.speechRequests[0]?.body)).toContain(
      '"model":"qwen-audio-4.0-tts-plus"',
    );
  });

  it("rejects unreviewed voices before transport", async () => {
    const current = fixture();

    await expect(current.adapter.synthesize(
      request({ voice: "unknown" }),
      new AbortController().signal,
    )).rejects.toMatchObject({
      failure: { code: "CONFIG_INVALID", phase: "configure" },
    });
    expect(current.speechRequests).toHaveLength(0);
    expect(current.finalize).not.toHaveBeenCalled();
  });

  it("publishes immutable characterized dialogue voices without network I/O", async () => {
    const clock = new Clock();
    const source = createTtsVoiceCatalogSource(
      profile,
      model,
      directTtsProtocolBindingForProfile(profile),
      {
        clock,
        concurrency: new ProviderConcurrencyRegistry(clock),
        http: { request: vi.fn() },
        snapshot_id: SNAPSHOT_ID,
      },
    );

    expect(source.list()).toMatchObject({
      catalog: {
        voices: expect.arrayContaining([expect.objectContaining({
          model_id: "qwen-audio-3.0-tts-plus",
          provider_id: "aliyun-token-plan",
          voice_id: "longanhuan_v3.6",
        }),expect.objectContaining({voice_id:"longanlingxin"}),expect.objectContaining({voice_id:"longanlufeng"})]),
      },
      custom_voice_id_allowed: false,
    });
  });
});

it("does not widen an immutable historical Token Plan voice enum",async()=>{
 const {retainedSpeechConfiguration}=await import("../src/tts/speech-configuration.js"),historical={...model,parameter_schema:{type:"object",properties:{voice:{type:"string",enum:["longanhuan_v3.6"]}},additionalProperties:false}},retained={...profile,models:profile.models.map(m=>m.model_id===model.model_id?historical:m)};
 expect(retainedSpeechConfiguration(retained,historical,directTtsProtocolBindingForProfile(retained)).voice_ids).toEqual(["longanhuan_v3.6"]);
 const {adapter,speechRequests}=fixture(retained,historical);
 await expect(adapter.synthesize(request({voice:"longanlingxin"}),new AbortController().signal)).rejects.toThrow();expect(speechRequests).toHaveLength(0);
});
