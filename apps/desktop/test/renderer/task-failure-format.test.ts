import { expect, it } from "vitest";
import { createTranslate } from "../../src/renderer/src/localization/core.js";
import { formatTaskConversationFailure } from "../../src/renderer/src/features/tasks/task-failure-format.js";

it("explains invalid creation output and the corrective action in Chinese without generic transport claims", () => {
  const label = formatTaskConversationFailure({ code: "WORKFLOW_FAILED", stage: "conversation", reason: "model_output_schema_mismatch", retryable: false }, createTranslate("zh-CN"));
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
