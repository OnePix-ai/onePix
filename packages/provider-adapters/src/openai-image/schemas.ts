import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const MAX_PROVIDER_JSON_BYTES = 64 * 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;
const MAX_BASE64_CHARACTERS = MAX_PROVIDER_JSON_BYTES;

const strictBase64Schema = z.string()
  .min(4)
  .max(MAX_BASE64_CHARACTERS)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u)
  .refine(hasCanonicalBase64PadBits, "Expected canonical Base64 padding");

const tokenCountSchema = z.number().int().safe().nonnegative();

const tokenDetailsSchema = z.object({
  image_tokens: tokenCountSchema,
  text_tokens: tokenCountSchema,
}).strict();

const imageUsageSchema = z.object({
  input_tokens: tokenCountSchema,
  input_tokens_details: tokenDetailsSchema,
  output_tokens: tokenCountSchema,
  output_tokens_details: tokenDetailsSchema.optional(),
  total_tokens: tokenCountSchema,
}).strict();

export const openAiImageParameterValidator = createDirectMediaParameterValidator({
  background: { kind: "enum", values: ["auto", "opaque"] },
  moderation: { kind: "enum", values: ["auto", "low"] },
  output_compression: { kind: "integer", minimum: 0, maximum: 100 },
  output_format: { kind: "enum", values: ["png", "jpeg", "webp"] },
  quality: { kind: "enum", values: ["auto", "low", "medium", "high"] },
});

export const openAiImageResponseSchema = z.object({
  background: z.enum(["transparent", "opaque"]).optional(),
  created: z.number().int().safe().nonnegative(),
  data: z.array(z.object({
    b64_json: strictBase64Schema,
  }).strict()).length(1),
  output_format: z.enum(["png", "webp", "jpeg"]).optional(),
  quality: z.enum(["low", "medium", "high"]).optional(),
  size: z.string().regex(/^[1-9][0-9]{0,3}x[1-9][0-9]{0,3}$/u).optional(),
  usage: imageUsageSchema.optional(),
}).strict();

export const openAiImageModelResponseSchema = z.object({
  created: z.number().int().safe().nonnegative().optional(),
  id: z.literal("gpt-image-2"),
  object: z.literal("model").optional(),
  owned_by: z.string().min(1).max(256).optional(),
}).strict();

export function parseOpenAiImageProviderJson(body: Uint8Array): unknown {
  try {
    if (!(body instanceof Uint8Array) || body.byteLength > MAX_PROVIDER_JSON_BYTES) {
      throw new TypeError();
    }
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
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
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
    const characterValue = base64Value(value[value.length - 3]);
    return characterValue !== false && (characterValue & 0x0f) === 0;
  }
  if (value.endsWith("=")) {
    const characterValue = base64Value(value[value.length - 2]);
    return characterValue !== false && (characterValue & 0x03) === 0;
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
