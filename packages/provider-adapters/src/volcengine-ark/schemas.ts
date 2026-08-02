import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const MAX_PROVIDER_JSON_BYTES = 64 * 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;
const MODEL_ID = "doubao-seedream-5-0-260128";
const SEEDANCE_MODEL_ID = "doubao-seedance-2-0-260128";

const strictBase64Schema = z.string()
  .min(4)
  .max(MAX_PROVIDER_JSON_BYTES)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u)
  .refine(hasCanonicalBase64PadBits, "Expected canonical Base64 padding");

const imageDataUrlSchema = z.string()
  .max(MAX_PROVIDER_JSON_BYTES)
  .regex(/^data:image\/(?:gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u);

const usageCountSchema = z.number().int().safe().nonnegative();
const seedreamImageUsageSchema = z.object({
  generated_images: usageCountSchema,
  output_tokens: usageCountSchema,
  total_tokens: usageCountSchema,
}).strict();

export const seedreamImageParameterValidator = createDirectMediaParameterValidator({
  guidance_scale: { kind: "number", minimum: 1, maximum: 10 },
  seed: { kind: "integer", minimum: -2_147_483_648, maximum: 2_147_483_647 },
  watermark: { default: false, kind: "boolean" },
});

export const seedreamImageRequestSchema = z.object({
  guidance_scale: z.number().finite().min(1).max(10).optional(),
  image: z.array(imageDataUrlSchema).max(6),
  model: z.literal(MODEL_ID),
  prompt: z.string().min(1).max(20_000),
  response_format: z.literal("b64_json"),
  seed: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
  sequential_image_generation: z.literal("disabled"),
  size: z.enum(["1920x1080", "1080x1920", "2048x2048"]),
  stream: z.literal(false),
  watermark: z.boolean(),
}).strict();

export const seedreamImageResponseSchema = z.object({
  created: z.number().int().safe().nonnegative(),
  data: z.array(z.object({
    b64_json: strictBase64Schema,
    size: z.string().regex(/^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/u).optional(),
  }).strict()).length(1),
  model: z.literal(MODEL_ID),
  usage: seedreamImageUsageSchema.optional(),
}).strict();

export const seedanceVideoParameterValidator = createDirectMediaParameterValidator({
  duration: { kind: "integer", minimum: 4, maximum: 15 },
  frames: { kind: "integer", minimum: 29, maximum: 289 },
  generate_audio: { default: false, kind: "boolean" },
  ratio: { default: "adaptive", kind: "enum", values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
  resolution: { default: "720p", kind: "enum", values: ["480p", "720p"] },
  return_last_frame: { default: false, kind: "boolean" },
  seed: { kind: "integer", minimum: -1, maximum: 4_294_967_295 },
  watermark: { default: false, kind: "boolean" },
}, { exactly_one_of: ["duration", "frames"] });

const seedanceTextContentSchema = z.object({
  text: z.string().min(1).max(20_000),
  type: z.literal("text"),
}).strict();

const seedanceFirstFrameContentSchema = z.object({
  image_url: z.object({ url: imageDataUrlSchema }).strict(),
  role: z.literal("first_frame"),
  type: z.literal("image_url"),
}).strict();

export const seedanceVideoRequestSchema = z.object({
  content: z.union([
    z.tuple([seedanceTextContentSchema]),
    z.tuple([seedanceTextContentSchema, seedanceFirstFrameContentSchema]),
  ]),
  duration: z.number().int().min(4).max(15).optional(),
  frames: z.number().int().min(29).max(289).optional(),
  generate_audio: z.boolean(),
  model: z.literal(SEEDANCE_MODEL_ID),
  ratio: z.enum(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]),
  resolution: z.enum(["480p", "720p"]),
  return_last_frame: z.boolean(),
  seed: z.number().int().min(-1).max(4_294_967_295).optional(),
  watermark: z.boolean(),
}).strict().superRefine((request, context) => {
  if ((request.duration === undefined) === (request.frames === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Exactly one of duration or frames is required" });
  }
  if (request.frames !== undefined && (request.frames - 1) % 4 !== 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Frame count has invalid cadence" });
  }
});

export const seedanceVideoAcceptedResponseSchema = z.object({
  id: z.string().min(1).max(512),
}).strict();

const seedanceTaskBase = {
  created_at: z.number().int().safe().nonnegative(),
  id: z.string().min(1).max(512),
  model: z.literal(SEEDANCE_MODEL_ID),
  updated_at: z.number().int().safe().nonnegative(),
};

const seedancePendingTaskSchema = z.union([
  z.object({ ...seedanceTaskBase, status: z.literal("queued") }).strict(),
  z.object({ ...seedanceTaskBase, status: z.literal("running") }).strict(),
]);

const seedanceCancelledTaskSchema = z.object({
  ...seedanceTaskBase,
  status: z.literal("cancelled"),
}).strict();

const seedanceFailedTaskSchema = z.object({
  ...seedanceTaskBase,
  error: z.object({
    code: z.string().min(1).max(256),
    message: z.string().min(1).max(4_096),
  }).strict(),
  status: z.literal("failed"),
}).strict();

const seedanceExpiredTaskSchema = z.object({
  ...seedanceTaskBase,
  error: z.object({
    code: z.string().min(1).max(256).optional(),
    message: z.string().min(1).max(4_096),
  }).strict(),
  status: z.literal("expired"),
}).strict();

const seedanceSucceededTaskSchema = z.object({
  ...seedanceTaskBase,
  content: z.object({
    last_frame_url: z.string().min(1).max(8_192).optional(),
    video_url: z.string().min(1).max(8_192),
  }).strict(),
  duration: z.number().int().min(4).max(15).optional(),
  frames: z.number().int().min(29).max(289).optional(),
  framespersecond: z.number().int().positive().max(120).optional(),
  generate_audio: z.boolean().optional(),
  ratio: z.enum(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]).optional(),
  resolution: z.enum(["480p", "720p"]).optional(),
  seed: z.number().int().min(-1).max(4_294_967_295).optional(),
  status: z.literal("succeeded"),
  usage: z.object({
    completion_tokens: usageCountSchema,
    total_tokens: usageCountSchema,
  }).strict().optional(),
}).strict().superRefine((task, context) => {
  if (task.duration !== undefined && task.frames !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Task returned both duration and frames" });
  }
});

const seedanceKnownStatuses = new Set([
  "cancelled",
  "expired",
  "failed",
  "queued",
  "running",
  "succeeded",
]);
const seedanceUnknownTaskSchema = z.object({
  ...seedanceTaskBase,
  status: z.string().min(1).max(256).refine(
    (status) => !seedanceKnownStatuses.has(status),
    "Expected an unrecognized task status",
  ),
}).strict();

export const seedanceVideoPollResponseSchema = z.union([
  seedancePendingTaskSchema,
  seedanceCancelledTaskSchema,
  seedanceSucceededTaskSchema,
  seedanceFailedTaskSchema,
  seedanceExpiredTaskSchema,
  seedanceUnknownTaskSchema,
]);

export const seedanceVideoCancelResponseSchema = z.object({}).strict();

export function parseSeedreamProviderJson(body: Uint8Array): unknown {
  try {
    if (!(body instanceof Uint8Array) || body.byteLength > MAX_PROVIDER_JSON_BYTES) throw new TypeError();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    assertBoundedJsonDepth(text);
    parseWithoutDuplicateKeys(text, false);
    return JSON.parse(text) as unknown;
  } catch {
    throw new TypeError("Provider JSON was invalid");
  }
}

export const parseSeedanceProviderJson = parseSeedreamProviderJson;

function assertBoundedJsonDepth(text: string): void {
  let depth = 0;
  let escaped = false;
  let inString = false;
  for (const character of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") inString = true;
    else if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_PROVIDER_JSON_DEPTH) throw new TypeError();
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) throw new TypeError();
    }
  }
}

function hasCanonicalBase64PadBits(value: string): boolean {
  if (value.endsWith("==")) {
    const candidate = base64Value(value[value.length - 3]);
    return candidate !== false && (candidate & 0x0f) === 0;
  }
  if (value.endsWith("=")) {
    const candidate = base64Value(value[value.length - 2]);
    return candidate !== false && (candidate & 0x03) === 0;
  }
  return true;
}

function base64Value(value: string | undefined): number | false {
  if (value === undefined || value.length !== 1) return false;
  const code = value.charCodeAt(0);
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61 + 26;
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 52;
  if (value === "+") return 62;
  if (value === "/") return 63;
  return false;
}
