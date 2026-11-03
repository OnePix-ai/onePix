import {expect,it} from "vitest";
import {z} from "zod";
import {AgentCommandRegistry,type AgentCommandDefinition,type AgentCommandRunContext} from "../src/command-registry.js";

function fixture(preflight?:AgentCommandDefinition<unknown,unknown>["preflight"],lookup?:AgentCommandDefinition<unknown,unknown>["lookup"],settlePreflight?:AgentCommandDefinition<unknown,unknown>["settlePreflight"],overrides:Partial<AgentCommandDefinition<unknown,unknown>>={}){
 let effects=0,lookups=0;
 const definition:AgentCommandDefinition<unknown,unknown>={id:"test.adopt",version:"1.0.0",approval:"conditional",description:"Adopt exact source",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({source:z.string()}),outputSchema:z.json(),
  ...(preflight?{preflight}:{}),...(settlePreflight?{settlePreflight}:{}),execute:async()=>{effects++;throw Error("reply lost after effect");},lookup:async(...args)=>{lookups++;return lookup?lookup(...args):{status:"unknown",output:{reason:"pending"}};},reconcile:async()=>{lookups++;return{status:"unknown",output:{reason:"pending"}};},...overrides};
 const registry=new AgentCommandRegistry([definition]),tool={id:definition.id,version:definition.version};
 const context:AgentCommandRunContext={signal:new AbortController().signal,task:{id:`agtask_${"a".repeat(32)}`,allocated_write_paths:[],allowed_commands:[tool],depends_on:[],goal:"adopt",max_retries:0,max_turns:1,required_artifact_kinds:[],skill:{id:"test",version:"1.0.0"},worker_role:"text"},autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:true,max_parallel_workers:1},approval:{approval_id:"original",bundle_digest:"a".repeat(64),approved_commands:[tool],budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:3}}};
 const request={schema_version:1 as const,command_id:`cmd_${"b".repeat(32)}`,task_id:context.task.id,command:tool,input:{source:"download"},idempotency_key:"c".repeat(64)};
 return{registry,context,request,counts:()=>({effects,lookups})};
}
it("returns a trusted pre-effect rejection without executing or reconciling keyed effects",async()=>{
 const s=fixture(async()=>({code:"source_import_required",message:"Use the downloaded artifact directly",retryable:true}));
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"failed",output:{code:"source_import_required",applied:false,retryable:true}});
 expect(await s.registry.executeCreation(s.request,s.context,true)).toMatchObject({status:"failed",output:{code:"source_import_required",applied:false}});
 expect(await s.registry.lookupCreation(s.request,s.context)).toMatchObject({status:"failed",output:{code:"source_import_required",applied:false}});
 expect(s.counts()).toEqual({effects:0,lookups:0});
});
it("keeps a keyed throw and original reconciliation unknown when preflight admits execution",async()=>{
 const s=fixture(async()=>undefined);
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"unknown",output:{reason:"pending"}});
 expect(await s.registry.executeCreation(s.request,s.context,true)).toMatchObject({status:"unknown",output:{reason:"pending"}});
 expect(s.counts()).toEqual({effects:1,lookups:2});
});
it.each(["succeeded","failed"] as const)("settles a lost keyed reply using its original %s receipt without executing twice",async status=>{
 const s=fixture(undefined,async()=>({status,output:{code:"original_receipt",applied:status==="succeeded"}}));
 expect(await s.registry.executeCreation(s.request,s.context,false)).toEqual({status,output:{code:"original_receipt",applied:status==="succeeded"}});
 expect(s.counts()).toEqual({effects:1,lookups:1});
});
it("keeps unreadable original receipts unknown after a keyed exception",async()=>{
 const s=fixture(undefined,async()=>{throw Error("corrupt receipt");});
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"unknown",output:{reason:"durable_command_reply_unknown"}});
 expect(s.counts()).toEqual({effects:1,lookups:1});
});
it("does not turn an unreadable preflight into a proven rejection",async()=>{
 const s=fixture(async()=>{throw Error("source evidence unreadable");});
 await expect(s.registry.executeCreation(s.request,s.context,false)).rejects.toThrow("source evidence unreadable");
 expect(s.counts()).toEqual({effects:0,lookups:0});
});
it("only seals an owner-proven pre-effect failure without dispatch or general reconciliation",async()=>{
 let seals=0;const s=fixture(undefined,async()=>undefined,async()=>{seals++;return{code:"asset_source_unavailable",message:"Use an adoptable version",retryable:true};});
 expect(await s.registry.lookupCreation(s.request,s.context)).toBeUndefined();expect(seals).toBe(0);
 expect(await s.registry.settlePreflightCreation(s.request,s.context)).toMatchObject({status:"failed",output:{code:"asset_source_unavailable",applied:false,phase:"preflight"}});
 expect(seals).toBe(1);expect(s.counts()).toEqual({effects:0,lookups:1});
 const controller=new AbortController();controller.abort();await expect(s.registry.settlePreflightCreation(s.request,{...s.context,signal:controller.signal})).rejects.toThrow();expect(seals).toBe(1);
});
it("never treats absence or unregistered settlement as proven failure",async()=>{
 const s=fixture(undefined,async()=>undefined);expect(await s.registry.settlePreflightCreation(s.request,s.context)).toBeUndefined();expect(s.counts()).toEqual({effects:0,lookups:0});
});

