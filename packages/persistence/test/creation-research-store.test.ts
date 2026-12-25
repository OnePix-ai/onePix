import * as records from "../src/agent-record-file.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as stores from "../src/index.js";
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const grant={schema_version:1 as const,id:`research_grant_${"a".repeat(64)}`,task_session_id:`task_session_${"a".repeat(26)}`,work_id:"work_a",scope:"global" as const,original_owner:{kind:"initialization" as const,operation_id:"original_user_request",identity_digest:"b".repeat(64)},request_digest:"c".repeat(64),model_digest:"d".repeat(64),resource_digest:"e".repeat(64),connectors:[],created_at:"2026-09-23T00:00:00.000Z",authorization:{schema_version:1 as const,allowed_actions:["browser.open" as const],connectors:[],network_policy:"public_only" as const,budget:{max_operations:2,max_network_requests:2,max_bytes:16,max_time_ms:1000,cost_policy:{kind:"bounded" as const,max_cost_microunits:0}}}};
const action={operation_id:"f".repeat(64),action_id:"original_action",input_digest:"0".repeat(64),tool_id:"browser.open" as const,cost:{kind:"known" as const,microunits:0}};
it("admits research beyond old cumulative caps while preserving each trusted action timeout",async()=>{
 const root=await mkdtemp(join(tmpdir(),"research-unrestricted-"));roots.push(root);const clock={now:()=>new Date(grant.created_at)};
 const store=new stores.FileCreationResearchStore(root,clock);
 const unrestricted={...grant,authorization:{...grant.authorization,budget:{max_operations:null,max_network_requests:null,max_bytes:null,max_time_ms:null}}};
 const first=await store.reserve(unrestricted,action,async()=>{},60000);expect(first.reservation.time_reserved_ms).toBe(60000);
 const ledger=(await store.get(grant.id))!;
 ledger.operations=Array.from({length:1000},(_,i)=>({...first.reservation,operation_id:i.toString(16).padStart(64,"0"),status:"succeeded" as const}));
 ledger.usage={operations:1000,network_requests:10001,bytes:1073741825,time_ms:3600001,cost_microunits:0,unknown_cost_operations:0};
 await records.writeAgentRecord(root,"creation-research-v1",grant.id,ledger);
 const next=await store.reserve(unrestricted,action,async()=>{},60000);expect(next.created).toBe(true);expect(next.reservation.time_reserved_ms).toBe(60000);
 await store.consume(grant.id,action.operation_id,{network_requests:1,bytes:1});
 expect(await store.get(grant.id)).toMatchObject({grant:unrestricted,usage:{operations:1001,network_requests:10002,bytes:1073741826}});
 expect((await store.get(grant.id))?.grant.authorization.budget).toEqual(unrestricted.authorization.budget);
});
it("persists original research reservations and completed receipts without replaying a lost effect",async()=>{
 expect(stores.FileCreationResearchStore).toBeTypeOf("function");
 const root=await mkdtemp(join(tmpdir(),"research-owner-"));roots.push(root);let now=Date.parse(grant.created_at);
 const store=new stores.FileCreationResearchStore(root,{now:()=>new Date(now)});
 const first=await store.reserve(grant,action,async()=>{});expect(first.created).toBe(true);
 await store.consume(grant.id,action.operation_id,{network_requests:1,bytes:4});now+=100;
 await store.finish(grant.id,action.operation_id,{status:"succeeded",output:{text:"Evidence",source_url:"https://example.com/"}});
 const restored=new stores.FileCreationResearchStore(root,{now:()=>new Date(now+500000)});
 expect((await restored.reserve(grant,action,async()=>{throw Error("must not redispatch");})).created).toBe(false);
 expect(await restored.lookup(grant.id,action.operation_id)).toMatchObject({status:"succeeded",output:{text:"Evidence"}});
 await expect(restored.reserve(grant,{...action,input_digest:"1".repeat(64)},async()=>{})).rejects.toThrow("research_operation_conflict");
 expect((await restored.get(grant.id))?.usage).toMatchObject({operations:1,network_requests:1,bytes:4,time_ms:100});
});
it("retains an unknown reservation across restart and enforces original usage limits",async()=>{
 expect(stores.FileCreationResearchStore).toBeTypeOf("function");
 const root=await mkdtemp(join(tmpdir(),"research-budget-"));roots.push(root);const clock={now:()=>new Date(grant.created_at)};
 const store=new stores.FileCreationResearchStore(root,clock);
 const unknown={...action,cost:{kind:"unknown" as const}};
 expect((await store.reserve(grant,unknown,async()=>{})).created).toBe(true);
 await expect(store.consume(grant.id,action.operation_id,{network_requests:3,bytes:0})).rejects.toThrow("research_budget_exhausted");
 await expect(store.consume(grant.id,action.operation_id,{network_requests:0,bytes:17})).rejects.toThrow("research_budget_exhausted");
 const restarted=new stores.FileCreationResearchStore(root,{now:()=>new Date(Date.parse(grant.created_at)+500000)});
 expect((await restarted.reserve(grant,unknown,async()=>{throw Error("not a new action");})).created).toBe(false);
 expect(await restarted.lookup(grant.id,action.operation_id)).toMatchObject({status:"unknown"});
 expect(await restarted.get(grant.id)).toMatchObject({grant,usage:{cost_microunits:0,unknown_cost_operations:1}});
 await expect(restarted.reserve(grant,{...action,operation_id:"1".repeat(64)},async()=>{})).rejects.toThrow("research_budget_exhausted");
});

