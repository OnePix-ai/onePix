import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { workspaceCommandSchema, workspaceRelativePathSchema } from "@onepix/agent-contracts";
import type { SkillEvaluationTrialAdmission } from "@onepix/persistence";
import type { SkillEvaluationRequest } from "@onepix/library-management";

type Execution=NonNullable<SkillEvaluationRequest["examples"][number]["execution"]>;
type Check=Extract<Execution,{kind:"effect"}>["checks"][number];
type Case=SkillEvaluationTrialAdmission["cases"][number];
export type TrialCommandInputValidator=(command:Case["command"],input:unknown)=>Case["input"];
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
/** Controlled references are data substitution at admission, never an evaluator or authority. */
export function resolveSkillTrialCaseInput(check:Check,workspace:{root_id:string;scratch:string}|undefined,validate:TrialCommandInputValidator):Omit<Case,"example_id"|"check_id"> {
 const controlled=check.controlled_input;
 if(!controlled)throw Error("skill_trial_controlled_input_required");
 const input:Record<string,unknown>=structuredClone(controlled.literals);
 const fields=new Set<string>();
 for(const reference of controlled.references){
  if(check.kind!=="workspace"||!workspace||fields.has(reference.field)||Object.hasOwn(input,reference.field))throw Error("skill_trial_controlled_reference_invalid");
  fields.add(reference.field);
  if(reference.source==="workspace_root"){
   if(reference.field!=="root_id")throw Error("skill_trial_controlled_reference_invalid");
   input.root_id=workspace.root_id;
  }else{
   if(reference.field!=="path"&&reference.field!=="destination")throw Error("skill_trial_controlled_reference_invalid");
   input[reference.field]=`${workspace.scratch}/${workspaceRelativePathSchema.parse(reference.path)}`;
  }
 }
 const command={id:check.kind==="workspace"?`workspace.${check.operation}`:check.kind==="research"?check.action:check.command,version:"1.0.0" as const};
 const normalized=validate(command,input);
 if(check.kind==="workspace"){
  const parsed=workspaceCommandSchema.parse(normalized);
  if(!workspace||parsed.root_id!==workspace.root_id||parsed.operation!==check.operation||("destination" in parsed?parsed.destination:parsed.path)!==`${workspace.scratch}/${check.path}`)throw Error("skill_trial_controlled_workspace_mismatch");
 }
 // Validate JSON through the original registry but retain original literal/reference bytes
 // as owner input. Defaults are only part of the separate comparison identity.
 const raw=JSON.parse(JSON.stringify(input)) as Case["input"];
 return {command,input:raw,normalized_input:normalized,raw_input_digest:digest(raw),input_digest:digest(normalized)};
}
export function assertSkillTrialCaseInput(expected:Omit<Case,"example_id"|"check_id">,rawInput:unknown,validate:TrialCommandInputValidator):void {
 if(digest(expected.input)!==expected.raw_input_digest||digest(expected.normalized_input)!==expected.input_digest||digest(validate(expected.command,expected.input))!==expected.input_digest||digest(validate(expected.command,rawInput))!==expected.input_digest)throw Error("skill_trial_case_input_mismatch");
}
