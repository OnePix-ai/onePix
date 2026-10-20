import {
  strictJsonValueSchema,
  textGenerationResultSchema,
  textTokenUsageSchema,
  type TextGenerationResult,
} from "@onepix/model-ports";
import { z } from "zod";

import type { ProviderHttpResponse } from "../http/contracts.js";
import { parseBoundedProviderJson } from "../llm/response.js";
import type { TokenPlanTextAuthority } from "./chat-request.js";

const safeTokenCount = z.number().int().safe().nonnegative();
const nullableTokenCount = safeTokenCount.nullable();
const completionTokenDetailsSchema = z.object({
  audio_tokens: nullableTokenCount.optional(),
  reasoning_tokens: nullableTokenCount.optional(),
  text_tokens: nullableTokenCount.optional(),
}).strict();
const cacheCreationSchema = z.object({
  cache_creation_input_tokens: safeTokenCount,
  cache_type: z.literal("ephemeral"),
  ephemeral_5m_input_tokens: safeTokenCount,
}).strict();
const promptTokenDetailsSchema = z.object({
  audio_tokens: nullableTokenCount.optional(),
  cache_creation: cacheCreationSchema.optional(),
  cached_tokens: safeTokenCount.optional(),
  image_tokens: safeTokenCount.optional(),
  text_tokens: safeTokenCount.optional(),
  video_tokens: safeTokenCount.optional(),
}).strict();
const usageSchema = z.object({
  completion_tokens: safeTokenCount,
  completion_tokens_details: completionTokenDetailsSchema.nullable().optional(),
  prompt_tokens: safeTokenCount,
  prompt_tokens_details: promptTokenDetailsSchema.optional(),
  total_tokens: safeTokenCount,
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

export const tokenPlanChatCompletionSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    logprobs: z.null().optional(),
    message: z.object({
      content: z.string(),
      reasoning_content: z.string().optional(),
      refusal: z.null().optional(),
      audio: z.null().optional(),
      function_call: z.null().optional(),
      tool_calls: z.null().optional(),
      role: z.literal("assistant"),
    }).strict(),
  }).strict()).length(1),
  created: safeTokenCount,
  id: z.string().min(1).max(256),
  model: z.string().min(1).max(128),
  object: z.literal("chat.completion"),
  service_tier: z.null().optional(),
  system_fingerprint: z.null().optional(),
  usage: usageSchema.optional(),
}).strict();

export function parseTokenPlanChatResponse(
  authority: TokenPlanTextAuthority,
  response: ProviderHttpResponse,
): TextGenerationResult {
  try {
    if (response.status < 200 || response.status >= 300) throw invalidResponse();
    const parsed = tokenPlanChatCompletionSchema.parse(
      parseBoundedProviderJson(response.body),
    );
    const content = parsed.choices[0]!.message.content;
    return textGenerationResultSchema.parse({
      adapter: authority.profile.adapter,
      diagnostics: [],
      response: authority.request.response_format === "json"
        ? strictJsonValueSchema.parse(parseBoundedProviderJson(
          new TextEncoder().encode(content),
        ))
        : content,
      response_format: authority.request.response_format,
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    });
  } catch {
    throw invalidResponse();
  }
}

function invalidResponse(): TypeError {
  return new TypeError("Token Plan Chat response is invalid");
}