it("keeps error-like content successful unless its owner opts into status classification",async()=>{
 const s=fixture(undefined,undefined,undefined,{execute:async()=>({status:"error",content:"data, not an owner failure"})});
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"succeeded"});
});
it("classifies the validated owner envelope consistently in fresh, lookup and reconciliation paths",async()=>{
 const output={status:"error",error:{code:"revision_conflict"}},s=fixture(undefined,async()=>({status:"succeeded",output}),undefined,{execute:async()=>output,reconcile:async()=>({status:"succeeded",output}),outcomeStatus:()=>"failed"});
 for(const result of [await s.registry.executeCreation(s.request,s.context,false),await s.registry.lookupCreation(s.request,s.context),await s.registry.executeCreation(s.request,s.context,true)])expect(result).toEqual({status:"failed",output});
});
it.each(["unknown","running","failed"] as const)("never upgrades an explicit %s original outcome using the classifier",async status=>{
 const s=fixture(undefined,async()=>({status,output:{reason:"original"}}),undefined,{outcomeStatus:()=>"succeeded"});
 expect(await s.registry.lookupCreation(s.request,s.context)).toEqual({status,output:{reason:"original"}});
});
it("looks up a known uncertain fresh result once without replaying its effect",async()=>{
 let effects=0;const s=fixture(undefined,async()=>({status:"succeeded",output:{status:"ok"}}),undefined,{execute:async()=>{effects++;return{status:"error"};},outcomeStatus:value=>(value as {status:string}).status==="error"?"unknown":"succeeded"});
 expect(await s.registry.executeCreation(s.request,s.context,false)).toEqual({status:"succeeded",output:{status:"ok"}});expect(effects).toBe(1);expect(s.counts().lookups).toBe(1);
});
it("preserves an uncertain result when its original receipt cannot be read",async()=>{
 const s=fixture(undefined,async()=>{throw Error("unreadable original");},undefined,{execute:async()=>({error:{code:"recovery_required"}}),outcomeStatus:()=>"unknown"});
 expect(await s.registry.executeCreation(s.request,s.context,false)).toEqual({status:"unknown",output:{error:{code:"recovery_required"}}});
});
it("fails closed on an invalid owner status instead of passing it to the journal",async()=>{
 const s=fixture(undefined,async()=>undefined,undefined,{execute:async()=>({}),outcomeStatus:()=>"invented" as never});
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"unknown"});
});
