import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const MAX_PROVIDER_JSON_BYTES = 64 * 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;
const MODEL_ID = "doubao-seedream-5-0-260128";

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
