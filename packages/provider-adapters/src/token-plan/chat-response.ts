import { rememberVerifiedTextExecution } from "../capabilities/evidence.js";
import { textReasoningEffective } from "../capabilities/reasoning.js";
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
const usageSchema = z.object({
  completion_tokens: safeTokenCount,
  prompt_tokens: safeTokenCount,
  total_tokens: safeTokenCount,
}).superRefine((usage, context) => {
  if (usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) {
    context.addIssue({ code: "custom", message: "Total tokens must equal prompt plus completion tokens", path: ["total_tokens"] });
  }
}).transform((usage) => textTokenUsageSchema.parse({
  input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
}));

// Provider metadata is neither canonical output nor authority. Project the requested
// text only, while rejecting actual tools, refusals, audio and incomplete output.
const chatWireSchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.literal("stop"),
    index: z.literal(0),
    message: z.object({
      content: z.string(), role: z.literal("assistant"),
      refusal: z.union([z.null(), z.literal("")]).optional(),
      audio: z.null().optional(), function_call: z.null().optional(),
      tool_calls: z.array(z.never()).max(0).nullish(),
    }),
  })).length(1),
  usage: usageSchema.nullish(),
});
export const tokenPlanChatCompletionSchema = z.preprocess((value) => {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== "object") continue;
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw invalidResponse();
      pending.push(child);
    }
  }
  return value;
}, chatWireSchema).transform((wire) => ({
  choices: wire.choices.map(choice => ({
    finish_reason: choice.finish_reason, index: choice.index,
    message: { content: choice.message.content, role: choice.message.role },
  })),
  ...(wire.usage == null ? {} : { usage: wire.usage }),
}));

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
    const result = textGenerationResultSchema.parse({
      adapter: authority.profile.adapter,
      diagnostics: [],
      ...(authority.request.reasoning === undefined ? {} : { reasoning_effective: textReasoningEffective(authority.model, authority.request) }),
      response: authority.request.response_format === "json"
        ? strictJsonValueSchema.parse(parseBoundedProviderJson(
          new TextEncoder().encode(content),
        ))
        : content,
      response_format: authority.request.response_format,
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    });
    rememberVerifiedTextExecution(authority.profile, authority.model, authority.request, result.response);
    return result;
  } catch {
    throw invalidResponse();
  }
}

function invalidResponse(): TypeError {
  return new TypeError("Token Plan Chat response is invalid");
}
