import {
  audioTranscriptionResultSchema,
  bailianTranscriptionInput,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";
import { z } from "zod";
import { readReportedModelId } from "../core/reported-model.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import { parseBoundedProviderJson } from "../llm/response.js";

const formats = {
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "audio/x-wav": "wav",
} as const;

export function asrFormatForContentType(contentType: string): string {
  if (!Object.hasOwn(formats, contentType)) throw new TypeError("ASR content type is invalid");
  return formats[contentType as keyof typeof formats];
}

export function buildFlashAsrRequest(
  request: AudioTranscriptionRequest,
  dataUrl: string,
  contentType: string,
): StrictJsonRecord {
  const format = asrFormatForContentType(contentType);
  return {
    input: {
      messages: [
        ...(request.prompt === undefined
          ? []
          : [{
              content: [{ text: request.prompt, type: "input_text" }],
              role: "user",
            }]),
        {
          content: [{
            input_audio: { data: dataUrl },
            type: "input_audio",
          }],
          role: "user",
        },
      ],
    },
    model: request.selection.model_id,
    parameters: {
      format,
      ...(request.language_hints.length === 0
        ? {}
        : { language_hints: request.language_hints }),
    },
  };
}

const flashLanguages = new Set("zh en ja ko vi th id ms tl hi ar fr de es pt ru it nl sv da fi no el pl cs hu ro bg hr sk".split(" "));
const qwen31Languages = new Set([...flashLanguages,
  ..."tr fa mr ml ne ky az ka hy sl sq et lv lt ca eu gl or dv as kmr tig fy ba be tt ia mhr tok".split(" "),
]);
const qwen3Languages = new Set("zh yue en ja de ko ru fr pt ar it es hi id th tr uk vi cs da fil fi is ms no pl sv".split(" "));

function languages({ language_hints, selection: { model_id } }: AudioTranscriptionRequest): string[] {
  const supported = model_id === "qwen3-asr-flash" ? qwen3Languages
    : model_id === "qwen-audio-3.1-asr-flash" ? qwen31Languages : flashLanguages;
  const codes = language_hints.map(hint => hint.split("-")[0]!.toLowerCase());
  if (codes.some(code => !supported.has(code))) throw new TypeError("Unsupported transcription language");
  return [...new Set(codes)];
}

export function buildDashScopeAsrRequest(
  request: AudioTranscriptionRequest,
  dataUrl: string,
  contentType: string,
): StrictJsonRecord {
  const model = request.selection.model_id;
  const hints = languages(request);
  if (!bailianTranscriptionInput(model).mediaTypes.includes(contentType)) throw new TypeError("Unsupported transcription audio format");
  if (model === "qwen3-asr-flash") {
    // For multilingual recordings Qwen3 requires language auto-detection.
    return {
      model,
      input: { messages: [
        ...(request.prompt ? [{ role: "system", content: [{ text: request.prompt }] }] : []),
        { role: "user", content: [{ audio: dataUrl }] },
      ] },
      parameters: hints.length === 1 ? { asr_options: { language: hints[0]! } } : {},
    };
  }
  if (hints.length > (model === "fun-asr-flash-2026-06-15" ? 1 : 4) ||
      (request.prompt && Array.from(request.prompt).length > 400)) {
    throw new TypeError("Invalid transcription context");
  }
  return buildFlashAsrRequest({ ...request, language_hints: hints }, dataUrl, contentType);
}

const text = z.string().min(1).max(100_000).refine(value => value.trim().length > 0);
const tokens = z.number().int().safe().nonnegative();
const metadata = {
  request_id: z.string().min(1).max(256),
  model: z.unknown().transform(readReportedModelId).optional(),
  usage: z.object({
    input_tokens: tokens.optional(), output_tokens: tokens.optional(), total_tokens: tokens.optional(),
  }).optional(),
};

const milliseconds = z.number().int().safe().nonnegative();
const speakerId = z.union([z.string().max(128), z.number().int().safe().nonnegative(), z.null()]).optional();
const wordSchema = z.object({
  begin_time: milliseconds,
  end_time: milliseconds,
  fixed: z.boolean(),
  punctuation: z.string().max(32),
  speaker_id: speakerId,
  text: z.string().max(4_096),
}).strict().superRefine((word, context) => {
  if (word.end_time < word.begin_time) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "ASR word time range is invalid",
      path: ["end_time"],
    });
  }
});

export const sentenceSchema = z.object({
  begin_time: milliseconds,
  channel_id: z.number().int().safe().nonnegative(),
  end_time: milliseconds,
  sentence_end: z.literal(true),
  sentence_id: z.number().int().safe().positive(),
  text: z.string().min(1).max(100_000),
  words: z.array(wordSchema).max(100_000),
  // Speaker metadata is retained for response integrity only, never target authority.
  speaker_id: speakerId,
}).strict().refine(value => value.end_time >= value.begin_time, "ASR sentence time range is invalid");

const flashResponse = z.object({
  ...metadata,
  output: z.object({ sentence: sentenceSchema, text }).strict(),
}).strict().refine(({ output }) =>
  // output.text is cumulative, while sentence contains the last completed utterance.
  output.sentence.sentence_id === 1
    ? output.text === output.sentence.text
    : output.text.endsWith(output.sentence.text),
);

const qwen3Response = z.object({
  ...metadata,
  output: z.object({
    choices: z.array(z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        role: z.literal("assistant"),
        annotations: z.array(z.object({ type: z.literal("audio_info") })).optional(),
        content: z.array(z.object({ text }).strict()).length(1),
      }).strict(),
    }).strict()).length(1),
  }).strict(),
}).strict();

export function parseDashScopeAsrResponse(
  profile: SafeProviderProfileV4,
  response: ProviderHttpResponse,
  model: string,
): AudioTranscriptionResult {
  const body = parseBoundedProviderJson(response.body);
  const parsed = model === "qwen3-asr-flash" ? qwen3Response.parse(body) : flashResponse.parse(body);
  const transcript = "choices" in parsed.output ? parsed.output.choices[0]!.message.content[0]!.text : parsed.output.text;
  const { input_tokens, output_tokens, total_tokens } = parsed.usage ?? {};
  return audioTranscriptionResultSchema.parse({
    adapter: profile.adapter,
    diagnostics: [],
    transcript,
    ...(parsed.model && { reported_model_id: parsed.model }),
    ...(input_tokens !== undefined && output_tokens !== undefined && {
      usage: { input_tokens, output_tokens, total_tokens: total_tokens ?? input_tokens + output_tokens },
    }),
  });
}
