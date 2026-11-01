import {expect,it} from "vitest";
import type {CreationJournalEventV2} from "@onepix/agent-contracts";
import {CreationRecoveryTracker} from "../src/creation-recovery.js";
function fixture(){let sequence=0;const tracker=new CreationRecoveryTracker();const accept=(payload:unknown,revision=0)=>tracker.accept({event_id:`event_${sequence}`,sequence:sequence++,stage:"brief",document_revision:revision,payload} as CreationJournalEventV2);return{tracker,accept};}
const command=(id:string,tool="workspace.write")=>({type:"model.decision",decision:{type:"command",tool:{id:tool}},request_event_id:`request_${id}`});
function failure(f:ReturnType<typeof fixture>,id:string,reason="invalid_input",tool="workspace.write"){
 f.accept(command(id,tool));f.accept({type:"action.intent",decision_event_id:`event_${0}`,operation_id:id});f.accept({type:"action.observation",operation_id:id,status:"failed",output:{reason}});
}
it("recovery limits survive continue and compaction rather than resetting with tool names",()=>{
 const f=fixture();failure(f,"bad");
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:0,blocked:false});
 f.accept({type:"user.message",text:"continue"});f.accept({type:"continuation.start"});
 f.accept({type:"model.request"});f.accept({type:"context.compaction.completed"});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({attempts:2,blocked:true,reason:"recovery_exhausted"});
});
it("recovery does not treat schema reads as progress but accepts a committed document revision",()=>{
 const f=fixture();failure(f,"bad");
 f.accept({type:"model.request"});f.accept(command("read","creation.tools.describe"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"read"});f.accept({type:"action.observation",operation_id:"read",status:"succeeded",output:{schema:{type:"object"}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
 f.accept({type:"application.receipt"},1);expect(f.tracker.snapshot("brief",1,1).blocked).toBe(false);
});
it("recovery stops immediately for permission failures or a disabled policy",()=>{
 const f=fixture();failure(f,"denied","workspace_not_authorized");expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
 const other=fixture();failure(other,"bad");expect(other.tracker.snapshot("brief",0,0)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
});
it("recovery resets only after the failed tool actually succeeds or the work changes",()=>{
 const f=fixture();failure(f,"bad");f.accept({type:"model.request"});f.accept(command("corrected"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"corrected"});f.accept({type:"action.observation",operation_id:"corrected",status:"succeeded",output:{status:"committed"}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(false);
 const changed=fixture();failure(changed,"bad");expect(changed.tracker.snapshot("brief",1,0).blocked).toBe(false);
});
it("recovery never treats unapplied rejection output as successful progress",()=>{
 const f=fixture();failure(f,"bad");f.accept({type:"model.request"});f.accept(command("rejected"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"rejected"});f.accept({type:"action.observation",operation_id:"rejected",status:"succeeded",output:{applied:false,rejection:{reason:"scope_denied"}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
});
it("recovery recognizes a trusted material permission rejection even when the command returned a receipt",()=>{
 const f=fixture();f.accept(command("denied","assets.edit"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});
 f.accept({type:"action.observation",operation_id:"denied",status:"succeeded",output:{saved:false,applied:false,rejection:{code:"scope_denied",reason:"creation_management_global_write_denied"}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
it.each(["settled","not_required"])("counts a %s authored resource as progress even before it is applied to a work",settlement=>{
 const f=fixture();failure(f,"bad","invalid_input","resources.author");f.accept({type:"model.request"});f.accept(command("saved","resources.author"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"saved"});f.accept({type:"action.observation",operation_id:"saved",status:"succeeded",output:{saved:true,applied:false,settlement,receipt:{resource_ref:{kind:"knowledge"}}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(false);
});
it("does not count an unresolved authored save as recovery progress",()=>{
 const f=fixture();failure(f,"bad","invalid_input","resources.author");f.accept({type:"model.request"});f.accept(command("pending","resources.author"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"pending"});f.accept({type:"action.observation",operation_id:"pending",status:"succeeded",output:{saved:true,applied:false,settlement:"pending",receipt:{resource_ref:{kind:"knowledge"}}}});
 expect(f.tracker.snapshot("brief",0,1).blocked).toBe(true);
});

it.each(["scope_denied","protected_resource","operation_conflict"])("stops automatic recovery for the formal resource owner error %s",code=>{
 const f=fixture();f.accept(command("denied","resources.memory.mutate"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});f.accept({type:"action.observation",operation_id:"denied",status:"failed",output:{status:"error",error:{code,message:"Owner rejected",conflicts:[],default_conflicts:[]}}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
it("allows bounded resource revision correction without treating a successful read as repaired work",()=>{
 const f=fixture();f.accept(command("stale","resources.memory.mutate"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"stale"});f.accept({type:"action.observation",operation_id:"stale",status:"failed",output:{status:"error",error:{code:"revision_conflict"}}});
 expect(f.tracker.snapshot("brief",0,2).blocked).toBe(false);
 f.accept({type:"model.request"});f.accept(command("read","resources.get"));f.accept({type:"action.intent",decision_event_id:"event_4",operation_id:"read"});f.accept({type:"action.observation",operation_id:"read",status:"succeeded",output:{status:"ok",value:{revision:1}}});f.accept({type:"model.request"});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_exhausted"});
});
it("stops recovery when the original workspace receipt denies the write",()=>{
 const f=fixture();f.accept(command("denied","workspace.write"));f.accept({type:"action.intent",decision_event_id:"event_0",operation_id:"denied"});f.accept({type:"action.observation",operation_id:"denied",status:"failed",output:{status:"denied"}});
 expect(f.tracker.snapshot("brief",0,2)).toMatchObject({blocked:true,reason:"recovery_not_allowed"});
});
