import { expect, it } from "vitest";
import { createTranslate } from "../../src/renderer/src/localization/core.js";
import { formatTaskConversationFailure } from "../../src/renderer/src/features/tasks/task-failure-format.js";

it.each(["model_output_schema_mismatch", "model_output_invalid_json"])("explains invalid creation output and the corrective action in Chinese: %s", reason => {
  const label = formatTaskConversationFailure({ code: "WORKFLOW_FAILED", stage: "conversation", reason, retryable: false }, createTranslate("zh-CN"));
  expect(label.reason).toBe("创作模型返回的数据不符合所需格式。");
  expect(label.action).toBe("重试或选择其他兼容的创作模型。");
});

it("distinguishes provider authentication from rate limiting with actionable localized advice", () => {
  const t = createTranslate("en-US");
  expect(formatTaskConversationFailure({ code: "AUTH_FAILED", stage: "conversation", reason: "provider_authentication_failed", retryable: false }, t)).toEqual({ reason: "The provider rejected the API credential.", action: "Check the provider settings and saved API credential." });
  expect(formatTaskConversationFailure({ code: "PROVIDER_RATE_LIMITED", stage: "conversation", reason: "provider_rate_limited", retryable: true }, t)).toEqual({ reason: "The provider rate limit was reached.", action: "Wait a moment, then retry." });
});

it.each(["raw_response_secret", "constructor", "__proto__"])("does not render unknown diagnostic content as user-facing text: %s", reason => {
  const label = formatTaskConversationFailure({ code: "WORKFLOW_FAILED", stage: "conversation", reason, retryable: false }, createTranslate("zh-CN"));
  expect(label.reason).toBe("创作请求未能完成。");
  expect(JSON.stringify(label)).not.toContain("raw_response_secret");
});

it.each([
  {locale:"zh-CN" as const,reason:"创作模型的输出达到长度上限，内容未完整返回。",action:"选择兼容的创作模型，或在当前授权范围内重试。"},
  {locale:"en-US" as const,reason:"The creation model returned incomplete output after reaching its length limit.",action:"Choose a compatible creation model or retry within the current authorization."},
])("distinguishes length-limited output from invalid JSON with a manual corrective action in $locale", expected => {
  const t=createTranslate(expected.locale);
  const incomplete=formatTaskConversationFailure({code:"WORKFLOW_FAILED",stage:"conversation",reason:"model_output_incomplete",retryable:false},t);
  expect(incomplete).toEqual({reason:expected.reason,action:expected.action});
  expect(incomplete.reason).not.toBe(formatTaskConversationFailure({code:"WORKFLOW_FAILED",stage:"conversation",reason:"model_output_invalid_json",retryable:false},t).reason);
});
