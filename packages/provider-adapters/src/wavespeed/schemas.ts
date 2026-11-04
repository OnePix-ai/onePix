import { z } from "zod";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";
export { parseSeedanceProviderJson as parseWaveSpeedProviderJson } from "../volcengine-ark/schemas.js";
export const WAVE_SPEED_MODEL_IDS = ["wavespeed-ai/longcat-avatar-1.5/multi", "wavespeed-ai/infinitetalk/multi"] as const;
const validators = WAVE_SPEED_MODEL_IDS.map((_, i) => createDirectMediaParameterValidator({
  // Local full-track validation metadata, never sent to the model endpoint.
  duration_seconds: {
    kind: "integer",
    minimum: 1,
    maximum: i === 0 ? 64 : 120,
    required: true
  },
  order: {
    kind: "enum",
    values: ["meanwhile"],
    default: "meanwhile"
  },
  resolution: {
    kind: "enum",
    values: ["480p", "720p"],
    default: "480p"
  },
  seed: {
    kind: "integer",
    minimum: Number.MIN_SAFE_INTEGER,
    maximum: Number.MAX_SAFE_INTEGER
  }
}));
export function waveSpeedParameterValidator(modelId: string) {
  const index = WAVE_SPEED_MODEL_IDS.findIndex(id => id === modelId);
  if (index < 0) throw new TypeError("WaveSpeed model is invalid");
  return validators[index]!;
}
const opaqueId = z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
const task = z.object({
  id: opaqueId,
  model: z.enum(WAVE_SPEED_MODEL_IDS),
  status: z.string().min(1).max(256),
  code: z.number().int().optional(),
  outputs: z.array(z.unknown()).max(16).optional(),
  error: z.string().max(20_000).nullable().optional(),
  urls: z.object({
    get: z.string().max(8_192)
  }).strict().optional(),
  created_at: z.string().max(128).optional(),
  timings: z.object({
    inference: z.number().finite().nonnegative().optional()
  }).strict().optional()
}).strict();
export const waveSpeedPollResponseSchema = z.object({
  code: z.literal(200),
  message: z.string().max(20_000).optional(),
  data: task
}).strict();
export const waveSpeedAcceptedResponseSchema = waveSpeedPollResponseSchema;
export const waveSpeedBalanceResponseSchema = z.object({
  code: z.literal(200),
  message: z.string().max(20_000).optional(),
  data: z.object({
    balance: z.number().finite().nonnegative()
  }).strict()
}).strict();
export const waveSpeedUploadResponseSchema = z.object({
  code: z.literal(200),
  message: z.string().max(20_000).optional(),
  data: z.object({
    type: z.enum(["image", "audio", "video"]),
    download_url: z.string().min(1).max(16_384),
    filename: z.string().min(1).max(1_024),
    size: z.number().int().positive().max(209_715_200),
    upload: z.object({
      method: z.literal("PUT"),
      url: z.string().min(1).max(16_384),
      headers: z.record(z.string(), z.string().max(8_192)),
      expires_at: z.iso.datetime({
        offset: true
      })
    }).strict()
  }).strict()
}).strict();
