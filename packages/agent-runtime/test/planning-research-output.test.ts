import {expect,it} from "vitest";
import {AgentPlanningFailure,type PlanningResearchTurnV1} from "@onepix/agent-contracts";
import {ProviderOperationError,type TextGenerationPort,type TextGenerationRequest,type TextGenerationResult} from "@onepix/model-ports";
import {OpenAiPlanningResearchAdapter,createOnePixAgentsModelProvider} from "../src/index.js";

const taskId=`agtask_${"b".repeat(32)}`;
const turn:PlanningResearchTurnV1={required_artifact_kinds:["research-dossier"],allowed_commands:[{id:"web.search",version:"1.0.0"}],artifacts:[],goal:"Research the current facts for this film.",observations:[],phase:"research",schema_version:1,sources:[],task_id:taskId,turn:1};
const command={schema_version:1,type:"command",request:{schema_version:1,task_id:taskId,command_id:`cmd_${"a".repeat(32)}`,command:{id:"web.search",version:"1.0.0"},input:{schema_version:1,query:"current film facts",max_results:3,safe_search:"strict"}}};
class Port implements TextGenerationPort {
 readonly calls:TextGenerationRequest[]=[];
 constructor(readonly response:unknown=command,readonly failure?:Error){}
 async generate(request:TextGenerationRequest):Promise<TextGenerationResult>{this.calls.push(request);if(this.failure)throw this.failure;return {adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response_format:"json",response:this.response} as TextGenerationResult;}
}
function adapter(port:Port){return new OpenAiPlanningResearchAdapter({model_id:"fixture-model",model_provider:createOnePixAgentsModelProvider({max_output_tokens:4096,model_id:"fixture-model",profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",text_generation:port})});}
const options=()=>({signal:new AbortController().signal});
it("advertises all strict research decision envelopes to the onePix text model boundary",async()=>{
 const port=new Port();expect(await adapter(port).decide(turn,options())).toEqual(command);
 const state=JSON.parse(port.calls[0]!.prompt.split("[TRUSTED_RESEARCH_STATE]\n")[1]!.split("\n[/TRUSTED_RESEARCH_STATE]")[0]!);
 expect(state.required_artifact_kinds).toEqual(["research-dossier"]);expect(state.task_id).toBe(taskId);
 const output=JSON.parse(port.calls[0]!.prompt.split("[OUTPUT_JSON_SCHEMA]\n")[1]!).schema;
 expect(output.additionalProperties).toBe(false);
 const branches=output.oneOf??output.anyOf;
 expect(branches).toHaveLength(3);
 const commandBranch=branches.find((branch:any)=>branch.properties.type.const==="command");
 expect(commandBranch.additionalProperties).toBe(false);expect(commandBranch.required).toEqual(["request","schema_version","type"]);
 expect(commandBranch.properties.request.required).toEqual(["command","command_id","input","schema_version","task_id"]);
 expect(commandBranch.properties.request.additionalProperties).toBe(false);
 expect(commandBranch.properties.request.properties.command.required).toEqual(["id","version"]);
 const artifact=branches.find((branch:any)=>branch.properties.type.const==="artifact");
 expect(artifact.properties.artifact.required).toEqual(["artifact_id","content","digest","kind","source_ids"]);expect(artifact.properties.artifact.additionalProperties).toBe(false);
 const complete=branches.find((branch:any)=>branch.properties.type.const==="complete");expect(complete.required).toEqual(["artifact_ids","schema_version","summary","type"]);expect(complete.additionalProperties).toBe(false);
});
it("classifies the observed missing-command and wrong-version envelope as invalid model output",async()=>{
 const port=new Port({schema_version:1,type:"command",extra:"rejected_model_value",request:{schema_version:2,task_id:taskId,command_id:`cmd_${"a".repeat(32)}`,input:{query:"facts"}}});
 let failure:unknown;try{await adapter(port).decide(turn,options());}catch(error){failure=error;}
 expect(failure).toBeInstanceOf(AgentPlanningFailure);expect(failure).toMatchObject({code:"invalid_model_output",diagnostic:{schema_version:1,stage:"model_planning",reason:"model_output_schema_mismatch"},retryable:false});
 expect(String(failure)).not.toContain("rejected_model_value");expect(port.calls).toHaveLength(1);
});
it.each(["NETWORK_UNAVAILABLE","SUBMISSION_UNKNOWN","TIMEOUT"] as const)("preserves %s without reclassifying or retrying the request",async code=>{
 const failure=new ProviderOperationError({adapter:{id:"fixture",version:"1.0.0"},code,phase:"submit",retryable:false,correlation_id:`correlation_${"a".repeat(26)}`,provider_id:"fixture",detail:"Controlled test failure"});
 const port=new Port(undefined,failure);await expect(adapter(port).decide(turn,options())).rejects.toBe(failure);expect(port.calls).toHaveLength(1);
});
it("reports bridge JSON rejection as invalid model output",async()=>{
 const failure=new ProviderOperationError({adapter:{id:"fixture",version:"1.0.0"},code:"OUTPUT_INVALID",phase:"decode",retryable:false,correlation_id:`correlation_${"a".repeat(26)}`,provider_id:"fixture",detail:"Controlled test failure"});
 const port=new Port(undefined,failure);await expect(adapter(port).decide(turn,options())).rejects.toMatchObject({code:"invalid_model_output",diagnostic:{schema_version:1,stage:"model_planning",reason:"model_output_invalid_json"},retryable:false});expect(port.calls).toHaveLength(1);
});
