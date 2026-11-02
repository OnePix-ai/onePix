import type {AgentContextV2,AgentPlanRequestV2,ContextBudgetV1,ContextMeasurementV1,PortableJsonSchema} from "@onepix/agent-contracts";
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
/** Hoist only schema definitions; reference-shaped JSON data stays literal. */
export function namespaceExecutionSchema(schema:PortableJsonSchema):{input:PortableJsonSchema;definitions:Record<string,unknown>} {
 const name=(value:string)=>"onepix_execution_"+value;
 const token=(value:string)=>value.replaceAll("~","~0").replaceAll("/","~1");
 const visit=(node:Record<string,unknown>):Record<string,unknown>=>Object.fromEntries(Object.entries(node).map(([key,value])=>{
  if(key==="$ref"&&typeof value==="string"&&value.startsWith("#/$defs/")){
   const [head,...tail]=value.slice(8).split("/");
   return [key,"#/$defs/"+token(name(head!.replaceAll("~1","/").replaceAll("~0","~")))+(tail.length?"/"+tail.join("/"):"")];
  }
  if((key==="properties"||key==="$defs")&&object(value))return [key,Object.fromEntries(Object.entries(value).map(([field,child])=>[field,object(child)?visit(child):child]))];
  if((key==="oneOf"||key==="anyOf")&&Array.isArray(value))return [key,value.map(child=>object(child)?visit(child):child)];
  if((key==="items"||key==="additionalProperties")&&object(value))return [key,visit(value)];
  return [key,structuredClone(value)];
 }));
 const input=visit(schema);delete input.$defs;
 const definitions=object(schema.$defs)?Object.fromEntries(Object.entries(schema.$defs).map(([key,value])=>[name(key),object(value)?visit(value):value])):{};
 return {input:input as PortableJsonSchema,definitions};
}
const size=(value:unknown)=>new TextEncoder().encode(typeof value==="string"?value:JSON.stringify(value)).byteLength;
const contextFields=["allocated_target_artifacts","available_pipelines","available_skills","available_tools","capability_catalog","skill_manifests","context_items","resource_directory","source_guidance","file_context","source_guidance_issues","knowledge_query"] as const;
const requestFields=["goal","constraints","resolved_model_policy","budget","capability_requirements","context_scopes","target_artifacts"] as const;
const fields=(value:object,names:readonly string[])=>Object.fromEntries(names.map(name=>[name,Object.hasOwn(value,name)?size((value as Record<string,unknown>)[name]):0]));
export interface AgentPlanningContextMetrics {
 readonly schema_version:1;readonly agent_session_id:string;
 readonly budget:Readonly<ContextBudgetV1>;readonly full:ContextMeasurementV1;readonly compact?:ContextMeasurementV1;
 readonly instructions_bytes:number;readonly user_input_bytes:number;readonly full_output_type_bytes:number;readonly compact_output_type_bytes:number;
 readonly context_fields:Readonly<Record<string,number>>;readonly request_fields:Readonly<Record<string,number>>;
}
/** Finite numeric observation only: never prompts, values, schemas, arbitrary keys or errors. */
export function planningContextMetrics(request:AgentPlanRequestV2,context:AgentContextV2,instructions:string,input:string,fullOutput:unknown,full:ContextMeasurementV1,budget:Readonly<ContextBudgetV1>,compact?:{output:unknown;measurement:ContextMeasurementV1}):AgentPlanningContextMetrics {
 return {schema_version:1,agent_session_id:request.agent_session_id,budget,full,...(compact?{compact:compact.measurement}:{}),instructions_bytes:size(instructions),user_input_bytes:size(input),full_output_type_bytes:size(fullOutput),compact_output_type_bytes:compact?size(compact.output):0,context_fields:fields(context,contextFields),request_fields:fields(request,requestFields)};
}
