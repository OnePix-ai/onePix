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
import { buildFlashAsrRequest, sentenceSchema } from "../dashscope/asr-codec.js";
export { asrFormatForContentType as tokenPlanAsrFormatForContentType } from "../dashscope/asr-codec.js";

const MAX_TOKEN_PLAN_ASR_CONTEXT_CHARACTERS = 400;
const MAX_TOKEN_PLAN_ASR_LANGUAGE_HINTS = 4;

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

export function validateTokenPlanAsrContext(request: AudioTranscriptionRequest): void {
  if (
    request.language_hints.length > MAX_TOKEN_PLAN_ASR_LANGUAGE_HINTS ||
    (request.prompt !== undefined &&
      request.prompt.length > MAX_TOKEN_PLAN_ASR_CONTEXT_CHARACTERS)
  ) throw new TypeError("Token Plan ASR request is invalid");
}

export function buildTokenPlanAsrRequest(
  request: AudioTranscriptionRequest,
  dataUrl: string,
  contentType: string,
): StrictJsonRecord {
  validateTokenPlanAsrContext(request);
  return buildFlashAsrRequest(request, dataUrl, contentType);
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
