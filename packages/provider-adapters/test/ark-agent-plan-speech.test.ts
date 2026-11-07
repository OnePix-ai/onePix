import { afterEach, describe, expect, it, vi } from "vitest";
import type { Dispatcher } from "undici";
import { safeProviderProfileV4Schema, type ModelDescriptor, type SpeechSynthesisRequest } from "@onepix/model-ports";
import { createProfileFromTemplate, ProviderConcurrencyRegistry } from "../src/index.js";
import type { ProviderHttpRequestInput, ProviderHttpResponse } from "../src/http/contracts.js";
import type { DirectTtsHttpTransport } from "../src/tts/http.js";
import type { DirectSpeechAudioFinalizerPort } from "../src/speech/contracts.js";
import { ArkAgentPlanSpeechAdapter } from "../src/ark-agent-plan/speech-adapter.js";
import { arkAgentPlanSpeechConfiguration, createArkAgentPlanSpeechVoiceCatalogSource } from "../src/ark-agent-plan/speech-contracts.js";
import { ProviderEndpointPolicy } from "../src/http/endpoint-policy.js";
import { createProviderSpeechHttpBoundary } from "../src/node/speech-http-transport.js";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";

const MODEL_ID = "doubao-seed-tts-2.0";
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const TASK_ID = "task_ark_speech";
const model: ModelDescriptor = { adapter: { id: "volcengine-agent-plan", version: "1.0.0" }, provider_id: "volcengine-agent-plan", model_id: MODEL_ID, version: "2026-11-04", verified: true, capabilities: ["speech"], input_modalities: ["text"], output_modalities: ["audio"], parameter_schema: { type: "object", properties: {}, additionalProperties: false } };
function profile() {
  const original = createProfileFromTemplate({ alias: "Plan", profile_id: PROFILE_ID, template_id: "volcengine-agent-plan" });
  return safeProviderProfileV4Schema.parse({ ...original, enabled: true, credential_ref: "credential_01j00000000000000000000000", models: [...original.models.filter(entry => entry.model_id !== MODEL_ID), model] });
}
function request(overrides: Partial<SpeechSynthesisRequest> = {}): SpeechSynthesisRequest {
  return { budget: { max_duration_seconds: 30, max_text_characters: 1000 }, correlation_id: "correlation_01j00000000000000000000000", format: "mp3", speed: 1, task_id: TASK_ID, text: "你好，一素。", voice: "zh_female_vv_uranus_bigtts", ...overrides };
}
const AUDIO = Uint8Array.of(0x49, 0x44, 0x33, 0x04, 0x11, 0x22);
const encode = (value: string) => new TextEncoder().encode(value);
const row = (value: unknown) => JSON.stringify(value);
const success = () => [row({ code: 0, data: Buffer.from(AUDIO.slice(0, 3)).toString("base64") }), row({ code: 0, data: null, sentence: { text: "untrusted transcript" } }), row({ code: 0, data: Buffer.from(AUDIO.slice(3)).toString("base64") }), row({ code: 20000000, data: null, usage: { text_words: 6 } })].join("\n");
function fixture(options: { body?: string; status?: number; http?: DirectTtsHttpTransport; send?: (input: ProviderHttpRequestInput, signal: AbortSignal) => Promise<ProviderHttpResponse>; finalizer?: DirectSpeechAudioFinalizerPort["finalize"] } = {}) {
  const clock = { now: () => Date.now(), setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const requests: ProviderHttpRequestInput[] = [];
  let bytes: Uint8Array | undefined;
  const finalize = vi.fn(options.finalizer ?? (async (input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0]) => {
    bytes = input.bytes.slice();
    return { artifact: { digest: "a".repeat(64), id: "art_01j00000000000000000000000", kind: "audio" as const, schema_version: 1 as const, task_id: input.task_id }, channels: 1, duration_seconds: 1, format: input.requested_format, sample_rate: 24000 };
  }));
  const adapter = new ArkAgentPlanSpeechAdapter(profile(), model, { clock, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: `provider_snapshot_${"a".repeat(64)}`, finalizer: { finalize }, http: options.http ?? { async request(input, signal) { requests.push(input); return options.send ? options.send(input, signal) : { status: options.status ?? 200, headers: { "content-type": "application/json" }, body: encode(options.body ?? success()) }; } } });
  return { adapter, requests, finalize, bytes: () => bytes };
}
afterEach(() => vi.useRealTimers());

