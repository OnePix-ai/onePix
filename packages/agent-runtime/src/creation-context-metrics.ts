import type {ContextBudgetV1,ContextMeasurementV1,CreationTurnV2} from "@onepix/agent-contracts";
const envelopeFields=["capabilities","trusted_state","current_user_request","conversation","read_progress","available_tools","current_document","historical_context","applied_resources","resource_notices","resource_context_issues","execution_inputs","evidence","output_feedback"] as const;
const executionFields=["provider_snapshot","capability_catalog","capability_defaults","resolved_model_policy","approved_execution_request","authoring_recipes","managed_resource_directory","resource_directory","standard_template","standard_template_issue"] as const;
const resourceFields=["method_guidance","creative_constraints","knowledge_evidence"] as const;
const size=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
const fields=(value:Record<string,unknown>,names:readonly string[])=>Object.fromEntries(names.map(name=>[name,Object.hasOwn(value,name)?size(value[name]):0]));
function kind(id:string):"tool_schema"|"history"|"pipeline"|"browser"|"other" {
 if(id==="creation.tools.describe")return "tool_schema";
 if(id==="creation.history.read")return "history";
 if(id==="pipeline.execute"||id==="creation.compose")return "pipeline";
 if(["browser.open","browser.read","browser.text","browser.search","browser.click","browser.download"].includes(id))return "browser";
 return "other";
}
export interface CreationContextMetrics {
 readonly schema_version:1;readonly task_session_id:string;
 readonly prompt_bytes:number;readonly input_tokens_estimate:number;readonly input_budget_tokens:number;
 readonly budget:Readonly<ContextBudgetV1>;readonly system_bytes:number;readonly output_type_bytes:number;readonly envelope_bytes:number;
 readonly fields:Readonly<Record<string,number>>;readonly execution_input_fields:Readonly<Record<string,number>>;readonly applied_resource_fields:Readonly<Record<string,number>>;
 readonly tools:{readonly count:number;readonly deferred_count:number;readonly inline_schema_bytes:number;readonly deferred_schema_bytes:number;readonly metadata_only_bytes:number;readonly largest_inline_schema_bytes:readonly number[]};
 readonly counterfactual_deferred_tools:{readonly prompt_bytes:number;readonly input_tokens_estimate:number;readonly input_budget_tokens:number;readonly fits:boolean};
 readonly observations:{readonly count:number;readonly output_bytes:number;readonly largest:readonly{readonly kind:ReturnType<typeof kind>;readonly status:CreationTurnV2["observations"][number]["status"];readonly output_bytes:number}[]};
}
/** Only fixed field names, finite classifications and byte/count facts escape. */
export function creationContextMetrics(turn:CreationTurnV2,input:string,outputType:unknown,instructions:string,measured:ContextMeasurementV1,budget:Readonly<ContextBudgetV1>,counterfactual:ContextMeasurementV1):CreationContextMetrics {
 const envelope=JSON.parse(input) as Record<string,unknown>;
 const inline=turn.tools.filter(tool=>tool.schema_state!=="deferred").map(tool=>size(tool.input_schema));
 const deferred=turn.tools.filter(tool=>tool.schema_state==="deferred");
 const evidence=envelope.evidence as {observations:CreationTurnV2["observations"]};
 const observations=evidence.observations.map(row=>({kind:kind(row.tool.id),status:row.status,output_bytes:size(row.output)}));
 return {schema_version:1,task_session_id:turn.task_session_id,prompt_bytes:measured.input_bytes,input_tokens_estimate:measured.input_tokens_estimate,input_budget_tokens:measured.input_budget_tokens,
  budget,system_bytes:new TextEncoder().encode(instructions).byteLength,output_type_bytes:size(outputType),envelope_bytes:new TextEncoder().encode(input).byteLength,
  fields:fields(envelope,envelopeFields),execution_input_fields:fields((envelope.execution_inputs??{}) as Record<string,unknown>,executionFields),applied_resource_fields:fields((envelope.applied_resources??{}) as Record<string,unknown>,resourceFields),
  tools:{count:turn.tools.length,deferred_count:deferred.length,inline_schema_bytes:inline.reduce((sum,value)=>sum+value,0),deferred_schema_bytes:deferred.reduce((sum,tool)=>sum+size(tool.input_schema),0),metadata_only_bytes:size(turn.tools.map(({input_schema:_schema,...metadata})=>metadata)),largest_inline_schema_bytes:inline.sort((a,b)=>b-a).slice(0,8)},
  counterfactual_deferred_tools:{prompt_bytes:counterfactual.input_bytes,input_tokens_estimate:counterfactual.input_tokens_estimate,input_budget_tokens:counterfactual.input_budget_tokens,fits:counterfactual.fits},
  observations:{count:observations.length,output_bytes:observations.reduce((sum,row)=>sum+row.output_bytes,0),largest:observations.sort((a,b)=>b.output_bytes-a.output_bytes).slice(0,8)},
 };
}

/** Pure diagnostic copy; the actual model request never receives these stubs. */
export function deferredToolDiagnosticInput(input:string):string {
 const envelope=JSON.parse(input) as {available_tools:{tool:{id:string};schema_state?:string;input_schema:unknown}[]};
 envelope.available_tools=envelope.available_tools.map(tool=>tool.tool.id==="creation.tools.describe"||tool.schema_state==="deferred"?tool:{...tool,schema_state:"deferred",input_schema:{type:"object",description:"Input schema deferred. Request creation.tools.describe for this exact tool before forming inputs. For pipeline.execute select one pipeline_kind; for resources.author select one resource_kind."}});
 return JSON.stringify(envelope);
}
