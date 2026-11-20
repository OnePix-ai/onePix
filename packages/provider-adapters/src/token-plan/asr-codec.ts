import { readReportedModelId } from "../core/reported-model.js";
import { z } from "zod";

import {
  audioTranscriptionResultSchema,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
  type StrictJsonRecord,
} from "@onepix/model-ports";

import { parseBoundedProviderJson } from "../llm/response.js";
import type { ProviderHttpResponse } from "../http/contracts.js";
import type { SafeProviderProfileV4 } from "@onepix/model-ports";

const MAX_TOKEN_PLAN_ASR_CONTEXT_CHARACTERS = 400;
const MAX_TOKEN_PLAN_ASR_LANGUAGE_HINTS = 4;

const wordSchema = z.object({
  begin_time: z.number().int().safe().nonnegative(),
  end_time: z.number().int().safe().nonnegative(),
  fixed: z.boolean(),
  punctuation: z.string().max(32),
  speaker_id:z.union([z.string().max(128),z.number().int().safe().nonnegative(),z.null()]).optional(),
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

const sentenceSchema=z.object({
 begin_time:z.number().int().safe().nonnegative(),channel_id:z.number().int().safe().nonnegative(),end_time:z.number().int().safe().nonnegative(),
 sentence_end:z.literal(true),sentence_id:z.number().int().safe().positive(),text:z.string().min(1).max(100_000),words:z.array(wordSchema).max(100_000),
 // Speaker metadata is retained for response integrity only, never target authority.
 speaker_id:z.union([z.string().max(128),z.number().int().safe().nonnegative(),z.null()]).optional(),
}).strict().refine(value=>value.end_time>=value.begin_time,"ASR sentence time range is invalid");
export const tokenPlanAsrResponseSchema=z.object({
 output:z.object({sentence:sentenceSchema,text:z.string().min(1).max(100_000),request_id:z.string().min(1).max(256).optional()}).strict(),
 request_id:z.string().min(1).max(256), model: z.unknown().transform(readReportedModelId).optional(), usage:z.unknown().optional(),
 // Current Token Plan may mirror its output envelope at the top level.
 sentence:sentenceSchema.optional(),text:z.string().min(1).max(100_000).optional(),
}).strict().superRefine((value,context)=>{
 if(value.output.sentence.text!==value.output.text||value.text!==undefined&&value.text!==value.output.text||value.sentence!==undefined&&JSON.stringify(value.sentence)!==JSON.stringify(value.output.sentence)||value.output.request_id!==undefined&&value.output.request_id!==value.request_id){
  context.addIssue({code:"custom",message:"ASR mirrored transcript fields must agree",path:["output","text"]});
 }
});

export function buildTokenPlanAsrRequest(
  request: AudioTranscriptionRequest,
  dataUrl: string,
  contentType: string,
): StrictJsonRecord {
  if (
    request.language_hints.length > MAX_TOKEN_PLAN_ASR_LANGUAGE_HINTS ||
    (request.prompt !== undefined &&
      request.prompt.length > MAX_TOKEN_PLAN_ASR_CONTEXT_CHARACTERS)
  ) throw new TypeError("Token Plan ASR request is invalid");
  const format = tokenPlanAsrFormatForContentType(contentType);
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

export function parseTokenPlanAsrResponse(
  profile: SafeProviderProfileV4,
  response: ProviderHttpResponse,
): AudioTranscriptionResult {
  const parsed = tokenPlanAsrResponseSchema.parse(
    parseBoundedProviderJson(response.body),
  );
  return audioTranscriptionResultSchema.parse({
    adapter: profile.adapter,
    diagnostics: [],
    transcript: parsed.output.text,
    ...(parsed.model ? { reported_model_id: parsed.model } : {}),
  });
}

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

export function tokenPlanAsrFormatForContentType(contentType: string): string {
  const format = formats[contentType as keyof typeof formats];
  if (format === undefined) throw new TypeError("Token Plan ASR content type is invalid");
  return format;
}
