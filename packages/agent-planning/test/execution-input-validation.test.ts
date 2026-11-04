import {expect,it} from "vitest";
import {z} from "zod";
import {AgentPlanningFailure} from "@onepix/agent-contracts";
import {CreationExecutionInputFailure,executionInputValidationDiagnostic,executionInputValidationFailure} from "../src/execution-input-validation.js";
it("keeps only finite owned field paths from normalization errors and leaves the public planning failure unchanged",()=>{
 const parsed=z.object({template_params:z.record(z.string(),z.number())}).safeParse({template_params:{"private-provider-key":"private rejected value"}});if(parsed.success)throw Error("invalid fixture");
 const failure=executionInputValidationFailure(parsed.error,["input"]),diagnostic=executionInputValidationDiagnostic(failure);
 expect(CreationExecutionInputFailure.fromZod(parsed.error,["input"]).validation).toEqual(diagnostic);
 expect(failure).toBeInstanceOf(AgentPlanningFailure);expect(failure).toMatchObject({code:"invalid_model_output",retryable:true,diagnostic:{reason:"model_output_schema_mismatch"}});
 expect(diagnostic).toEqual({schema_version:1,issues:[{code:"invalid_type",path:["input","template_params","field"]}]});
 expect(JSON.stringify(diagnostic)).not.toMatch(/private-provider|private rejected/);expect(Object.isFrozen(diagnostic)).toBe(true);expect(executionInputValidationDiagnostic(Error("private error"))).toBeUndefined();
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
