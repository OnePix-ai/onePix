import { agentDiagnosticFailureLabel } from "../../src/renderer/src/features/tasks/agent-failure-format.js";
import { expect, it } from "vitest";
import { createTranslate } from "../../src/renderer/src/localization/core.js";
import { formatTaskConversationFailure, formatTaskRunProviderFailure } from "../../src/renderer/src/features/tasks/task-failure-format.js";
it.each([["tool_review_denied","补充"],["tool_review_disabled","切换会话权限"],["tool_review_failed","剩余预算"]])("describes the next step for %s", (reason, action) => {
  const label = formatTaskConversationFailure({code:"WORKFLOW_FAILED",stage:"conversation",reason,retryable:false},createTranslate("zh-CN"));
  expect(label.reason).toContain("工具未执行");
  expect(label.action).toContain(action);
});
it("explains that a task authorization failure stopped the model request locally", () => {
  expect(formatTaskConversationFailure({
    code: "WORKFLOW_FAILED", stage: "conversation", reason: "creation_model_authorization_denied", retryable: false,
  }, createTranslate("zh-CN")).reason).toContain("模型请求未发送");
});

it.each(["model_output_schema_mismatch", "model_output_invalid_json"])("explains invalid creation output and the corrective action in Chinese: %s", reason => {
  const label = formatTaskConversationFailure({ code: "WORKFLOW_FAILED", stage: "conversation", reason, retryable: false }, createTranslate("zh-CN"));
  expect(label.reason).toBe("创作模型返回的数据不符合所需格式。");
  expect(label.action).toBe("重试或选择其他兼容的创作模型。");
});

it.each([
  ["provider_credential_unavailable", "应用未能读取此服务商的已保存凭证。", "请检查服务商设置和已保存的 API 凭证。"],
  ["provider_endpoint_rejected", "服务地址或代理未通过本地连接策略校验。", "核对服务地址、代理和网络设置，再继续任务。"],
  ["provider_configuration_invalid", "模型请求的服务商配置校验失败。", "核对已保存的服务商和模型设置，再继续任务。"],
  ["provider_connection_configuration_invalid", "连接服务商时配置校验失败。", "核对服务地址、代理和网络设置，再继续任务。"],
])("gives configuration advice for %s", (reason, message, action) => {
  expect(formatTaskConversationFailure({code: "CONFIG_INVALID", stage: "conversation", reason, retryable: false}, createTranslate("zh-CN")))
    .toEqual({reason: message, action});
});
it("distinguishes provider authentication from rate limiting with actionable localized advice", () => {
  const t = createTranslate("en-US");
  expect(formatTaskConversationFailure({ code: "AUTH_FAILED", stage: "conversation", reason: "provider_authentication_failed", retryable: false }, t)).toEqual({ reason: "The provider rejected the API credential.", action: "Check the provider settings and saved API credential." });
  expect(formatTaskConversationFailure({ code: "PROVIDER_RATE_LIMITED", stage: "conversation", reason: "provider_rate_limited", retryable: true }, t)).toEqual({ reason: "The provider rate limit was reached.", action: "Wait a moment, then retry." });
});

it.each([
  ["provider_target_invalid", "服务地址格式或协议无效", "HTTPS", "service URL", "HTTPS"],
  ["provider_proxy_invalid", "代理地址无效", "代理地址和端口", "proxy URL", "proxy URL and port"],
  ["provider_target_dns_rejected", "服务地址的 DNS 解析结果", "DNS 和代理设置", "DNS results for the service", "DNS and proxy settings"],
  ["provider_proxy_dns_rejected", "代理地址的 DNS 解析结果", "代理地址和 DNS 设置", "DNS results for the proxy", "proxy URL and DNS settings"],
] as const)("shares precise and localized connection guidance between planning and conversation for %s", (reason, zh, zhAction, en, enAction) => {
  for (const [locale, explanation, next] of [["zh-CN", zh, zhAction], ["en-US", en, enAction]] as const) {
    const t = createTranslate(locale);
    const turn = formatTaskConversationFailure({ code: "CONFIG_INVALID", stage: "conversation", reason, retryable: false }, t);
    expect(turn.reason).toContain(explanation);
    expect(turn.action).toContain(next);
    const planning = agentDiagnosticFailureLabel({
      code: "provider_error", retryable: false, diagnostic: { schema_version: 1, stage: "model_planning", reason },
    }, t);
    expect(planning).toContain(explanation);
    expect(planning).toContain(next);
  }
});

