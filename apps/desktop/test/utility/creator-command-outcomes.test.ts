import {expect,it} from "vitest";
import * as creator from "../../../../packages/node-engine/src/internal/utility/resources/creator-commands.js";
const ref={kind:"skill",id:"skill.test",scope:{kind:"global"},revision:0,digest:"a".repeat(64)} as const;
const action={event_id:"action",payload:{type:"action.intent",operation_id:"original"}} as any;
const output={schema_version:1,state:"unavailable",ref,issues:["skill_trial_prepared_reply_limit"]};
it.each([["admitted","succeeded"],["passed","succeeded"],["pending","running"],["failed","failed"],["unavailable","failed"]] as const)("classifies a skill %s outcome as %s without invoking an evaluation",(state,expected)=>{
 expect(creator.creatorSkillOutcomeStatus?.({state})).toBe(expected);
});
it.each(["failed","succeeded"] as const)("recovers the original unavailable skill trial recorded as %s without retrying admission",status=>{
 const observation={payload:{type:"action.observation",action_event_id:"action",operation_id:"original",status,output}} as any;
 expect(creator.originalUnavailableSkillTrialOutcome?.(observation,action,ref)).toEqual({status:"failed",output});
 for(const changed of [{status:"unknown"},{status:"running"},{action_event_id:"other"},{operation_id:"other"},{output:{...output,ref:{...ref,id:"other"}}},{output:{...output,issues:["untrusted text"]}}]){
  expect(creator.originalUnavailableSkillTrialOutcome?.({payload:{...observation.payload,...changed}} as any,action,ref)).toBeUndefined();
 }
});