describe("Ark Agent Plan TTS", () => {
  it("runs the adapter through the real speech HTTP boundary with the authorized API-key route", async () => {
    let dispatchedUrl: string | undefined, dispatchedBody: string | undefined, executions = 0;
    let dispatchedHeaders: Readonly<Record<string, string>> | undefined;
    const resolve = vi.fn(async () => ({ async use<T>(consumer: (secret: Uint8Array) => Promise<T>) {
      const secret = encode("synthetic-plan-key");
      try { return await consumer(secret); } finally { secret.fill(0); }
    } }));
    type Executor = Parameters<typeof withProviderHttpTransportRequestExecutor>[1];
    const execute = async <TOpaque = null>(url: Parameters<Executor>[0], options?: Parameters<Executor>[1]): Promise<Dispatcher.ResponseData<TOpaque>> => {
      executions += 1;
      dispatchedUrl = String(url);
      const submitted = options as { readonly body?: Uint8Array; readonly headers?: Readonly<Record<string, string>> };
      dispatchedBody = new TextDecoder().decode(submitted.body); dispatchedHeaders = submitted.headers;
      return { statusCode: 200, statusText: "OK", headers: { "content-type": "application/json" }, trailers: {}, opaque: null, context: {}, body: (async function* () { yield encode(success()); })() } as unknown as Dispatcher.ResponseData<TOpaque>;
    };
    const http = createProviderSpeechHttpBoundary().createTransport(withProviderHttpTransportRequestExecutor({
      credentialResolver: { resolve },
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
    }, execute));
    const f = fixture({ http });
    const result = await f.adapter.synthesize(request(), new AbortController().signal);
    expect(result).toMatchObject({ artifact: { task_id: TASK_ID }, format: "mp3" });
    expect(f.bytes()).toEqual(AUDIO); expect(f.finalize).toHaveBeenCalledOnce();
    expect(dispatchedUrl).toBe("https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional");
    expect(dispatchedHeaders).toMatchObject({ "x-api-key": "synthetic-plan-key", "x-api-resource-id": "seed-tts-2.0" });
    expect(JSON.parse(dispatchedBody!)).toMatchObject({ req_params: { text: "你好，一素。", speaker: "zh_female_vv_uranus_bigtts" } });
    expect(resolve).toHaveBeenCalledWith("credential_01j00000000000000000000000", { kind: "provider-http", authorization: "api-key", provider_id: "volcengine-agent-plan", profile_id: PROFILE_ID }, expect.any(AbortSignal));
    expect(executions).toBe(1);
  });

  it("rejects an uncomposed Plan URL before DNS, credential resolution or request execution", async () => {
    const f = fixture(); await f.adapter.synthesize(request(), new AbortController().signal);
    const resolve = vi.fn(), lookup = vi.fn(), execute = vi.fn();
    const http = createProviderSpeechHttpBoundary().createTransport(withProviderHttpTransportRequestExecutor({ credentialResolver: { resolve }, endpointPolicy: new ProviderEndpointPolicy({ lookup }) }, execute));
    await expect(http.request({ ...f.requests[0]!, target: new URL("https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional") } as ProviderHttpRequestInput, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID", phase: "configure" } });
    expect(lookup).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled(); expect(execute).not.toHaveBeenCalled();
  });

  it("submits only the exact Plan speech route and finalizes complete validated audio once", async () => {
    const f = fixture();
    const result = await f.adapter.synthesize(request(), new AbortController().signal);
    expect(f.requests).toHaveLength(1);
    const input = f.requests[0]!;
    expect("target" in input && String(input.target)).toBe("https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional");
    expect(input).toMatchObject({ method: "POST", operation: "non-idempotent-submit", redirectPolicy: "reject", proxy: null, headers: { "x-api-resource-id": "seed-tts-2.0" }, credential: { placements: [{ kind: "header-api-key", name: "x-api-key" }], purpose: { kind: "provider-http", authorization: "api-key", provider_id: "volcengine-agent-plan", profile_id: PROFILE_ID } } });
    expect(input.headers["x-api-key"]).toBeUndefined();
    expect(input.headers.authorization).toBeUndefined();
    expect(JSON.parse(new TextDecoder().decode(input.body))).toEqual({ req_params: { text: "你好，一素。", speaker: "zh_female_vv_uranus_bigtts", audio_params: { format: "mp3", sample_rate: 24000, speech_rate: 0 } } });
    expect(f.bytes()).toEqual(AUDIO);
    expect(f.finalize).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ adapter: model.adapter, artifact: { task_id: TASK_ID }, format: "mp3", diagnostics: [] });
    expect(JSON.stringify(result)).not.toContain("untrusted transcript");
  });

  it.each([[0.5, -50], [1.25, 25], [2, 100]])("maps speed %s to documented speech_rate %s", async (speed, rate) => {
    const f = fixture(); await f.adapter.synthesize(request({ speed }), new AbortController().signal);
    expect(JSON.parse(new TextDecoder().decode(f.requests[0]!.body))).toMatchObject({ req_params: { audio_params: { speech_rate: rate } } });
  });

  it("publishes exact finite voices and speed configuration without network I/O", async () => {
    const f = fixture(), config = arkAgentPlanSpeechConfiguration(), voices = createArkAgentPlanSpeechVoiceCatalogSource(profile(), model);
    expect(config).toEqual({ voice_ids: ["zh_female_vv_uranus_bigtts", "zh_female_gaolengyujie_uranus_bigtts"], custom_voice_id_allowed: false, speed: { min: 0.5, max: 2 }, reference_audio: false });
    expect(voices.list().catalog?.voices.map(voice => voice.voice_id).sort()).toEqual([...config.voice_ids!].sort());
    expect(await voices.refresh(new AbortController().signal)).toEqual(voices.list());
    expect(f.requests).toEqual([]); expect(f.finalize).not.toHaveBeenCalled();
  });

  it("requests canonical MP3 once and lets the existing finalizer produce requested WAV", async () => {
    const f = fixture(), result = await f.adapter.synthesize(request({ format: "wav" }), new AbortController().signal);
    expect(result.format).toBe("wav");
    expect(f.finalize.mock.calls[0]?.[0]).toMatchObject({ requested_format: "wav", source_audio_format: "auto" });
    expect(JSON.parse(new TextDecoder().decode(f.requests[0]!.body))).toMatchObject({ req_params: { audio_params: { format: "mp3" } } });
  });

  it.each([
    row({ code: 0, data: "SUQz" }),
    [row({ code: 0, data: "SUQz" }), row({ code: 45000000, message: "sk-private-secret 你好，一素。" })].join("\n"),
    [row({ code: 0, data: "SUQz" }), row({ code: 20000000 }), row({ code: 0, data: "BA==" })].join("\n"),
    [row({ code: 0, data: "bad!" }), row({ code: 20000000 })].join("\n"),
    [row({ code: 20000000 })].join("\n"),
    '{"code":0,"data":"SUQz","data":"BA=="}\n{"code":20000000}',
    [row({ code: 0, data: "SUQz" }), row({ code: 20000000 }), '{broken'].join("\n"),
  ])("rejects incomplete, erroneous or ambiguous JSONL without publishing audio", async body => {
    const f = fixture({ body });
    const error = await f.adapter.synthesize(request(), new AbortController().signal).catch(value => value);
    expect(error).toMatchObject({ failure: { code: "OUTPUT_INVALID", phase: "decode", retryable: false } });
    expect(f.requests).toHaveLength(1); expect(f.finalize).not.toHaveBeenCalled();
    expect(JSON.stringify(error)).not.toMatch(/sk-private|你好，一素/);
  });

  it("rejects unsupported voices and reference audio before HTTP", async () => {
    const f = fixture();
    for (const value of [request({ voice: "invented_voice" }), request({ reference_audio: { digest: "a".repeat(64), id: "res_01j00000000000000000000000", schema_version: 1, task_id: TASK_ID } })]) await expect(f.adapter.synthesize(value, new AbortController().signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(f.requests).toEqual([]); expect(f.finalize).not.toHaveBeenCalled();
  });

  it.each(["\n".repeat(8193) + success(), row({ code: 0, data: "A".repeat(1024 * 1024) }) + "\n" + row({ code: 20000000 })])("bounds JSONL rows and packet size before finalization", async body => {
    const f = fixture({ body });
    await expect(f.adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", retryable: false } });
    expect(f.requests).toHaveLength(1); expect(f.finalize).not.toHaveBeenCalled();
  });

  it.each(["task_other", TASK_ID])("rejects finalizer authority or duration outside the request and wipes decoded audio", async artifactTask => {
    let decoded: Uint8Array | undefined;
    const f = fixture({ finalizer: async input => {
      decoded = input.bytes;
      return { artifact: { digest: "a".repeat(64), id: "art_01j00000000000000000000000", kind: "audio", schema_version: 1, task_id: artifactTask }, channels: 1, duration_seconds: artifactTask === TASK_ID ? 31 : 1, format: input.requested_format, sample_rate: 24000 };
    } });
    await expect(f.adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID", retryable: false } });
    expect(f.requests).toHaveLength(1); expect(f.finalize).toHaveBeenCalledOnce();
    expect(decoded).toEqual(new Uint8Array(AUDIO.length));
  });

  it("rejects ordinary Ark identities and endpoint drift before dispatch", () => {
    const f = fixture(), p = profile(), clock = { now: () => 0, setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) }, deps = { clock, concurrency: new ProviderConcurrencyRegistry(clock), http: { request: vi.fn() }, finalizer: { finalize: f.finalize }, snapshot_id: `provider_snapshot_${"a".repeat(64)}` };
    expect(() => new ArkAgentPlanSpeechAdapter({ ...p, provider_id: "volcengine-ark" }, model, deps)).toThrow();
    expect(() => new ArkAgentPlanSpeechAdapter({ ...p, config: { base_path: "/api/v3" } }, model, deps)).toThrow();
    expect(() => new ArkAgentPlanSpeechAdapter({ ...p, endpoint: { kind:"https",proxy:null,origin: "https://evil.example" } }, model, deps)).toThrow();
  });

  it.each([401, 403, 429, 503])("does not automatically repeat rejected paid submission HTTP %s", async status => {
    const f = fixture({ status, body: "private provider reply" });
    await expect(f.adapter.synthesize(request(), new AbortController().signal)).rejects.toMatchObject({ failure: { retryable: false } });
    expect(f.requests).toHaveLength(1); expect(f.finalize).not.toHaveBeenCalled();
  });

  it("cancels before or during HTTP without publication or a repeated submission", async () => {
    const before = fixture(), cancelled = new AbortController(); cancelled.abort();
    await expect(before.adapter.synthesize(request(), cancelled.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(before.requests).toEqual([]);
    const started = Promise.withResolvers<void>(), controller = new AbortController();
    const f = fixture({ send: async () => { started.resolve(); return new Promise(() => undefined); } });
    const pending = f.adapter.synthesize(request(), controller.signal); await started.promise; controller.abort();
    await expect(pending).rejects.toMatchObject({ failure: { code: "CANCELLED", retryable: false } });
    expect(f.requests).toHaveLength(1); expect(f.finalize).not.toHaveBeenCalled();
  });

  it("does not invoke HTTP when cancellation wins before its queued microtask dispatch", async () => {
    const f = fixture(), controller = new AbortController();
    const pending = f.adapter.synthesize(request(), controller.signal).catch(error => error);
    controller.abort();
    expect(await pending).toMatchObject({ failure: { code: "CANCELLED" } });
    expect(f.requests).toEqual([]); expect(f.finalize).not.toHaveBeenCalled();
  });

  it("times out a submitted response without retrying or publishing late audio", async () => {
    vi.useFakeTimers();
    const started = Promise.withResolvers<void>(), response = Promise.withResolvers<ProviderHttpResponse>();
    const f = fixture({ send: async () => { started.resolve(); return response.promise; } });
    const pending = f.adapter.synthesize(request(), new AbortController().signal).catch(error => error); await started.promise;
    await vi.advanceTimersByTimeAsync(profile().limits.total_timeout_ms);
    expect(await pending).toMatchObject({ failure: { code: "TIMEOUT", retryable: false } });
    response.resolve({ status: 200, headers: {}, body: encode(success()) }); await Promise.resolve();
    expect(f.requests).toHaveLength(1); expect(f.finalize).not.toHaveBeenCalled();
  });
});
