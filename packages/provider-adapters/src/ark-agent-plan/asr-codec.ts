import { z } from "zod";

const utterance = z.object({
  text: z.string().min(1).max(100_000),
  start_time: z.number().int().safe().nonnegative(),
  end_time: z.number().int().safe().nonnegative(),
  definite: z.literal(true),
});
const result = z.object({
  text: z.string().min(1).max(100_000),
  utterances: z.array(utterance).min(1).max(10_000).optional(),
});
const response = z.object({ result });

export interface ArkAgentPlanAsrResult {
  readonly transcript: string;
  readonly utterances: readonly { readonly text: string; readonly start_ms: number; readonly end_ms: number }[];
}

export function parseArkAgentPlanAsrResult(value: unknown): ArkAgentPlanAsrResult {
  const parsed = response.parse(value).result;
  if (parsed.text.trim().length === 0) throw new TypeError("ASR transcript is empty");
  let previousEnd = 0;
  for (const item of parsed.utterances ?? []) {
    if (item.end_time < item.start_time || item.start_time < previousEnd) throw new TypeError("ASR time range is invalid");
    previousEnd = item.end_time;
  }
  if (parsed.utterances !== undefined && parsed.utterances.map(item => item.text).join("").replace(/\s/gu, "") !== parsed.text.replace(/\s/gu, "")) {
    throw new TypeError("ASR final transcript fields disagree");
  }
  return Object.freeze({
    transcript: parsed.text,
    utterances: Object.freeze((parsed.utterances ?? []).map(item => Object.freeze({ text: item.text, start_ms: item.start_time, end_ms: item.end_time }))),
  });
}

const languages = new Set(["zh-CN", "en-US", "ja-JP", "id-ID", "es-MX", "pt-BR", "de-DE", "fr-FR", "ko-KR", "fil-PH", "ms-MY", "th-TH", "ar-SA", "it-IT", "bn-BD", "el-GR", "nl-NL", "ru-RU", "tr-TR", "vi-VN", "pl-PL", "ro-RO", "ne-NP", "uk-UA", "yue-CN"]);
export function arkAgentPlanAsrLanguage(hints: readonly string[]): string | undefined {
  if (hints.length === 0) return undefined;
  if (hints.length !== 1) throw new TypeError("ASR requires one language hint");
  const hint = hints[0]!;
  const match = hint.toLowerCase() === "zh" ? "zh-CN" : hint.toLowerCase() === "en" ? "en-US" : [...languages].find(value => value.toLowerCase() === hint.toLowerCase());
  if (match === undefined) throw new TypeError("ASR language hint is unsupported");
  return match;
}
