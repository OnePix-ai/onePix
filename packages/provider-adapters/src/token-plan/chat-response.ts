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

type TokenPlanChatResponseFailureDetail =
  | "provider_output_incomplete"
  | "provider_output_rejected"
  | "provider_response_contract_invalid"
  | "provider_json_content_invalid";

class TokenPlanChatResponseError extends TypeError {
  readonly #detail: TokenPlanChatResponseFailureDetail;

  constructor(detail: TokenPlanChatResponseFailureDetail) {
    super("Token Plan Chat response is invalid");
    this.#detail = detail;
  }

  static failureDetail(error: unknown): TokenPlanChatResponseFailureDetail {
    return typeof error === "object" && error !== null && #detail in error
      ? error.#detail
      : "provider_response_contract_invalid";
  }
}

/** Internal projection: provider data and arbitrary thrown values cannot supply detail text. */
export function tokenPlanChatResponseFailureDetail(error: unknown): TokenPlanChatResponseFailureDetail {
  return TokenPlanChatResponseError.failureDetail(error);
}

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
// Used only after strict rejection, to recognize explicit termination evidence.
// All other wire constraints remain required; this schema never produces output.
const terminationWireSchema = chatWireSchema.extend({
  choices: z.array(chatWireSchema.shape.choices.element.extend({
    finish_reason: z.string(),
    message: chatWireSchema.shape.choices.element.shape.message.extend({
      content: z.string().nullable(),
      refusal: z.string().nullable().optional(),
    }),
  })).length(1),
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
    const wire = parseBoundedProviderJson(response.body);
    let parsed: z.output<typeof tokenPlanChatCompletionSchema>;
    try {
      parsed = tokenPlanChatCompletionSchema.parse(wire);
    } catch (error) {
      if (error instanceof TokenPlanChatResponseError) throw error;
      const termination = terminationWireSchema.safeParse(wire);
      if (termination.success) {
        const choice = termination.data.choices[0]!;
        if (choice.finish_reason === "content_filter" ||
            (typeof choice.message.refusal === "string" && choice.message.refusal.length > 0)) {
          throw invalidResponse("provider_output_rejected");
        }
        if (choice.finish_reason === "length" && typeof choice.message.content === "string") {
          throw invalidResponse("provider_output_incomplete");
        }
      }
      throw invalidResponse();
    }
    let content: unknown = parsed.choices[0]!.message.content;
    if (authority.request.response_format === "json") {
      try {
        content = strictJsonValueSchema.parse(parseBoundedProviderJson(
          new TextEncoder().encode(parsed.choices[0]!.message.content),
        ));
      } catch {
        throw invalidResponse("provider_json_content_invalid");
      }
    }
    const result = textGenerationResultSchema.parse({
      adapter: authority.profile.adapter,
      diagnostics: [],
      ...(authority.request.reasoning === undefined ? {} : { reasoning_effective: textReasoningEffective(authority.model, authority.request) }),
      response: content,
      response_format: authority.request.response_format,
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    });
    rememberVerifiedTextExecution(authority.profile, authority.model, authority.request, result.response);
    return result;
  } catch (error) {
    throw invalidResponse(tokenPlanChatResponseFailureDetail(error));
  }
}

function invalidResponse(
  detail: TokenPlanChatResponseFailureDetail = "provider_response_contract_invalid",
): TypeError {
  return new TokenPlanChatResponseError(detail);
}
