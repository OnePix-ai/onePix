import {parseDashScopeProviderJson} from "./schemas.js";
// Exact official Model Studio codes only. Never inspect or retain provider messages.
// https://help.aliyun.com/zh/model-studio/error-code
const classes = {
  InvalidParameter: "invalid_request",
  "InvalidParameter.DataInspection": "invalid_request",
  "InternalError.Algo.InvalidParameter": "invalid_request",
  InvalidApiKey: "permission", invalid_api_key: "permission",
  AccessDenied: "permission", access_denied: "permission",
  "AccessDenied.Unpurchased": "permission", "Model.AccessDenied": "permission",
  "Workspace.AccessDenied": "permission", "Endpoint.AccessDenied": "permission",
  Arrearage: "quota", "AllocationQuota.FreeTierOnly": "quota",
  "Throttling.AllocationQuota": "quota", insufficient_quota: "quota",
  DataInspectionFailed: "content_policy", data_inspection_failed: "content_policy",
  IPInfringementSuspect: "content_policy",
  InternalError: "upstream", internal_error: "upstream",
  "InternalError.Algo": "upstream", "InternalError.Timeout": "upstream",
  "InternalError.Configuration": "upstream", "InternalError.DataInspection": "upstream",
  ServiceUnavailable: "upstream",
} as const;
export function dashScopeVideoTerminalFailureClass(code: unknown): typeof classes[keyof typeof classes] | "unknown" {
  return typeof code === "string" && Object.hasOwn(classes, code) ? classes[code as keyof typeof classes] : "unknown";
}
/** Error bodies are optional evidence. Malformed, duplicate or oversized JSON
 * cannot leak a raw supplier string or prevent the original HTTP rejection. */
function boundedSubmitBody(body:Uint8Array):Record<string,unknown>|undefined{
  if(body.byteLength>16*1024)return;
  try{
    const value=parseDashScopeProviderJson(body);
    return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
  }catch{return;}
}
export function dashScopeVideoSubmitFailureClass(body:Uint8Array):ReturnType<typeof dashScopeVideoTerminalFailureClass>{
  return dashScopeVideoTerminalFailureClass(boundedSubmitBody(body)?.code);
}
const acceptedTaskStates=new Set(["ACCEPTED","PENDING","RUNNING","QUEUED","SUBMITTED","SUCCEEDED","COMPLETED","UNKNOWN"]);
function acceptedTaskEvidence(value:unknown):boolean{
  if(value===null||typeof value!=="object"||Array.isArray(value))return false;
  const record=value as Record<string,unknown>;
  return Object.hasOwn(record,"task_id")||Object.hasOwn(record,"task_status")||record.accepted===true||
    typeof record.status==="string"&&acceptedTaskStates.has(record.status.toUpperCase());
}
/** Contradictory acceptance evidence, and bodies that cannot be fully checked,
 * keep their original submission uncertainty regardless of the HTTP status. */
export function isDashScopeVideoSubmitRefusalBody(body:Uint8Array):boolean{
  const value=boundedSubmitBody(body);
  return value!==undefined&&!acceptedTaskEvidence(value)&&!acceptedTaskEvidence(value.output);
}
