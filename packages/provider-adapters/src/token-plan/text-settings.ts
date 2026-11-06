import type { ModelDescriptor, ModelReasoningCapabilityV1 } from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";

export const TOKEN_PLAN_PROVIDER_ID = "aliyun-token-plan";

// The Token Plan list identifies available IDs. Limits come from the Model Studio specs.
// https://help.aliyun.com/zh/model-studio/text-generation-model
// https://help.aliyun.com/zh/model-studio/glm-5-2
// https://help.aliyun.com/zh/model-studio/deepseek-v4-pro
const reviewedContextWindows = new Map([
  ["qwen3.8-max", 1_000_000],
  ["qwen3.8-flash", 1_000_000],
  ["qwen3.7-max", 1_000_000],
  ["qwen3.7-plus", 1_000_000],
  ["qwen3.6-flash", 1_000_000],
  ["deepseek-v4-pro", 1_000_000],
  ["deepseek-v4-pro-0813", 1_000_000],
  ["glm-5.2", 1_048_576],
]);

// These exact models document both effort levels and JSON with thinking.
// https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
// https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses
// https://help.aliyun.com/zh/model-studio/qwen-structured-output
function reviewedReasoning(modelId: string): ModelReasoningCapabilityV1 | undefined {
  if (modelId !== "qwen3.8-max" && modelId !== "qwen3.8-flash") return undefined;
  return { schema_version: 1, dialect: "reasoning-effort", json_mode: "supported", efforts: ["none", "low", "medium", "xhigh"] };
}

export function reviewedTokenPlanTextSettings(modelId: string): Pick<ModelDescriptor, "context_window_tokens" | "reasoning_capability"> {
  const contextWindow = reviewedContextWindows.get(modelId);
  const reasoning = reviewedReasoning(modelId);
  return {
    ...(contextWindow === undefined ? {} : { context_window_tokens: contextWindow }),
    ...(reasoning === undefined ? {} : { reasoning_capability: reasoning }),
  };
}

/** Catalog defaults let callers choose an effort while preserving the upstream default for plain requests. */
export function usesReviewedTokenPlanReasoning(model: ModelDescriptor): boolean {
  if (model.provider_id !== TOKEN_PLAN_PROVIDER_ID || model.adapter.id !== TOKEN_PLAN_PROVIDER_ID || model.reasoning_capability === undefined) return false;
  const reviewed = reviewedReasoning(model.model_id);
  return reviewed !== undefined && canonicalProviderJson(model.reasoning_capability) === canonicalProviderJson(reviewed);
}
