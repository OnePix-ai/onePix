import { videoGenerationMediaUrlSchema } from "@onepix/domain";
import { isCanonicalBase64 } from "../core/base64.js";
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
  .refine(isCanonicalBase64, "Expected canonical Base64");

const imageDataUrlSchema = z.string()
  .max(MAX_PROVIDER_JSON_BYTES)
  .regex(/^data:image\/(?:gif|jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u);

export const seedreamImageSizes = Object.freeze([
  Object.freeze({ width: 1920, height: 1080 }),
  Object.freeze({ width: 1080, height: 1920 }),
  Object.freeze({ width: 2048, height: 2048 }),
]);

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
  size: z.enum(seedreamImageSizes.map(({ width, height }) => `${width}x${height}`)),
  stream: z.literal(false),
  watermark: z.boolean(),
}).strict();

export const seedreamImageResponseSchema = z.object({
  model: z.unknown().optional(),
  error: z.null().optional(),
  refusal: z.null().optional(),
  data: z.array(z.object({
    b64_json: strictBase64Schema,
    url: z.never().optional(),
    text: z.never().optional(),
    refusal: z.null().optional(),
    error: z.null().optional(),
  })).length(1),
});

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

export const seedanceMediaUrlSchema = videoGenerationMediaUrlSchema.refine(value => value.startsWith("https://"));

const seedanceFirstFrameContentSchema = z.object({
  image_url: z.object({ url: z.union([imageDataUrlSchema, seedanceMediaUrlSchema]) }).strict(),
  role: z.literal("first_frame"),
  type: z.literal("image_url"),
}).strict();

export const seedanceVideoRequestSchema = z.object({
  content: z.union([
    z.tuple([seedanceTextContentSchema]),
    z.tuple([seedanceTextContentSchema, seedanceFirstFrameContentSchema]),
    z.tuple([seedanceTextContentSchema]).rest(z.object({
      type: z.literal("video_url"), role: z.literal("reference_video"),
      video_url: z.object({ url: seedanceMediaUrlSchema }).strict(),
    }).strict()).refine(parts => parts.length >= 2 && parts.length <= 4),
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
  error: z.null().optional(),
});

// Only fields used to identify the job, its state and the deliverable are authoritative.
const seedanceJob = z.object({
  id: z.string().min(1).max(512),
  model: z.unknown().optional(),
});
export const seedanceVideoPollResponseSchema = z.union([
  seedanceJob.extend({
    status: z.literal("succeeded"),
    error: z.null().optional(),
    content: z.object({ video_url: z.string().min(1).max(8_192).nullish() }).nullish(),
  }),
  seedanceJob.extend({ status: z.string().min(1).max(256).refine(status => status !== "succeeded") }),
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