it("admits known research costs above the legacy amount and preserves the exact action receipts",async()=>{
 const root=await mkdtemp(join(tmpdir(),"research-observed-cost-"));roots.push(root);
 const store=new stores.FileCreationResearchStore(root,{now:()=>new Date(grant.created_at)});
 const first={...action,cost:{kind:"known" as const,microunits:Number.MAX_SAFE_INTEGER}};
 const second={...action,operation_id:"2".repeat(64),cost:{kind:"known" as const,microunits:42}};
 for(const priced of [first,second]){
  const admitted=await store.reserve(grant,priced,async()=>{},100);
  expect(admitted.reservation.cost).toEqual(priced.cost);
  await store.finish(grant.id,priced.operation_id,{status:"succeeded",output:{}});
 }
 expect((await store.get(grant.id))?.usage).toMatchObject({operations:2,cost_microunits:Number.MAX_SAFE_INTEGER});
 await expect(store.reserve(grant,{...action,operation_id:"3".repeat(64)},async()=>{})).rejects.toThrow("research_budget_exhausted");
});

it("recovers completed time from the immutable receipt on the next reserve after the ledger write was lost",async()=>{
 const root=await mkdtemp(join(tmpdir(),"research-finish-loss-"));roots.push(root);let now=Date.parse(grant.created_at);
 const store=new stores.FileCreationResearchStore(root,{now:()=>new Date(now)});await store.reserve(grant,action,async()=>{});now+=100;
 const originalWrite=records.writeAgentRecord;
 const failure=vi.spyOn(records,"writeAgentRecord").mockImplementation(async(...args)=>{
  const value=args[3] as {operations?:{status:string}[]};
  if(args[1]==="creation-research-v1"&&args[2]===grant.id&&value.operations?.[0]?.status==="succeeded")throw Error("ledger_write_lost");
  return originalWrite(...args);
 });
 try{await expect(store.finish(grant.id,action.operation_id,{status:"succeeded",output:{text:"Committed evidence"}})).rejects.toThrow("ledger_write_lost");}finally{failure.mockRestore();}
 const stale=await store.get(grant.id);expect(stale?.usage.time_ms).toBe(1000);const deadline=stale?.operations[0]?.deadline;
 const receiptBefore=await records.readAgentRecord(root,"creation-research-v1",`${grant.id}:${action.operation_id}`,value=>value,()=>`${grant.id}:${action.operation_id}`);
 expect(await store.lookup(grant.id,action.operation_id)).toMatchObject({status:"succeeded",output:{text:"Committed evidence"}});
 expect((await store.get(grant.id))?.usage.time_ms).toBe(1000);
 const next=await store.reserve(grant,{...action,operation_id:"2".repeat(64),action_id:"next_action"},async()=>{});expect(next.created).toBe(true);expect(next.reservation.time_reserved_ms).toBe(900);
 const recovered=await store.get(grant.id);expect(recovered?.operations[0]?.deadline).toBe(deadline);expect(recovered?.operations[0]?.status).toBe("succeeded");
 expect(await records.readAgentRecord(root,"creation-research-v1",`${grant.id}:${action.operation_id}`,value=>value,()=>`${grant.id}:${action.operation_id}`)).toEqual(receiptBefore);
});

it("uses a trusted action deadline within the remaining cumulative time and never refreshes it on retry",async()=>{
 const root=await mkdtemp(join(tmpdir(),"research-action-deadline-"));roots.push(root);let now=Date.parse(grant.created_at);
 const store=new stores.FileCreationResearchStore(root,{now:()=>new Date(now)});
 const extended={...grant,authorization:{...grant.authorization,budget:{...grant.authorization.budget,max_time_ms:600000}}};
 const original=await store.reserve(extended,action,async()=>{},300000);
 expect(original.reservation.time_reserved_ms).toBe(300000);now+=120000;
 expect((await store.reserve(extended,action,async()=>{throw Error("no replay");},600000)).reservation.deadline).toBe(original.reservation.deadline);
 await store.finish(grant.id,action.operation_id,{status:"succeeded",output:{}});
 const next=await store.reserve(extended,{...action,operation_id:"3".repeat(64)},async()=>{},600000);
 expect(next.reservation.time_reserved_ms).toBe(480000);
});

it("applies current research preferences under the original ledger lease without widening or rewriting authorization",async()=>{
 const root=await mkdtemp(join(tmpdir(),"research-boundary-"));roots.push(root);
 const store=new stores.FileCreationResearchStore(root,{now:()=>new Date(grant.created_at)});
 const limit={max_operations:1,max_network_requests:1,max_bytes:4,max_time_ms:200};
 const admitted=await store.reserve(grant,action,async()=>{},60000,limit);
 expect(admitted.reservation.time_reserved_ms).toBe(200);
 await store.consume(grant.id,action.operation_id,{network_requests:1,bytes:4},limit);
 await expect(store.consume(grant.id,action.operation_id,{network_requests:0,bytes:1},limit)).rejects.toThrow("research_budget_exhausted");
 await expect(store.consume(grant.id,action.operation_id,{network_requests:2,bytes:0},{...limit,max_network_requests:null})).rejects.toThrow("research_budget_exhausted");
 await expect(store.reserve(grant,{...action,operation_id:"1".repeat(64)},async()=>{},60000,limit)).rejects.toThrow("research_budget_exhausted");
 expect((await store.get(grant.id))?.grant).toEqual(grant);
});
