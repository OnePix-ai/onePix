import { describe, expect, it, vi } from "vitest";
import { safeProviderProfileV4Schema, type SpeechSynthesisRequest } from "@onepix/model-ports";
import { DirectMediaOutputDownloadPolicy } from "@onepix/resources";
import {
  buildTtsRequest, createProfileFromTemplate, createTtsVoiceCatalogSource, decodeTtsResponse,
  createDashScopeBindings, createDashScopeRegistration,
  directTtsProtocolBindingForProfile, directTtsProtocolBindingSchema,
  ProviderConcurrencyRegistry,
} from "../src/index.js";
import { ProviderEndpointPolicy } from "../src/node/index.js";
import { createProviderSpeechHttpBoundary } from "../src/node/utility-speech-http-boundary.js";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";
import { retainedSpeechConfiguration } from "../src/tts/speech-configuration.js";

const workspace = "https://ws-test.cn-beijing.maas.aliyuncs.com";
const speech: SpeechSynthesisRequest = {
  budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
  correlation_id: "correlation_01js0000000000000000000000",
  format: "wav",
  speed: 1.3,
  task_id: "task_01js0000000000000000000000",
  text: "你好，一素。",
  voice: "longanhuan_v3.1",
};
const url = "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com/audio/test.mp3?signature=temporary";
function response(output: unknown = { audio: { data: "", url }, finish_reason: "stop" }) {
  return {
    body: new TextEncoder().encode(JSON.stringify({ output })),
    headers: { "content-type": "application/json; charset=utf-8" },
    status: 200,
  };
}

