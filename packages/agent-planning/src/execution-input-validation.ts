import {z} from "zod";
import {AgentPlanningFailure,creationOutputDiagnosticSchema,type CreationOutputDiagnostic} from "@onepix/agent-contracts";
// Only contract field names may leave a rejected input. Dictionary keys, values and messages never do.
const fields=new Set("work asset_preparation style art brand camera layout field manifest visual_intent visual_requirement motion description schema_version kind input bgm execution authoring production_phase speech template template_params text text_selection title video_fps visual mode n_scenes narration_min_words narration_max_words split_mode selection voice_id speed reference_audio workflow_id model_id provider_id profile_id min_prompt_words max_prompt_words runninghub_concurrency music volume animation assets analysis_selection target_duration_seconds intent resource display_name parameters shots id revision locked output fps numerator denominator width height duration_frames duration_tolerance_frames narration visual_kind caption recipe bundle start_frame source_in_frame gain audio_tracks timeline clips characters voice episodes configuration regeneration assessment storyboard_proxy final_generation automatic_repair max_attempts_per_input remedies target_selector layouts instances views start_states end_states initial_states instance_id visible_instance_ids held_instance_ids variant_id axis_id axis layout_id dialogue_cues utterance_id delivery speaker_targets slot silent fallback angle".split(" "));
const diagnostics=new WeakMap<object,CreationOutputDiagnostic>();
for(const field of ["video","dialogue_route","speaking_role_id","utterances","route_id","postprocess","lip_sync","role_id","utterance_id","reference_artifact"])fields.add(field);
for(const field of ["scripts","context","input_state","digest","outline","required_facts","entity_ids","rule_ids","selected_source_span_ids","max_input_bytes","scene","asset_id","shared_assets","script_slots","expected_changes"])fields.add(field);
function path(parts:readonly PropertyKey[]){return parts.slice(0,16).map(part=>typeof part==="number"&&Number.isSafeInteger(part)&&part>=0&&part<=65535?part:typeof part==="string"&&fields.has(part)?part:"field");}
function finiteDiagnostic(raw:unknown):CreationOutputDiagnostic{
 const value=creationOutputDiagnosticSchema.parse(raw),result=creationOutputDiagnosticSchema.parse({schema_version:1,issues:value.issues.slice(0,8).map(issue=>({code:issue.code,path:path(issue.path)}))});
 for(const issue of result.issues){Object.freeze(issue.path);Object.freeze(issue);}Object.freeze(result.issues);return Object.freeze(result);
}
function zodDiagnostic(error:z.ZodError,prefix:readonly (string|number)[]):CreationOutputDiagnostic {
 return finiteDiagnostic({schema_version:1,issues:error.issues.slice(0,8).map(issue=>({code:issue.code,path:path([...prefix,...issue.path])}))});
}
/** The public planning failure stays unchanged; its private finite validation fact survives host normalization. */
export function executionInputValidationFailure(error:z.ZodError,prefix:readonly (string|number)[]):AgentPlanningFailure{
 const failure=new AgentPlanningFailure({code:"invalid_model_output",diagnostic:{reason:"model_output_schema_mismatch",schema_version:1,stage:"plan_validation"},retryable:true});
 diagnostics.set(failure,zodDiagnostic(error,prefix));return failure;
}
export function executionInputValidationDiagnostic(error:unknown):CreationOutputDiagnostic|undefined{return typeof error==="object"&&error!==null?diagnostics.get(error):undefined;}
/** Trusted pre-admission correction facts only; no rejected values, cause, stack or provider response. */
export class CreationExecutionInputFailure extends Error {
 readonly validation:CreationOutputDiagnostic;
 static fromZod(error:z.ZodError,prefix:readonly (string|number)[]=[]):CreationExecutionInputFailure{return new CreationExecutionInputFailure(zodDiagnostic(error,prefix));}
 constructor(validation:CreationOutputDiagnostic){super("creation_execution_input_invalid");this.name="CreationExecutionInputFailure";this.validation=finiteDiagnostic(validation);this.stack=`${this.name}: ${this.message}`;Object.freeze(this);}
}
