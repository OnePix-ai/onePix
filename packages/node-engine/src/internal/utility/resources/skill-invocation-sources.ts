import { ResourceOwnerError, resourceOwnerResult, unwrapResource } from "@onepix/application";
import type {ResourceIdentity,ResourceRevisionRef} from "@onepix/domain";
import type { SkillResourceOwner } from "@onepix/library-management";

/** Shared actual creator invocation eligibility; raw/selection reads stay structural. */
export function skillInvocationSources(owner:SkillResourceOwner,builtin:{isSystemId(kind:ResourceIdentity["kind"],id:string):boolean;assert(ref:ResourceRevisionRef):Promise<void>}):Pick<SkillResourceOwner,"readEffectiveSource"> {
 return {readEffectiveSource:(context,ref)=>resourceOwnerResult(async()=>{
  const source=unwrapResource(await owner.readRevision(context,ref));
  if(!source)throw new ResourceOwnerError("validation_failed","Exact Skill invocation source is unavailable");
  if(builtin.isSystemId(ref.kind,ref.id))await builtin.assert(ref);
  else if(source.body.examples.some(example=>example.execution?.kind==="effect"&&example.execution.checks.some(check=>!check.controlled_input)))throw new ResourceOwnerError("validation_failed","Effect Skill examples require current controlled inputs");
  return unwrapResource(await owner.readEffectiveSource(context,ref));
 })};
}