function fixture(id = "qwen-audio-3.1-tts-plus", origin = workspace) {
  const base = createProfileFromTemplate({
    alias: "Bailian", profile_id: "provider_profile_01js0000000000000000000000",
    template_id: "dashscope-media",
  });
  const profile = safeProviderProfileV4Schema.parse({
    ...base, credential_ref: "credential_01js0000000000000000000000",
    endpoint: { ...base.endpoint, origin }, enabled: true, models: base.models.filter(m => m.model_id === id),
  });
  const binding = directTtsProtocolBindingForProfile(profile);
  const model = profile.models[0]!;
  const clock = { now: () => 1000, setTimeout: globalThis.setTimeout, clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const http = { request: vi.fn(async () => response()) };
  const dependencies = { clock, concurrency: new ProviderConcurrencyRegistry(clock), http, snapshot_id: `provider_snapshot_${"a".repeat(64)}` as const };
  const payload = (options: Partial<SpeechSynthesisRequest> = {}) =>
    buildTtsRequest(binding, profile, { ...speech, format: "mp3", ...options }, { deadline_at_ms: 6000, now_ms: 1000 }, model);
  return { profile, model, binding, dependencies, payload };
}

describe("Bailian HTTP SpeechSynthesizer", () => {
  it.each([
    ["qwen-audio-3.1-tts-plus", "longanhuan_v3.1", 4],
    ["qwen-audio-3.1-tts-flash", "yuxiaoyun_v3.1", 153],
    ["qwen-audio-3.0-tts-plus", "longanlingxin", 2],
    ["qwen-audio-3.0-tts-flash", "longanhuan_v3.6", 12],
    ["cosyvoice-v3-plus", "longanyang", 2],
    ["cosyvoice-v3-flash", "longanhuan_v3", 88],
    ["cosyvoice-v2", "longyingxiao", 106],
  ] as const)("publishes model-specific voices and synthesis options for %s", async (id, voice, count) => {
    const { profile, model, binding, dependencies, payload } = fixture(id);
    const catalog = createTtsVoiceCatalogSource(profile, model, binding, dependencies);
    expect((await catalog.refresh(new AbortController().signal))).toEqual(catalog.list());
    expect(dependencies.http.request).not.toHaveBeenCalled();
    const retained = retainedSpeechConfiguration(profile, model, binding);
    expect(retained).toMatchObject({ speed: { min: 0.5, max: 2 }, reference_audio: false });
    expect(retained.voice_ids).toHaveLength(count);
    expect(retained.voice_ids).toContain(voice);
    const req = payload({ voice });
    expect("target" in req ? req.target.href : undefined).toBe(workspace + "/api/v1/services/audio/tts/SpeechSynthesizer");
    expect(req.headers).toEqual({ "content-type": "application/json", accept: "application/json" });
    expect(JSON.parse(new TextDecoder().decode(req.body))).toEqual({
      model: id,
      input: { text: speech.text, voice, rate: 1.3, format: "mp3", sample_rate: 24000 },
    });
  });

  it.each(["cosyvoice-v3.5-flash", "cosyvoice-v3.5-plus"])("requires a custom voice for %s", id => {
    const {profile,model,binding,payload} = fixture(id);
    expect(retainedSpeechConfiguration(profile, model, binding)).toMatchObject({ custom_voice_id_allowed: true, voice_ids: [] });
    expect(() => payload({voice:"longanyang"})).toThrow();
    expect(() => payload({voice:id+"-user-1234", format:"mp3"})).not.toThrow();
  });

  it("rejects voices reserved for other models or regions", () => {
    expect(() => fixture().payload({ voice: "longanlingxin" })).toThrow();
    expect(() => fixture("qwen-audio-3.0-tts-plus").payload({ voice: "longanhuan_v3.6" })).toThrow();
    const singapore = fixture("qwen-audio-3.1-tts-flash", "https://ws-test.ap-southeast-1.maas.aliyuncs.com");
    expect(() => singapore.payload()).not.toThrow();
    expect(() => singapore.payload({ voice: "yuxiaoyun_v3.1" })).toThrow();
    expect(() => fixture("cosyvoice-v3-flash", singapore.profile.endpoint.origin).payload({voice:"longanyang"})).toThrow();
    expect(() => fixture(undefined, "https://dashscope.aliyuncs.com").payload()).toThrow();
  });

  it("requires its reviewed provider, endpoint and response binding", () => {
    const { binding } = fixture();
    expect(directTtsProtocolBindingSchema.safeParse({...binding,provider_id:"fake",template_id:"fake"}).success).toBe(false);
    expect(directTtsProtocolBindingSchema.safeParse({...binding,response_codec:"binary"}).success).toBe(false);
    for (const output of [{audio:{url:"https://a:b@host.invalid/a"}},{audio:{data:"eQ==" }},{audio:{url},finish_reason:"error"}]) {
      expect(() => decodeTtsResponse(binding, response(output))).toThrow();
    }
  });

  it("uses the shared media profile, credentialed speech HTTP and reviewed result policy", async () => {
    const { profile, model, dependencies } = fixture();
    const policy = new DirectMediaOutputDownloadPolicy({
      policy_id: "dashscope-managed", endpoint_origin: profile.endpoint.origin, result_origins: profile.result_origins,
    });
    const submissions: string[] = [];
    const http = createProviderSpeechHttpBoundary().createTransport(withProviderHttpTransportRequestExecutor({
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
      credentialResolver: { resolve: async () => ({ use: async consumer => consumer(new TextEncoder().encode("fixture")) }) },
    }, async (target, options) => {
      submissions.push(String(target));
      expect(options?.headers).toMatchObject({ authorization: "Bearer fixture" });
      const payload = JSON.parse(new TextDecoder().decode(options?.body as Uint8Array));
      expect(payload).toMatchObject({ model: model.model_id, input: { rate: speech.speed, format: "mp3" } });
      return {
        body: (async function* () { yield response().body; })(),
        headers: response().headers, statusCode: 200,
      } as never;
    }));
    const retrieve = vi.fn(async ({ source }: { source: string }) => {
      policy.review(source, ["93.184.216.34"]);
      return { bytes: Uint8Array.of(1, 2, 3), mime_type: "audio/mpeg" as const };
    });
    const finalize = vi.fn(async () => ({
      artifact: {digest:"a".repeat(64), id:"art_01js0000000000000000000000", kind:"audio" as const, schema_version:1 as const, task_id:speech.task_id},
      channels:1, duration_seconds:1, format:"wav" as const, sample_rate:24000,
    }));
    const registration = createDashScopeRegistration(profile, createDashScopeBindings(profile), {
      clock: dependencies.clock,
      http: { request: vi.fn() } as never,
      resources: { resolve: vi.fn() },
      speech: { http, retriever: { retrieve }, finalizer: { finalize } },
    });
    expect(registration.speech_configurations?.[model.model_id]?.voice_ids?.[0]).toBe(speech.voice);
    const adapter = registration.createSpeech!(model, {
      profile, concurrency: dependencies.concurrency, snapshot_id: dependencies.snapshot_id, http: {} as never,
    });
    const result = await adapter.synthesize(speech, new AbortController().signal);
    expect(result.format).toBe("wav");
    expect(submissions).toEqual([workspace + "/api/v1/services/audio/tts/SpeechSynthesizer"]);
    expect(retrieve).toHaveBeenCalledWith({source:url,task_id:speech.task_id,correlation_id:speech.correlation_id},expect.any(AbortSignal));
    expect(finalize).toHaveBeenCalledTimes(1);
  });
});
