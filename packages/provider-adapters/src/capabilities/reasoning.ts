import { isModelCapabilityCandidate, selectTextReasoningEffort, modelReasoningCapabilityV1Schema, textReasoningRequestV1Schema, type ModelDescriptor, type SafeProviderProfileV4, type StrictJsonRecord, type TextGenerationRequest, type TextExecutionConfigV1, type TextReasoningEffectiveV1 } from "@onepix/model-ports";
import { ARK_AGENT_PLAN_ID, ARK_AGENT_PLAN_ORIGIN } from "../ark-agent-plan/catalog.js";
import { usesOfficialOpenAiChat } from "../llm/chat-completion-body.js";
import { TOKEN_PLAN_PROVIDER_ID } from "../token-plan/text-settings.js";

export interface ResolvedTextReasoning {
  readonly parameters: StrictJsonRecord;
  readonly effective: string;
  readonly inferred?: true;
  readonly diagnostics: readonly { readonly code: "REASONING_PROVIDER_DEFAULT" | "REASONING_JSON_DISABLED"; readonly detail: string; readonly retryable: false }[];
}

type ExecutionProfile = Pick<SafeProviderProfileV4, "endpoint">;
type TextProtocol = TextExecutionConfigV1["protocol"];

/** Provider defaults are candidates. A manual declaration still governs that model. */
export function resolveTextReasoning(model: ModelDescriptor, value: TextGenerationRequest["reasoning"], protocol: TextProtocol, format: "text" | "json", maxOutputTokens: number, profile?: ExecutionProfile): ResolvedTextReasoning {
  const request = textReasoningRequestV1Schema.parse(value ?? { schema_version: 1, mode: "auto" });
  const capability = model.reasoning_capability === undefined
    ? bailianReasoning(model, protocol) : modelReasoningCapabilityV1Schema.parse(model.reasoning_capability);
  const fallback = (detail: string): ResolvedTextReasoning => ({ parameters: {}, effective: "provider-default", diagnostics: [{ code: "REASONING_PROVIDER_DEFAULT", detail, retryable: false }] });
  if (capability?.dialect === "provider-default") return { parameters: {}, effective: "provider-default", diagnostics: [] };
  const disableForJson = format === "json" && capability?.json_mode === "requires-disabled";
  if (request.mode === "auto" && !disableForJson) return { parameters: {}, effective: "provider-default", diagnostics: [] };
  if (!isModelCapabilityCandidate(model, "text")) return fallback("Thinking controls are unavailable for this model type.");
  if (!capability) {
    const effort = request.mode === "fast" ? "low" : "high";
    const parameters = providerReasoningParameters(model, protocol, effort, profile);
    return parameters === undefined
      ? fallback("Thinking controls are undeclared; effective thinking uses the provider default.")
      : { parameters, effective: effort, inferred: true, diagnostics: [] };
  }
  const officialChat = protocol === "chat-completions" && profile !== undefined && usesOfficialOpenAiChat(profile);
  if ((protocol === "responses" || officialChat) && capability.dialect !== "reasoning-effort") return fallback("Thinking controls are undeclared for this interface; effective thinking uses the provider default.");
  if (format === "json" && capability.json_mode === "unknown") return fallback("JSON and thinking compatibility is unverified; effective thinking uses the provider default.");
  const deep = request.mode === "deep";
  let parameters: StrictJsonRecord;
  let effective: string;
  switch (capability.dialect) {
    case "reasoning-effort": {
      const effort = disableForJson
        ? capability.efforts.find(value => value === "none")
        : selectTextReasoningEffort(capability, request);
      if (effort === undefined) return fallback("The declared interface cannot disable thinking for JSON; effective thinking uses the provider default.");
      parameters = effortParameters(protocol, effort);
      effective = effort;
      break;
    }
    case "enable-thinking":
      parameters = { enable_thinking: !disableForJson && deep };
      effective = !disableForJson && deep ? "enabled" : "disabled";
      break;
    case "thinking-budget": {
      const budget = Math.min(capability.maximum_budget_tokens, maxOutputTokens - 1);
      const enabled = !disableForJson && deep;
      if (enabled && budget < capability.minimum_budget_tokens) return fallback("The output allowance is below the declared thinking budget; effective thinking uses the provider default.");
      parameters = { thinking: enabled ? { type: "enabled", budget_tokens: budget } : { type: "disabled" } };
      effective = enabled ? `budget-${String(budget)}` : "disabled";
      break;
    }
  }
  return { parameters, effective, diagnostics: disableForJson ? [{ code: "REASONING_JSON_DISABLED", detail: "The declared JSON interface requires thinking to be disabled; effective thinking is disabled.", retryable: false }] : [] };
}

