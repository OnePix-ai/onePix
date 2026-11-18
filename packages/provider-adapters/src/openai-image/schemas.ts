import { isCanonicalBase64 } from "../core/base64.js";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import { directMediaProtocolBindingBodySchema } from "../direct-media/contracts.js";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const MAX_PROVIDER_JSON_BYTES = 64 * 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;
const MAX_BASE64_CHARACTERS = MAX_PROVIDER_JSON_BYTES;

const strictBase64Schema = z.string()
  .min(4)
  .max(MAX_BASE64_CHARACTERS)
  .refine(isCanonicalBase64, "Expected canonical Base64");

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
  quality: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  // The adapter sends neither safety_identifier nor its deprecated user alias.
  safety_identifier: z.null().optional(),
  size: z.string().regex(/^[1-9][0-9]{0,3}x[1-9][0-9]{0,3}$/u).optional(),
  usage: imageUsageSchema.optional(),
}).strict();

export const openAiImageModelResponseSchema = z.object({
  created: z.number().int().safe().nonnegative().optional(),
  id: directMediaProtocolBindingBodySchema.shape.model_id,
  object: z.literal("model").optional(),
  owned_by: z.string().min(1).max(256).optional(),
  shutdown_date: z.iso.date().nullish(),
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
