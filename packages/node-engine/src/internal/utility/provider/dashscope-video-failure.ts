import type { ProviderFailure } from "@onepix/model-ports";
import { z } from "zod";

export const dashScopeVideoTerminalFailureClassSchema = z.enum(["invalid_request", "permission", "quota", "content_policy", "upstream", "unknown"]);
export const videoProviderFailureReasons=Object.freeze({invalid_request:"invalid request parameters",permission:"access permissions",quota:"quota or account balance",content_policy:"content policy",upstream:"upstream processing failure",unknown:"unknown"}as const);

/** Recognize this adapter's finite terminal format, never arbitrary error detail. */
export function safeDashScopeVideoTerminalFailureClass(failure: ProviderFailure): z.infer<typeof dashScopeVideoTerminalFailureClassSchema> | undefined {
  if (!["dashscope-media", "aliyun-token-plan"].includes(failure.adapter.id) || failure.code !== "UPSTREAM_REJECTED" || failure.phase !== "poll" || failure.retryable) return undefined;
  const match = /^DASHSCOPE_VIDEO_TERMINAL_FAILURE:(invalid_request|permission|quota|content_policy|upstream|unknown)$/u.exec(failure.detail);
  return match ? dashScopeVideoTerminalFailureClassSchema.parse(match[1]) : undefined;
}
/** Display-only classification. Settlement requires the adapter's separate
 * runtime evidence, never this finite string format. */
export function safeDashScopeVideoSubmitRejection(failure:ProviderFailure):{status:number;failure_class:z.infer<typeof dashScopeVideoTerminalFailureClassSchema>}|undefined{
  if(!["dashscope-media","aliyun-token-plan"].includes(failure.adapter.id)||failure.phase!=="submit")return;
  const match=/^DASHSCOPE_VIDEO_SUBMIT_REJECTION:([45][0-9]{2}):(invalid_request|permission|quota|content_policy|upstream|unknown)$/u.exec(failure.detail);
  return match?{status:Number(match[1]),failure_class:dashScopeVideoTerminalFailureClassSchema.parse(match[2])}:undefined;
}
/** Re-project only the exact finite local Video error format after the original
 * run/admission has been authenticated. Arbitrary supplier text is never read. */
export function safeVideoProviderRejection(error:{code:string;message:string}):{category:z.infer<typeof dashScopeVideoTerminalFailureClassSchema>;http_status?:number}|undefined{
  if(!["PROVIDER_REJECTED","AUTH_FAILED","PROVIDER_RATE_LIMITED","PROVIDER_TRANSIENT"].includes(error.code))return;
  const submit=/^Video provider rejected the request \(HTTP ([45][0-9]{2}); reason: ([a-z ]+)\)$/u.exec(error.message);
  const terminal=/^Video provider rejected the task \(reason: ([a-z ]+)\)$/u.exec(error.message);
  const reason=submit?.[2]??terminal?.[1];if(!reason)return;
  const category=Object.entries(videoProviderFailureReasons).find(([,value])=>value===reason)?.[0];
  return category?{category:dashScopeVideoTerminalFailureClassSchema.parse(category),...(submit?{http_status:Number(submit[1])}:{})}:undefined;
}
