import { readReportedModelId } from "../../core/reported-model.js";
import type {
  ModelDescriptor,
  SpeechSynthesisRequest,
  StrictJsonRecord,
} from "@onepix/model-ports";
import { z } from "zod";
import {retainedTokenPlanSpeechVoiceIds} from "../../token-plan/speech-voices.js";

const dashScopeTtsAudioUrlSchema = z.string().min(1).max(65_536).transform((value, context) => {
  try {
    const url = new URL(value);
    if (
      url.username !== "" ||
      url.password !== "" ||
      !(
        (url.protocol === "http:" && url.port === "") ||
        (url.protocol === "https:" && (url.port === "" || url.port === "443"))
      )
    ) {
      throw new TypeError("invalid URL authority");
    }
    return url.protocol === "http:"
      ? value.replace(/^http:/iu, "https:")
      : value;
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "DashScope TTS audio URL is invalid",
    });
    return z.NEVER;
  }
});

export const dashScopeTokenPlanTtsResponseSchema = z.object({
  model: z.unknown().transform(readReportedModelId).optional(),
  output: z.object({
    audio: z.object({
      url: dashScopeTtsAudioUrlSchema,
    }).passthrough(),
  }).passthrough(),
}).passthrough();

export const dashScopeTtsResponseSchema = dashScopeTokenPlanTtsResponseSchema.extend({
  code: z.literal("").nullish(),
  error: z.null().optional(),
  output: dashScopeTokenPlanTtsResponseSchema.shape.output.extend({
    finish_reason: z.literal("stop").optional(),
  }),
});

export function buildDashScopeTokenPlanTtsPayload(
  model: ModelDescriptor,
  request: SpeechSynthesisRequest,
): StrictJsonRecord {
  if (
    !model.capabilities.includes("speech") ||
    request.format !== "mp3" ||
    !retainedTokenPlanSpeechVoiceIds(model).includes(request.voice) ||
    request.speed !== 1 ||
    request.reference_audio !== undefined
  ) {
    throw new TypeError("Token Plan TTS request is invalid");
  }
  return Object.freeze({
    model: model.model_id,
    input: Object.freeze({
      text: request.text,
      voice: request.voice,
      format: "mp3",
      sample_rate: 24_000,
    }),
  });
}
