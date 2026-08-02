import { strictJsonValueSchema, textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

const tokenCountSchema = z.number().int().safe().nonnegative();
const inputTokenDetailsSchema = z.object({
  cached_tokens: tokenCountSchema.optional(),
  image_tokens: tokenCountSchema.optional(),
  text_tokens: tokenCountSchema.optional(),
  video_tokens: tokenCountSchema.optional(),
}).strict();
const outputTokenDetailsSchema = z.object({
  reasoning_tokens: tokenCountSchema.optional(),
  text_tokens: tokenCountSchema.optional(),
}).strict();

const usageSchema = z.object({
  cached_tokens: tokenCountSchema.optional(),
  image_tokens: tokenCountSchema.optional(),
  input_tokens: z.number().int().safe().nonnegative(),
  input_tokens_details: inputTokenDetailsSchema.optional(),
  output_tokens: z.number().int().safe().nonnegative(),
  output_tokens_details: outputTokenDetailsSchema.optional(),
  total_tokens: tokenCountSchema.optional(),
  video_tokens: tokenCountSchema.optional(),
}).strict().superRefine((usage, context) => {
  const totalTokens = usage.input_tokens + usage.output_tokens;
  if (!Number.isSafeInteger(totalTokens) ||
    (usage.total_tokens !== undefined && usage.total_tokens !== totalTokens)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Usage total is invalid" });
  }
}).transform((usage) => textTokenUsageSchema.parse({
  input_tokens: usage.input_tokens,
  output_tokens: usage.output_tokens,
  total_tokens: usage.input_tokens + usage.output_tokens,
}));

export const dashScopeVisionResponseSchema = z.object({
  output: z.object({
    choices: z.array(z.object({
      finish_reason: z.enum(["stop", "length"]).optional(),
      message: z.object({
        content: z.array(z.object({ text: z.string() }).strict()).length(1),
        reasoning_content: z.string().max(200_000).optional(),
        role: z.literal("assistant"),
      }).strict(),
    }).strict()).length(1),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: usageSchema.optional(),
}).strict();

export function parseDashScopeProviderJson(body: Uint8Array): unknown {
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

export function parseDashScopeJsonText(text: string): Exclude<z.infer<typeof strictJsonValueSchema>, string> {
  const parsed = parseDashScopeProviderJson(new TextEncoder().encode(text));
  const value = strictJsonValueSchema.parse(parsed);
  if (typeof value === "string") throw new TypeError("Provider JSON result was invalid");
  return value;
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
