import type { ModelDescriptor } from "@onepix/model-ports";

export const TOKEN_PLAN_PROVIDER_ID = "aliyun-token-plan";

// The Token Plan list identifies available IDs. Limits come from the Model Studio specs.
// https://help.aliyun.com/zh/model-studio/text-generation-model
// https://help.aliyun.com/zh/model-studio/glm-5-2
// https://help.aliyun.com/zh/model-studio/deepseek-v4-pro
const reviewedContextWindows = new Map([
  ["qwen4-max", 1_000_000],
  ["qwen3.8-max", 1_000_000],
  ["qwen3.8-flash", 1_000_000],
  ["qwen3.7-max", 1_000_000],
  ["qwen3.7-plus", 1_000_000],
  ["qwen3.6-flash", 1_000_000],
  ["qwen3.6-plus", 1_000_000],
  ["deepseek-v4.1-flash", 1_000_000],
  ["deepseek-v4.1-flash-1017", 1_000_000],
  ["deepseek-v4-pro", 1_000_000],
  ["deepseek-v4-pro-0813", 1_000_000],
  ["glm-5.2", 1_048_576],
  ["glm-5.4", 1_048_576],
  ["kimi-k2.5", 262_144],
  ["kimi-k2.6", 262_144],
  ["kimi-k2.7-code", 262_144],
  ["kimi-k3.1-pro", 1_048_576],
]);

// Kimi accepts only its mode-specific temperature defaults.
// https://help.aliyun.com/zh/model-studio/kimi-api
export function usesTokenPlanDefaultTemperature(modelId: string): boolean {
  return ["kimi-k2.5", "kimi-k2.6", "kimi-k2.7-code", "kimi-k3.1-pro"].includes(modelId);
}

export function reviewedTokenPlanTextSettings(modelId: string): Pick<ModelDescriptor, "context_window_tokens"> {
  const contextWindow = reviewedContextWindows.get(modelId);
  return contextWindow === undefined ? {} : { context_window_tokens: contextWindow };
}