// Model Studio's JSON-mode limits and thinking controls apply to both chat APIs.
// Keep these defaults out of stored descriptors so per-model overrides still win.
// https://help.aliyun.com/zh/model-studio/qwen-structured-output
function bailianReasoning(model: ModelDescriptor, protocol: TextProtocol): ModelDescriptor["reasoning_capability"] {
  if (protocol !== "chat-completions" || model.provider_id !== "alibaba-qwen" || model.adapter.id !== "llm-text") return;
  const id = model.model_id;
  if (/^(?:qwen4-(?:max|35b-a3b)|qwen3\.8-(?:max|flash|2\.4t-a95b|27b)|deepseek-v4(?:\.1-flash|-(?:flash|pro))|glm-5\.[1-4]|kimi-k3(?:\.1-pro)?|MiniMax\/MiniMax-M4)(?:-\d{4})?$/iu.test(id)) {
    return { schema_version: 1, dialect: "reasoning-effort", json_mode: "supported", efforts: ["low", "high"] };
  }
  if (/^qwen3\.7-(?:plus|flash|max)(?:-\d{4}-\d{2}-\d{2})?$/u.test(id)) {
    return { schema_version: 1, dialect: "enable-thinking", json_mode: "supported" };
  }
  if (/^qwen(?:-(?:plus|flash|turbo)|3-vl-(?:plus|flash)|3\.([56])-(?:plus|flash|\d+b(?:-a\d+b)?))(?:-latest|-\d{4}-\d{2}-\d{2})?$/u.test(id)) {
    return { schema_version: 1, dialect: "enable-thinking", json_mode: "requires-disabled" };
  }
}

function effortParameters(protocol: TextProtocol, effort: string): StrictJsonRecord {
  return protocol === "responses" ? { reasoning: { effort } } : { reasoning_effort: effort };
}

function providerReasoningParameters(model: ModelDescriptor, protocol: TextProtocol, effort: string, profile?: ExecutionProfile): StrictJsonRecord | undefined {
  if (model.provider_id === TOKEN_PLAN_PROVIDER_ID && model.adapter.id === TOKEN_PLAN_PROVIDER_ID) {
    return effortParameters(protocol, effort);
  }
  if (protocol !== "chat-completions" || profile === undefined) return undefined;
  const arkAdapter = (model.provider_id === ARK_AGENT_PLAN_ID && model.adapter.id === ARK_AGENT_PLAN_ID) ||
    (model.provider_id === "volcengine-ark" && model.adapter.id === "llm-text");
  if (arkAdapter && profile.endpoint.origin === ARK_AGENT_PLAN_ORIGIN) {
    // Ark accepts effort on its own, including for models without a thinking switch.
    return effortParameters(protocol, effort);
  }
  const openAiAdapter = (model.provider_id === "openai" && model.adapter.id === "llm-text") ||
    (model.provider_id === "openai-compatible" && model.adapter.id === "openai-compatible");
  if (openAiAdapter && usesOfficialOpenAiChat(profile)) return effortParameters(protocol, effort);
  return undefined;
}

/** Reasoning notices are metadata, never generation failure diagnostics. */
export function textReasoningEffective(model: ModelDescriptor, request: TextGenerationRequest, protocol: TextProtocol = "chat-completions", profile?: ExecutionProfile): TextReasoningEffectiveV1 {
  const resolved = resolveTextReasoning(model, request.reasoning, protocol, request.response_format, request.max_output_tokens, profile);
  return describeTextReasoning(request.reasoning, resolved);
}

export function describeTextReasoning(value: TextGenerationRequest["reasoning"], resolved: ResolvedTextReasoning): TextReasoningEffectiveV1 {
  const mode = value?.mode ?? "auto";
  return { schema_version: 1, mode, effort: mode === "fast" ? "low" : mode === "deep" ? "high" : value?.effort ?? "high", effective: resolved.effective,
    ...(resolved.diagnostics[0] === undefined ? {} : { fallback: resolved.diagnostics[0].code === "REASONING_JSON_DISABLED" ? "json-disabled" as const : "provider-default" as const }) };
}
