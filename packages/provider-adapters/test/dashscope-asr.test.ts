import { describe, expect, it, vi } from "vitest";
import {
  audioTranscriptionRequestSchema,
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
} from "@onepix/model-ports";
import { ProviderConcurrencyRegistry } from "../src/core/semaphore.js";
import { createProfileFromTemplate } from "../src/catalog/profile-template.js";
import { DashScopeAsrAdapter } from "../src/dashscope/asr-adapter.js";
import { dashScopeAsrModels } from "../src/dashscope/catalog.js";
import type { DirectMediaResourceResolver } from "../src/direct-media/index.js";
import { createProviderMediaHttpBoundary } from "../src/node/utility-media-http-boundary.js";
import type { ProviderMediaHttpRequest } from "../src/node/media-http-transport.js";
import { ProviderEndpointPolicy } from "../src/node/index.js";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";

const beijing = "https://ws-alpha.cn-beijing.maas.aliyuncs.com";
const singapore = "https://ws-alpha.ap-southeast-1.maas.aliyuncs.com";
const virginia = "https://ws-alpha.us-east-1.maas.aliyuncs.com";
const qwen31 = "qwen-audio-3.1-asr-flash";
const qwen30 = "qwen-audio-3.0-asr-flash";
const fun = "fun-asr-flash-2026-06-15";
const qwen3 = "qwen3-asr-flash";
const task_id = "task_01j80000000000000000000000" as const;
const profile_id = "provider_profile_01j80000000000000000000000" as const;
const clock = { now: () => 10, setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
const sentence = {
  begin_time: 0, end_time: 900, channel_id: 0, sentence_end: true, sentence_id: 1, text: "你好。",
  words: [{ begin_time: 0, end_time: 900, text: "你好", punctuation: "。", fixed: true, speaker_id: null }],
};
const final = { output: { sentence, text: sentence.text }, request_id: "workspace-request" };
const usage = { input_tokens: 9, output_tokens: 3, total_tokens: 12 };
const audio = { id: "res_01j80000000000000000000000", task_id, digest: "a".repeat(64), schema_version: 1 };
const signal = new AbortController().signal;

function fixture(id = qwen31, {
  origin = beijing, status = 200, body = final as unknown, size = 4, content_type = "audio/mpeg",
} = {}) {
  const base = createProfileFromTemplate({ profile_id, alias: "Bailian", template_id: "dashscope-media" });
  const model = dashScopeAsrModels.find(row => row.model_id === id)!;
  const profile = safeProviderProfileV4Schema.parse({ ...base,
    credential_ref: "credential_01j80000000000000000000000", enabled: true,
    endpoint: { ...base.endpoint, origin }, models: [model],
  });
  const http = { request: vi.fn(async (_input: ProviderMediaHttpRequest) => ({
    status, body: new TextEncoder().encode(JSON.stringify(body)), headers: {},
  })) };
  const open = vi.fn(async function* () { yield Uint8Array.of(1, 2, 3, 4); });
  const resolve = vi.fn<DirectMediaResourceResolver["resolve"]>(async () => ({
    content_type, filename: "local.mp3", size,
    grant: createProviderMediaHttpBoundary().grantIssuer.issue({
      byte_length: size, content_type, filename: "local.mp3", kind: "audio", open,
    }),
  }));
  const dependencies = {
    clock, concurrency: new ProviderConcurrencyRegistry(clock), http, resources: { resolve },
    snapshot_id: ("provider_snapshot_" + "8".repeat(64)) as ProviderSnapshotId,
  };
  const adapter = new DashScopeAsrAdapter(profile, model, dependencies);
  const request = audioTranscriptionRequestSchema.parse({
    audio, task_id, selection: { profile_id, provider_id: "dashscope", model_id: id },
    language_hints: [], correlation_id: "correlation_01j80000000000000000000000",
  });
  return { adapter, request, http, resolve, open, profile, model, dependencies };
}

describe("Bailian synchronous speech recognition", () => {
  it.each([
    ["audio/mpeg", "mp3"], ["audio/ogg", "ogg"], ["audio/wav", "wav"], ["audio/x-wav", "wav"],
    ["audio/webm", "webm"], ["audio/aac", "aac"], ["audio/mp4", "m4a"], ["audio/flac", "flac"],
  ])("passes %s through the authenticated media HTTP boundary", async (content_type, format) => {
    const { profile, model, dependencies, request } = fixture(qwen31, { content_type });
    const calls: string[] = [];
    const http = createProviderMediaHttpBoundary().createTransport(withProviderHttpTransportRequestExecutor({
      clock,
      endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }),
      credentialResolver: { resolve: async () => ({ use: async consume => consume(new TextEncoder().encode("fixture")) }) },
    }, async (url, options) => {
      calls.push(String(url));
      expect(options?.headers).toMatchObject({ authorization: "Bearer fixture", "x-dashscope-sse": "disable" });
      const body = JSON.parse(new TextDecoder().decode(options?.body as Uint8Array));
      expect(body.input.messages[0].content[0].input_audio.data).toEqual("data:" + content_type + ";base64,AQIDBA==");
      expect(body.parameters).toEqual({ format });
      return {
        body: (async function* () { yield new TextEncoder().encode(JSON.stringify(final)); })(),
        statusCode: 200, headers: {},
      } as never;
    }));
    const adapter = new DashScopeAsrAdapter(profile, model, { ...dependencies, http });
    await expect(adapter.transcribe(request, signal)).resolves.toMatchObject({ transcript: sentence.text });
    expect(calls).toEqual([beijing + "/api/v1/services/aigc/multimodal-generation/generation"]);
  });

  it.each([qwen31, qwen30, fun])("submits task-owned audio with context to %s", async id => {
    const { adapter, request, http, resolve } = fixture(id, { origin: singapore });
    await expect(adapter.transcribe({ ...request, language_hints: ["zh-CN"], prompt: "一素" }, signal))
      .resolves.toEqual({ transcript: sentence.text, diagnostics: [], adapter: { id: "dashscope-media", version: "1.0.0" } });
    expect(resolve.mock.calls[0]![0]).toEqual({ expected_kind: "audio", task_id, resource: audio });
    expect(http.request).toHaveBeenCalledOnce();
    expect(http.request.mock.calls[0]![0]).toMatchObject({
      method: "POST", origin: singapore, path: "/api/v1/services/aigc/multimodal-generation/generation",
      operation: "non-idempotent-submit", redirectPolicy: "reject", headers: { "x-dashscope-sse": "disable" },
      credential: { placements: [{ kind: "bearer" }], purpose: { profile_id, provider_id: "dashscope" } },
      json: { model: id, input: { messages: [
        { role: "user", content: [{ type: "input_text", text: "一素" }] },
        { role: "user", content: [{ type: "input_audio", input_audio: { data: "data:audio/mpeg;base64,AQIDBA==" } }] },
      ] }, parameters: { language_hints: ["zh"], format: "mp3" } },
    });
  });

  it("keeps the accumulated transcript when the final sentence contains only its suffix", async () => {
    const text = "前文。你好。";
    const { adapter, request } = fixture(qwen31, { body: { ...final, model: "asr-version", usage: { ...usage, duration: 1 },
      output: { text, sentence: { ...sentence, sentence_id: 2 } } } });
    await expect(adapter.transcribe({ ...request, language_hints: ["tr", "en", "zh", "ja"] }, signal)).resolves
      .toMatchObject({ transcript: text, reported_model_id: "asr-version", usage });
  });

  it("uses Qwen3 audio and asr_options with a system context, and accepts untimed text", async () => {
    const { adapter, request, http } = fixture(qwen3, { origin: virginia, body: {
      request_id: "legacy", output: { choices: [{ finish_reason: "stop", message: {
        annotations: [{ language: "zh", type: "audio_info", emotion: "neutral" }],
        content: [{ text: "一素" }], role: "assistant",
      } }] }, usage: { seconds: 1, output_tokens_details: { text_tokens: 1 } },
    } });
    await expect(adapter.transcribe({ ...request, language_hints: ["yue"], prompt: "粤语" }, signal))
      .resolves.toEqual({ transcript: "一素", diagnostics: [], adapter: { id: "dashscope-media", version: "1.0.0" } });
    expect(http.request.mock.calls[0]![0].json).toEqual({
      model: qwen3, input: { messages: [
        { role: "system", content: [{ text: "粤语" }] },
        { role: "user", content: [{ audio: "data:audio/mpeg;base64,AQIDBA==" }] },
      ] }, parameters: { asr_options: { language: "yue" } },
    });
  });

  it.each([qwen30, qwen31, fun])("rejects unsupported regions for %s", id => {
    expect(() => fixture(id, { origin: virginia })).toThrow();
  });

  it("keeps Token Plan, spoofed domains, profile drift and model drift outside the adapter", async () => {
    for (const origin of ["https://token-plan.cn-beijing.maas.aliyuncs.com", beijing + ".example.org"]) {
      expect(() => fixture(qwen30, { origin })).toThrow();
    }
    const { profile, adapter, request, model, dependencies, resolve } = fixture();
    expect(() => new DashScopeAsrAdapter(profile, { ...model, verified: false }, dependencies)).toThrow();
    for (const selection of [{ ...request.selection, provider_id: "aliyun-token-plan" }, { ...request.selection, model_id: fun }]) {
      await expect(adapter.transcribe({ ...request, selection }, signal)).rejects
        .toMatchObject({ failure: { code: "CAPABILITY_UNAVAILABLE" } });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    [qwen31, ["zh", "en", "ja", "ko", "de"], ""], [qwen30, ["tr"], ""],
    [fun, ["zh", "en"], ""], [qwen31, [], "A".repeat(401)],
  ] as const)("validates the language and context limits for %s before reading audio", async (id, languages, prompt) => {
    const { adapter, request, resolve } = fixture(id);
    await expect(adapter.transcribe({ ...request, language_hints: [...languages], ...(prompt && { prompt }) }, signal))
      .rejects.toMatchObject({ failure: { phase: "configure" } });
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([[qwen3, 7.5], [qwen31, 16]] as const)("bounds the local audio for %s before opening it", async (id, mib) => {
    const { adapter, request, open, http } = fixture(id, { size: mib * 1024 * 1024 + 1 });
    await expect(adapter.transcribe(request, signal)).rejects.toMatchObject({ failure: { code: "CONFIG_INVALID" } });
    expect(open).not.toHaveBeenCalled();
    expect(http.request).not.toHaveBeenCalled();
  });

  it.each([
    { ...final, output: { ...final.output, text: "冲突" } },
    { ...final, output: { ...final.output, sentence: { ...sentence, sentence_end: false } } },
    { ...final, output: { ...final.output, sentence: { ...sentence, begin_time: 1500 } } },
    { ...final, usage: { ...usage, total_tokens: 0 } },
    { ...final, code: "error" },
  ])("rejects incomplete or contradictory final results", async body => {
    const { adapter, request } = fixture(qwen31, { body });
    await expect(adapter.transcribe(request, signal)).rejects.toMatchObject({ failure: { code: "OUTPUT_INVALID" } });
  });

  it("does not retry a billable submission on an upstream error", async () => {
    const { adapter, request, http } = fixture(qwen31, { status: 503 });
    await expect(adapter.transcribe(request, signal)).rejects.toMatchObject({ failure: { code: "UPSTREAM_UNAVAILABLE" } });
    expect(http.request).toHaveBeenCalledOnce();
  });
});
