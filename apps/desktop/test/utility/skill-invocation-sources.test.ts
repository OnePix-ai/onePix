import { expect, it } from "vitest";
import { resourceOwnerResult, unwrapResource } from "@onepix/application";
import type { SkillResourceOwner } from "@onepix/library-management";
import { skillInvocationSources } from "../../src/utility/resources/skill-invocation-sources.js";

it("checks invocation body eligibility before the final current effective source read",async()=>{
 const reads:string[]=[];
 const owner={
  readRevision:async()=>{reads.push("body");return resourceOwnerResult(async()=>({body:{examples:[]}}));},
  readEffectiveSource:async()=>{reads.push("effective");return resourceOwnerResult(async()=>undefined);},
 } as unknown as SkillResourceOwner;
 const ref={kind:"skill" as const,id:"current.method",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
 expect(unwrapResource(await skillInvocationSources(owner,{isSystemId:()=>false,assert:async()=>{throw Error("not builtin");}}).readEffectiveSource({actor:"agent",task_scope:{kind:"global"},allow_global:true},ref))).toBeUndefined();
 expect(reads).toEqual(["body","effective"]);
});
