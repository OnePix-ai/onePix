import { selectTextReasoningEffort, modelReasoningCapabilityV1Schema, textReasoningRequestV1Schema, type ModelDescriptor, type SafeProviderProfileV4, type StrictJsonRecord, type TextGenerationRequest, type TextExecutionConfigV1, type TextReasoningEffectiveV1 } from "@onepix/model-ports";
import { isClassicOpenAiChat, openAiMinimumReasoningEffort, usesOfficialOpenAiChat } from "../llm/chat-completion-body.js";
import { usesReviewedTokenPlanReasoning } from "../token-plan/text-settings.js";

export interface ResolvedTextReasoning {
  readonly parameters: StrictJsonRecord;
  readonly effective: string;
  readonly diagnostics: readonly { readonly code: "REASONING_PROVIDER_DEFAULT" | "REASONING_JSON_DISABLED"; readonly detail: string; readonly retryable: false }[];
}

type ExecutionProfile = Pick<SafeProviderProfileV4, "endpoint">;

/** Only explicit capability declarations authorize provider-specific parameters. */
export function resolveTextReasoning(model: ModelDescriptor, value: TextGenerationRequest["reasoning"], protocol: TextExecutionConfigV1["protocol"], format: "text" | "json", maxOutputTokens: number, profile?: ExecutionProfile): ResolvedTextReasoning {
  const request = textReasoningRequestV1Schema.parse(value ?? { schema_version: 1, mode: "auto" });
  const capability = model.reasoning_capability === undefined ? undefined : modelReasoningCapabilityV1Schema.parse(model.reasoning_capability);
  const fallback = (detail: string): ResolvedTextReasoning => ({ parameters: {}, effective: "provider-default", diagnostics: [{ code: "REASONING_PROVIDER_DEFAULT", detail, retryable: false }] });
  if (!capability) return fallback("Thinking controls are undeclared; effective thinking uses the provider default.");
  const officialChat = protocol === "chat-completions" && profile !== undefined && usesOfficialOpenAiChat(profile);
  if (officialChat && isClassicOpenAiChat(model.model_id)) return fallback("This OpenAI model uses standard chat without reasoning controls.");
  const minimumEffort = officialChat ? openAiMinimumReasoningEffort(model.model_id) : undefined;
  if ((protocol === "responses" || officialChat) && capability.dialect !== "reasoning-effort") return fallback("Thinking controls are undeclared for this interface; effective thinking uses the provider default.");
  if (format === "json" && capability.json_mode === "unknown") return fallback("JSON and thinking compatibility is unverified; effective thinking uses the provider default.");
  const disableForJson = format === "json" && capability.json_mode === "requires-disabled";
  if (value === undefined && usesReviewedTokenPlanReasoning(model)) return fallback("No thinking mode was requested; effective thinking uses the provider default.");
  const high = request.mode === "deep" || request.mode === "auto" && request.effort !== "low";
  let parameters: StrictJsonRecord;
  let effective: string;
  switch (capability.dialect) {
    case "reasoning-effort": {
      const selected = disableForJson
        ? capability.efforts.find(value => value === "none") ?? (minimumEffort === "low" ? "low" : undefined)
        : selectTextReasoningEffort(capability, request);
      if (selected === undefined) return fallback("The declared interface cannot disable thinking for JSON; effective thinking uses the provider default.");
      const raiseToLow = (selected === "none" && minimumEffort === "low") ||
        (selected === "minimal" && minimumEffort !== undefined);
      const effort = raiseToLow ? "low" : selected;
      parameters = protocol === "responses" ? { reasoning: { effort } } : { reasoning_effort: effort };
      effective = effort;
      break;
    }
    case "enable-thinking":
      parameters = { enable_thinking: !disableForJson && high };
      effective = !disableForJson && high ? "enabled" : "disabled";
      break;
    case "thinking-budget": {
      const budget = Math.min(capability.maximum_budget_tokens, maxOutputTokens - 1, high ? capability.maximum_budget_tokens : capability.minimum_budget_tokens);
      if (!disableForJson && request.mode !== "fast" && budget < capability.minimum_budget_tokens) return fallback("The output allowance is below the declared thinking budget; effective thinking uses the provider default.");
      const enabled = !disableForJson && request.mode !== "fast";
      parameters = { thinking: enabled ? { type: "enabled", budget_tokens: budget } : { type: "disabled" } };
      effective = enabled ? `budget-${String(budget)}` : "disabled";
      break;
    }
  }
  return { parameters, effective, diagnostics: disableForJson && minimumEffort !== "low" ? [{ code: "REASONING_JSON_DISABLED", detail: "The declared JSON interface requires thinking to be disabled; effective thinking is disabled.", retryable: false }] : [] };
}

/** Reasoning notices are metadata, never generation failure diagnostics. */
export function textReasoningEffective(model: ModelDescriptor, request: TextGenerationRequest, protocol: TextExecutionConfigV1["protocol"] = "chat-completions", profile?: ExecutionProfile): TextReasoningEffectiveV1 {
  const resolved = resolveTextReasoning(model, request.reasoning, protocol, request.response_format, request.max_output_tokens, profile);
  const mode = request.reasoning?.mode ?? "auto";
  return { schema_version: 1, mode, effort: mode === "fast" ? "low" : mode === "deep" ? "high" : request.reasoning?.effort ?? "high", effective: resolved.effective,
    ...(resolved.diagnostics[0] === undefined ? {} : { fallback: resolved.diagnostics[0].code === "REASONING_JSON_DISABLED" ? "json-disabled" as const : "provider-default" as const }) };
}
