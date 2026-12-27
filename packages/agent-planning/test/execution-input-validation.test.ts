import {expect,it} from "vitest";
import {z} from "zod";
import {AgentPlanningFailure} from "@onepix/agent-contracts";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {dialogueUtteranceSchema} from "@onepix/domain";
import {agentExecutionRequestSchema} from "../src/execution-request.js";
import {CreationExecutionInputFailure,executionInputValidationDiagnostic,executionInputValidationFailure} from "../src/execution-input-validation.js";
it("reports a missing or malformed series workflow body without exposing rejected input",()=>{
 for(const request of [{kind:"series-production"},{kind:"series-production",input:"private rejected script"}]){
  const parsed=agentExecutionRequestSchema.safeParse(request);
  if(parsed.success)throw Error("invalid fixture");
  expect(CreationExecutionInputFailure.fromZod(parsed.error).validation).toEqual({
   schema_version:1,issues:[{code:"invalid_type",path:["input"],expected_type:"object"}],
  });
 }
});
it("keeps only finite owned field paths from normalization errors and leaves the public planning failure unchanged",()=>{
 const parsed=z.object({template_params:z.record(z.string(),z.number())}).safeParse({template_params:{"private-provider-key":"private rejected value"}});if(parsed.success)throw Error("invalid fixture");
 const failure=executionInputValidationFailure(parsed.error,["input"]),diagnostic=executionInputValidationDiagnostic(failure);
 expect(CreationExecutionInputFailure.fromZod(parsed.error,["input"]).validation).toEqual(diagnostic);
 expect(failure).toBeInstanceOf(AgentPlanningFailure);expect(failure).toMatchObject({code:"invalid_model_output",retryable:true,diagnostic:{reason:"model_output_schema_mismatch"}});
 expect(diagnostic).toEqual({schema_version:1,issues:[{code:"invalid_type",path:["input","template_params","field"],expected_type:"number"}]});
 expect(JSON.stringify(diagnostic)).not.toMatch(/private-provider|private rejected/);expect(Object.isFrozen(diagnostic)).toBe(true);expect(executionInputValidationDiagnostic(Error("private error"))).toBeUndefined();
});
it("retains only allowlisted custom constraints and semantic reasons",()=>{
 const parsed=z.object({document:z.object({}).strict()}).superRefine((_value,ctx)=>{
  ctx.addIssue({code:"custom",path:["document","continuity"],message:"private rejected guidance",params:{constraint:"continuity_not_ready"}});
  ctx.addIssue({code:"custom",path:["document"],message:"private rejected guidance",params:{constraint:"private constraint"}});
 }).safeParse({document:{}});
 if(parsed.success)throw Error("invalid fixture");
 const diagnostic=CreationExecutionInputFailure.fromZod(parsed.error).validation;
 expect(diagnostic.issues).toEqual([{code:"custom",path:["document","continuity"],constraint:"continuity_not_ready"},{code:"custom",path:["document"]}]);
 expect(JSON.stringify(diagnostic)).not.toContain("private");
 expect(()=>new CreationExecutionInputFailure(diagnostic,"unrecognized profile secret" as never)).toThrow();
});
it("bounds execution input repair fields and never echoes raw dictionary names or causes",()=>{
 const error=new CreationExecutionInputFailure({schema_version:1,issues:[{code:"custom",path:["input","template_params","private-key-name",999999]}]});
 expect(error.validation).toEqual({schema_version:1,issues:[{code:"custom",path:["input","template_params","field","field"]}]});
 expect(error.message).toBe("creation_execution_input_invalid");expect(Object.isFrozen(error.validation.issues[0]!.path)).toBe(true);expect(JSON.stringify(error)).not.toContain("private-key-name");
});
it("identifies the owned skill manifest field without echoing rejected bundle data",()=>{
 const parsed=z.object({manifest:z.object({schema_version:z.literal(2)})}).safeParse({manifest:{schema_version:"private value"}});if(parsed.success)throw Error("invalid fixture");
 const validation=CreationExecutionInputFailure.fromZod(parsed.error).validation;
 expect(validation.issues[0]?.path).toEqual(["manifest","schema_version"]);expect(JSON.stringify(validation)).not.toContain("private value");
});
it("preserves production continuity repair paths without exposing state values",()=>{
 const error=new CreationExecutionInputFailure({schema_version:1,issues:[{code:"custom",path:["input","shots",2,"start_states",0,"held_instance_ids"]},{code:"custom",path:["input","shots",1,"views",0,"angle"]},{code:"custom",path:["input","layouts",1,"axis"]}]});
 expect(error.validation.issues.map(issue=>issue.path)).toEqual([["input","shots",2,"start_states",0,"held_instance_ids"],["input","shots",1,"views",0,"angle"],["input","layouts",1,"axis"]]);
});
it("preserves finite voiceover contract paths while stripping rejected dialogue and arbitrary keys",()=>{
 const schema=z.object({video:shortDramaPipelineInputSchema.shape.video,shots:z.array(z.object({dialogue_cues:shortDramaPipelineInputSchema.shape.shots.element.shape.dialogue_cues})),utterances:z.array(dialogueUtteranceSchema),template_params:z.record(z.string(),z.number())});
 const parsed=schema.safeParse({video:{selection:{provider_id:"fixture",profile_id:"provider_profile_01j00000000000000000000000",model_id:"fixture"},route_id:12,dialogue_route:"private rejected dialogue",postprocess:{selection:{provider_id:"fixture",profile_id:"provider_profile_01j00000000000000000000000",model_id:"fixture"},route_id:12}},shots:[{dialogue_cues:[{utterance_id:"line-1",delivery:123}]}],utterances:[{utterance_id:"line-1",role_id:123,text:"Original dialogue",emotion:"",locked:false}],template_params:{"private-provider-key":"private rejected value"}});
 if(parsed.success)throw Error("invalid fixture");
 const validation=CreationExecutionInputFailure.fromZod(parsed.error,["input"]).validation;
 expect(validation.issues.map(issue=>issue.path)).toEqual([["input","video","route_id"],["input","video","dialogue_route"],["input","video","postprocess","route_id"],["input","shots",0,"dialogue_cues",0,"delivery"],["input","utterances",0,"role_id"],["input","template_params","field"]]);
 expect(JSON.stringify(validation)).not.toMatch(/private rejected|private-provider|Original dialogue/);
 expect(validation.issues.length).toBeLessThanOrEqual(8);
});
