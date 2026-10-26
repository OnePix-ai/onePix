import {ProviderOperationError,type ProviderFailureCode,type ProviderFailurePhase} from "@onepix/model-ports";
import {z} from "zod";
export type CreationRuntimeFailureStage="ownership"|"model_pin"|"model_lease"|"commands"|"registry"|"runner"|"run"|"model"|"compaction";
export interface CreationRuntimeFailureDiagnostic {
 readonly schema_version:1;readonly task_session_id:string;readonly stage:CreationRuntimeFailureStage;
 readonly kind:"provider"|"validation"|"guard"|"unexpected";
 readonly category?:"output_limit"|"output_rejected"|"invalid_json"|"invalid_output"|"provider_error";
 readonly code?:ProviderFailureCode;readonly phase?:ProviderFailurePhase;readonly retryable?:boolean;
 readonly guard?:string;readonly error_type?:"Error"|"TypeError"|"RangeError"|"AbortError"|"Other";
 readonly issues?:readonly{readonly code:string;readonly path:readonly(string|number)[]}[];
}
const guards=new Set(["creation_initialization_required","creation_local_tool_owner_mismatch","creation_local_tool_identity_mismatch","creation_intent_owner_changed","creation_cancelled_requires_new_intent","creation_original_model_pin_missing","creator_model_unavailable","creator_context_measurement_unavailable","creation_restore_unavailable","creation_snapshot_mismatch","creation_model_unavailable","creation_model_released","creation_execution_policy_unavailable","creator_skill_unavailable","creator_commands_unavailable","creation_session_missing","context_limit"]);
const fields=new Set(["schema_version","task_session_id","continuation_id","model","model_digest","selection","profile_id","provider_id","model_id","workflow_id","provider_snapshot","snapshot_id","profiles","models","defaults","agent_defaults","capability_catalog","speech_configuration","voice_ids","custom_voice_id_allowed","video_input_roles","scope","project_id","document","id","revision","resource_bindings","request","input","budget","max_calls","max_cost_microunits","cost_policy","phase","stage"]);
/** Diagnostic facts only: never arbitrary messages, values, keys, prompts or stacks. */
export function creationRuntimeFailureDiagnostic(error:unknown,id:string,stage:CreationRuntimeFailureStage):CreationRuntimeFailureDiagnostic|undefined {
 if(!/^task_session_[a-z0-9]{26}$/u.test(id))return;
 const base={schema_version:1 as const,task_session_id:id,stage};
 try{
 if(error instanceof ProviderOperationError){
  const code=error.failure.code,detail=error.failure.detail;
  const category=code==="OUTPUT_INVALID"?detail==="provider_output_incomplete"?"output_limit" as const:detail==="provider_output_rejected"?"output_rejected" as const:detail==="provider_json_content_invalid"?"invalid_json" as const:"invalid_output" as const:code==="OUTPUT_REJECTED"?"output_rejected" as const:"provider_error" as const;
  return {...base,kind:"provider",code,phase:error.failure.phase,retryable:error.failure.retryable,...(stage==="compaction"?{category}:{})};
 }
 if(error instanceof z.ZodError)return {...base,kind:"validation",issues:error.issues.slice(0,8).map(issue=>({code:issue.code,path:issue.path.slice(0,8).map(part=>typeof part==="number"&&Number.isSafeInteger(part)&&part>=0&&part<=65535?part:typeof part==="string"&&fields.has(part)?part:"field")}))};
 if(error instanceof Error&&guards.has(error.message))return {...base,kind:"guard",guard:error.message};
 const name=error instanceof Error?error.name:"Other";
 return {...base,kind:"unexpected",error_type:name==="Error"||name==="TypeError"||name==="RangeError"||name==="AbortError"?name:"Other"};
 }catch{return {...base,kind:"unexpected",error_type:"Other"};}
}
