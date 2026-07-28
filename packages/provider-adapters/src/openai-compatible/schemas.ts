import { textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

const providerUsageSchema = z.object({
  completion_tokens: z.number().int().safe().nonnegative(),
  prompt_tokens: z.number().int().safe().nonnegative(),
  total_tokens: z.number().int().safe().nonnegative(),
}).strict().superRefine((usage, context) => {
  if (usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Total tokens must equal prompt plus completion tokens",
      path: ["total_tokens"],
    });
  }
}).transform((usage) => textTokenUsageSchema.parse({
  input_tokens: usage.prompt_tokens,
  output_tokens: usage.completion_tokens,
  total_tokens: usage.total_tokens,
}));

export const openAiChatCompletionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(),
      role: z.literal("assistant"),
    }).strict(),
  }).strict()).length(1),
  model: z.string().min(1).max(256),
  usage: providerUsageSchema.optional(),
}).strict();

export const openAiModelsListSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1).max(256),
    object: z.literal("model"),
  }).strict()).max(10_000),
  object: z.literal("list"),
}).strict();

export function parseBoundedProviderJson(body: Uint8Array): unknown {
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
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === "\"") {
        inString = false;
      }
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
