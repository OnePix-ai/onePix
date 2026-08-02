import { strictJsonValueSchema, textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

const usageSchema = z.object({
  input_tokens: z.number().int().safe().nonnegative(),
  output_tokens: z.number().int().safe().nonnegative(),
  total_tokens: z.number().int().safe().nonnegative(),
}).strict().superRefine((usage, context) => {
  if (usage.total_tokens !== usage.input_tokens + usage.output_tokens) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Usage total is invalid" });
  }
}).transform((usage) => textTokenUsageSchema.parse(usage));

export const dashScopeVisionResponseSchema = z.object({
  output: z.object({
    choices: z.array(z.object({
      message: z.object({
        content: z.array(z.object({ text: z.string() }).strict()).length(1),
        role: z.literal("assistant"),
      }).strict(),
    }).strict()).length(1),
  }).strict(),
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
