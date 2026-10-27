import {expect,it} from "vitest";
import {z} from "zod";
import {AgentCommandRegistry,type AgentCommandDefinition,type AgentCommandRunContext} from "../src/command-registry.js";

function fixture(preflight?:AgentCommandDefinition<unknown,unknown>["preflight"]){
 let effects=0,lookups=0;
 const definition:AgentCommandDefinition<unknown,unknown>={id:"test.adopt",version:"1.0.0",approval:"conditional",description:"Adopt exact source",idempotency:"keyed",sideEffect:"local-write",inputSchema:z.object({source:z.string()}),outputSchema:z.json(),
  ...(preflight?{preflight}:{}),execute:async()=>{effects++;throw Error("reply lost after effect");},lookup:async()=>{lookups++;return{status:"unknown",output:{reason:"pending"}};},reconcile:async()=>{lookups++;return{status:"unknown",output:{reason:"pending"}};}};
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
 expect(await s.registry.executeCreation(s.request,s.context,false)).toMatchObject({status:"unknown",output:{reason:"durable_command_reply_unknown"}});
 expect(await s.registry.executeCreation(s.request,s.context,true)).toMatchObject({status:"unknown",output:{reason:"pending"}});
 expect(s.counts()).toEqual({effects:1,lookups:1});
});
it("does not turn an unreadable preflight into a proven rejection",async()=>{
 const s=fixture(async()=>{throw Error("source evidence unreadable");});
 await expect(s.registry.executeCreation(s.request,s.context,false)).rejects.toThrow("source evidence unreadable");
 expect(s.counts()).toEqual({effects:0,lookups:0});
});
