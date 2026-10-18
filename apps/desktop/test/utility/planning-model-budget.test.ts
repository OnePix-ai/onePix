import { expect, it } from "vitest";
import { planningModelCallReservation, wrapPlanningModelBudget } from "../../src/utility/agent/runtime-factory.js";
import type { TextGenerationPort } from "@onepix/model-ports";
import { CreationSessionError } from "@onepix/application";
import { AgentPlanningFailure } from "@onepix/agent-contracts";
it("builds a planning reservation from the complete plain or managed generation request",()=>{
 const request={task_id:"task_planning",correlation_id:`correlation_${"a".repeat(26)}`,selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"planning"},prompt:"Plan",response_format:"text" as const,max_output_tokens:32,temperature:0};
 const reservation=planningModelCallReservation("agt_original",request);
 expect(reservation).toMatchObject({call_id:expect.stringMatching(/^planning_[a-f0-9]{64}$/u),kind:"main",request_digest:expect.stringMatching(/^[a-f0-9]{64}$/u),model_digest:expect.stringMatching(/^[a-f0-9]{64}$/u),estimated_cost:{kind:"unknown"}});
 expect(planningModelCallReservation("agt_original",{...request,prompt:"Different plan"})).toEqual({...reservation,request_digest:expect.not.stringMatching(new RegExp(`^${reservation.request_digest}$`,"u"))});
 expect(planningModelCallReservation("agt_original",{...request,managed_tools:["web_search"],managed_tool_budget:{max_calls:1}})).toMatchObject({call_id:reservation.call_id,model_digest:reservation.model_digest,request_digest:expect.not.stringMatching(new RegExp(`^${reservation.request_digest}$`,"u"))});
 expect(()=>planningModelCallReservation("agt_original",{...request,selection:undefined})).toThrow();
});
it("reserves each actual planning model call before transport and prevents an unadmitted call",async()=>{
 let admitted=0,dispatched=0;
 const port:TextGenerationPort={generate:async()=>{dispatched++;return {adapter:{id:"fixture",version:"1.0.0"},diagnostics:[],response_format:"text",response:"plan"};}};
 const wrapped=wrapPlanningModelBudget(port,"agt_original",async()=>{if(admitted===1)throw Error("task_budget_exceeded");admitted++;});
 const request={task_id:"task_planning",correlation_id:`correlation_${"a".repeat(26)}`,selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"planning"},prompt:"Plan",response_format:"text" as const,max_output_tokens:32,temperature:0};
 await wrapped.generate(request,new AbortController().signal);
 await expect(wrapped.generate({...request,correlation_id:`correlation_${"b".repeat(26)}`},new AbortController().signal)).rejects.toThrow("task_budget_exceeded");
 expect(dispatched).toBe(1);
});
it("preserves a task budget rejection as a safe typed planning failure",async()=>{
 let dispatched=0;
 const port:TextGenerationPort={generate:async()=>{dispatched++;throw Error("must not dispatch");}};
 const wrapped=wrapPlanningModelBudget(port,"agt_original",async()=>{throw new CreationSessionError("BUDGET_EXCEEDED");});
 const request={task_id:"task_planning",correlation_id:`correlation_${"a".repeat(26)}`,selection:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"planning"},prompt:"Plan",response_format:"text" as const,max_output_tokens:32,temperature:0};
 const error=await wrapped.generate(request,new AbortController().signal).catch(error=>error);
 expect(error).toBeInstanceOf(AgentPlanningFailure);
 expect(error).toMatchObject({code:"over_budget",diagnostic:{schema_version:1,stage:"model_planning",reason:"task_budget_exhausted"},retryable:false});
 expect(dispatched).toBe(0);
});
