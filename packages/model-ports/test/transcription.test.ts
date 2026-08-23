import { describe, expect, it } from "vitest";

import {
  audioTranscriptionRequestSchema,
  audioTranscriptionResultSchema,
  type AudioTranscriptionPort,
} from "../src/index.js";

const TASK_ID = "task_01ja0000000000000000000000" as const;
const request = {
  audio: {
    digest: "a".repeat(64),
    id: "res_01ja0000000000000000000000",
    schema_version: 1,
    task_id: TASK_ID,
  },
  correlation_id: "correlation_01ja0000000000000000000000",
  language_hints: ["zh-CN", "en-US"],
  prompt: "Product name: onePix.",
  selection: {
    model_id: "qwen-audio-3.0-asr-flash",
    profile_id: "provider_profile_01ja0000000000000000000000",
    provider_id: "aliyun-token-plan",
  },
  task_id: TASK_ID,
} as const;

describe("Audio transcription contracts", () => {
  it("parses one strict task-owned audio request", () => {
    expect(audioTranscriptionRequestSchema.parse(request)).toEqual(request);
    expect(audioTranscriptionRequestSchema.safeParse({ ...request, extra: true }).success)
      .toBe(false);
  });

  it("rejects ownership, hint, and prompt drift", () => {
    const cases = [
      {
        ...request,
        audio: { ...request.audio, task_id: "task_01ja0000000000000000000001" },
      },
      { ...request, language_hints: ["zh-CN", "zh-CN"] },
      { ...request, language_hints: Array.from({ length: 17 }, () => "zh-CN") },
      { ...request, language_hints: ["not a language hint with spaces"] },
      { ...request, prompt: "p".repeat(10_001) },
    ];
    for (const candidate of cases) {
      expect(audioTranscriptionRequestSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("parses a strict bounded transcript with optional usage", () => {
    expect(audioTranscriptionResultSchema.parse({
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      transcript: "你好，onePix。",
      usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
    })).toMatchObject({ transcript: "你好，onePix。" });
  });

  it("rejects empty, oversized, unknown, and inconsistent results", () => {
    const base = {
      adapter: { id: "aliyun-token-plan", version: "1.0.0" },
      diagnostics: [],
      transcript: "ready",
    };
    for (const candidate of [
      { ...base, transcript: "" },
      { ...base, transcript: "t".repeat(100_001) },
      { ...base, extra: true },
      {
        ...base,
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 3 },
      },
    ]) {
      expect(audioTranscriptionResultSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("exposes a narrow abortable provider-neutral port", async () => {
    const port: AudioTranscriptionPort = {
      async transcribe(value) {
        return audioTranscriptionResultSchema.parse({
          adapter: { id: "fixture-asr", version: "1.0.0" },
          diagnostics: [],
          transcript: value.prompt ?? "transcript",
        });
      },
    };
    await expect(port.transcribe(
      audioTranscriptionRequestSchema.parse(request),
      new AbortController().signal,
    )).resolves.toMatchObject({ transcript: request.prompt });
  });
});