it("distinguishes an unavailable network from a connection policy rejection", () => {
  const failure = { code: "PROVIDER_TRANSIENT", stage: "conversation", reason: "provider_network_unavailable", retryable: true } as const;
  const turn = formatTaskConversationFailure(failure, createTranslate("zh-CN"));
  expect(turn.reason).toContain("无法连接模型服务商");
  expect(turn.action).toContain("网络");
  expect(turn.action).toContain("重试");
  expect(formatTaskConversationFailure(failure, createTranslate("en-US")).reason).toContain("reach the model provider");
  const diagnostic = {
    provider: { code: "NETWORK_UNAVAILABLE", phase: "connect", provider_id: "studio", correlation_id: `correlation_${"a".repeat(26)}` },
  };
  const task = formatTaskRunProviderFailure({ retryable: true, diagnostic }, createTranslate("zh-CN"));
  expect(task).toEqual({ code: "NETWORK_UNAVAILABLE", ...turn });
  const blocked = formatTaskRunProviderFailure({ retryable: false, diagnostic }, createTranslate("zh-CN"));
  expect(blocked?.action).toContain("任务进度");
  expect(blocked?.action).not.toContain("重试");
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

it("identifies the original shot and exact authoring field to correct before production", async () => {
  const {agentDiagnosticFailureLabel} = await import("../../src/renderer/src/features/tasks/agent-failure-format.js");
  const common = {code:"invalid_model_output", retryable:true, diagnostic:{schema_version:1, stage:"plan_validation", reason:"model_output_schema_mismatch"}} as const;
  const guard = {boundary:"validation",schema_version:1,kind:"guard",guard:"native_continuity_reference_missing",shot_number:3} as const;
  const t = createTranslate("zh-CN");
  expect(agentDiagnosticFailureLabel({...common, diagnostic:{...common.diagnostic, planning_feedback:guard}},t)).toContain("第 3 个镜头缺少连续性参考图");
  const feedback = {boundary:"execution_input",schema_version:1,kind:"validation",issues:[{code:"invalid_type",path:["execution_request","input","episodes",1,"recipe","template"]}]} as const;
  expect(agentDiagnosticFailureLabel({...common,diagnostic:{...common.diagnostic,planning_feedback:structuredClone({...feedback,issues:[{code:"invalid_type",path:[...feedback.issues[0].path]}]})}},t)).toContain("分集 2 · 制作模板");
});


it("directs a stale frozen plan back to planning from the current work", () => {
  const label=agentDiagnosticFailureLabel({code:"stale_context",retryable:false,diagnostic:{schema_version:1,stage:"plan_validation",reason:"stale_context"}},createTranslate("zh-CN"));
  expect(label).toContain("重新生成计划");
});


it.each([
 ["provider_endpoint_rejected","服务地址或代理未通过本地连接策略校验","核对服务地址、代理和网络设置"],
 ["provider_connection_configuration_invalid","连接服务商时配置校验失败","核对服务地址、代理和网络设置"],
 ["provider_credential_unavailable","未能读取此服务商的已保存凭证","已保存的 API 凭证"],
 ["planning_model_unavailable","所选模型缺少此次规划需要的能力","兼容模型"],
] as const)("shows the precise formal planning reason and next action for %s", (reason,explanation,next) => {
  const label=agentDiagnosticFailureLabel({code:"provider_error",retryable:false,diagnostic:{schema_version:1,stage:"model_planning",reason}},createTranslate("zh-CN"));
  expect(label).toContain(explanation);
  expect(label).toContain(next);
  expect(label).not.toContain("。。");
  const turn= formatTaskConversationFailure({code:"WORKFLOW_FAILED",stage:"planning",reason,retryable:false},createTranslate("zh-CN"));
  expect(turn.reason).toContain(explanation);
  expect(turn.action).toContain(next);
});
