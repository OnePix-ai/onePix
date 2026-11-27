import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {creationDocumentSchema} from "@onepix/domain";
import {CreationOperationService,CreationSessionService,CreationAllowanceLedger} from "@onepix/application";
import {FileCreationAllowanceStore} from "../src/creation-allowance-store.js";
import {FileCreationSessionStore} from "../src/creation-session-store.js";
const session=`task_session_${"a".repeat(26)}`,owner="a".repeat(64),signal=new AbortController().signal,clock={now:()=>new Date("2026-10-21T00:00:00Z")},hash="b".repeat(64);
async function fixture(maxCalls=8,maxCost=20,video=false){
 const root=await mkdtemp(join(tmpdir(),"onepix-series-budget-")),store=video?new FileCreationSessionStore(root):new FileCreationAllowanceStore(root,session),document=video?Object.assign((await import("../../domain/test/creation-fixture.js")).creationFixture(),{id:"series_work",resource_bindings:[]}):creationDocumentSchema.parse({schema_version:2,work_kind:"series",id:"series_work",revision:0,brief:{title:"约定",objective:"三集",language:"zh"},artifacts:[],resource_bindings:[],series:{}});
 await new CreationSessionService({store,clock}).create({task_session_id:session,scope:"project",project_id:`project_${"p".repeat(26)}`,document,execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:0},resource_catalog_revision:0});
 const authorization={resolve:async()=>({scope:"project" as const,project_id:`project_${"p".repeat(26)}`,capabilities:[video?"short-drama":"series-production"],input_revision:0,approved_plan_revision:null,max_calls:maxCalls,max_cost_microunits:maxCost,cost_policy:{kind:"bounded" as const,max_cost_microunits:maxCost},allowance_owner_digest:owner})},operations=()=>new CreationOperationService({store,clock,authorization,port:{id:"series-native",supports_idempotency_lookup:false,submit:async()=>{throw Error("No provider in reservation test");},lookup:async()=>undefined}});
 await operations().prepare({task_session_id:session,expected_revision:0,operation_id:"root_op",stage:"brief",document_revision:0,input_revision:0,input_digest:hash,capability:video?"short-drama":"series-production",resource_versions:[],estimated_cost:{kind:"known",microunits:0}});await operations().markDispatched({task_session_id:session,expected_revision:1,operation_id:"root_op"});
 let paid:0|1=0;const ledger=()=>new CreationAllowanceLedger({owner:{task_session_id:session,operation_id:"root_op",owner_id:owner},store,operations:operations(),authorize:async()=>{},repairPolicy:async()=>({policy_digest:hash,paid_rounds_granted:paid})}),reservation=(id:string,cost=5)=>({schema_version:1 as const,owner_id:owner,call_id:id,provider_task_id:`task_${"c".repeat(26)}`,capability:"workflow",request_digest:id.padEnd(64,"a"),provider_snapshot_digest:hash,estimated_cost:{kind:"known" as const,microunits:cost}});
 return{root,store,ledger,operations,reservation,grant:()=>{paid=1;},close:()=>rm(root,{recursive:true,force:true})};
}
it("reserves concurrent original calls under one native root CAS and never dispatches an unknown replay",async()=>{
 const f=await fixture();try{await Promise.all([f.ledger().reserve(f.reservation("a"),signal),f.ledger().reserve(f.reservation("b"),signal)]);const replay=await f.ledger().reserve(f.reservation("a"),signal);expect(replay.dispatch).toBe(false);const calls=(await f.ledger().snapshot(signal)).calls;expect(calls).toHaveLength(2);expect(new Set(calls.map(call=>call.call_id)).size).toBe(2);await expect(f.ledger().reserve({...f.reservation("a"),request_digest:"f".repeat(64)},signal)).rejects.toThrow();}finally{await f.close();}
});
it("retains the estimated cost when an unknown outcome reports zero charge", async () => {
  const f = await fixture(8, 8);
  try {
    const reservation = f.reservation("a", 5);
    await f.ledger().reserve(reservation, signal);
    await f.ledger().settle({
      schema_version: 1, owner_id: owner, call_id: reservation.call_id,
      request_digest: reservation.request_digest, status: "unknown", actual_cost_microunits: 0,
    }, signal);
    expect((await f.ledger().snapshot(signal)).reserved_cost_microunits).toBe(5);
    await expect(f.ledger().reserve(f.reservation("b", 4), signal)).resolves.toMatchObject({ dispatch: true });
    expect(await f.ledger().snapshot(signal)).toMatchObject({
      reserved_cost_microunits: 9,
      calls: [{ call_id: "a", cost: 5, status: "unknown" }, { call_id: "b", cost: 4 }],
    });
  } finally {
    await f.close();
  }
});
it("keeps actual costs after rejecting a call beyond the original call allowance", async () => {
  const f = await fixture(1, 8);
  try {
    const reservation = f.reservation("a", 5);
    await f.ledger().reserve(reservation, signal);
    await f.ledger().settle({
      schema_version: 1, owner_id: owner, call_id: reservation.call_id,
      request_digest: reservation.request_digest, status: "failed", actual_cost_microunits: 12,
    }, signal);
    await expect(f.ledger().reserve(f.reservation("b", 0), signal)).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await f.ledger().snapshot(signal)).toMatchObject({
      reserved_cost_microunits: 12, calls: [{ call_id: "a", cost: 12, status: "failed" }],
    });
  } finally {
    await f.close();
  }
});
it("shares model/research and media calls without a second per-episode allowance",async()=>{
 const f=await fixture(2,20);try{await f.operations().reserveModelCall({task_session_id:session,call_id:"research_original",kind:"auxiliary",request_digest:hash,model_digest:hash,estimated_cost:{kind:"known",microunits:2}});await f.ledger().reserve(f.reservation("a"),signal);await expect(f.ledger().reserve(f.reservation("b"),signal)).rejects.toThrow();expect((await f.ledger().snapshot(signal)).calls).toHaveLength(2);}finally{await f.close();}
});
it("persists cumulative repair limits across ledger recreation and leaves paid repair at zero without a native grant",async()=>{
 const f=await fixture();try{const repair=(id:string)=>({schema_version:1 as const,owner_id:owner,operation_id:id,kind:"local" as const,media_nodes:[]});await f.ledger().reserveRepair(repair("local_A"),signal);await f.ledger().reserveRepair(repair("local_B"),signal);await expect(f.ledger().reserveRepair(repair("local_C"),signal)).rejects.toThrow("production_repair_local_limit");await expect(f.ledger().reserveRepair({...repair("paid_A"),kind:"paid",media_nodes:["clip_1"]},signal)).rejects.toThrow("production_repair_paid_not_granted");}finally{await f.close();}
 const g=await fixture();try{g.grant();const repair={schema_version:1 as const,owner_id:owner,operation_id:"paid_A",kind:"paid" as const,media_nodes:["voice_B","clip_B","lip_B"]};await expect(g.ledger().reserveRepair({...repair,media_nodes:[...repair.media_nodes,"board_B"]},signal)).rejects.toThrow("production_repair_impact_required");await g.ledger().reserveRepair(repair,signal);await g.ledger().reserveRepair(repair,signal);await expect(g.ledger().reserveRepair({...repair,operation_id:"paid_B"},signal)).rejects.toThrow("production_repair_paid_limit");}finally{await g.close();}
});
it("settles an original call idempotently and counts an unpriced call against the allowance", async () => {
  const f = await fixture(2);
  try {
    const reservation = f.reservation("a");
    await f.ledger().reserve(reservation, signal);
    const outcome = {
      schema_version: 1 as const, owner_id: owner, call_id: reservation.call_id,
      request_digest: reservation.request_digest, status: "failed" as const, actual_cost_microunits: 3,
    };
    await f.ledger().settle(outcome, signal);
    await f.ledger().settle(outcome, signal);
    expect(await f.ledger().snapshot(signal)).toMatchObject({ reserved_cost_microunits: 3, calls: [{ call_id: "a" }] });
    await expect(f.ledger().reserve({ ...f.reservation("b"), estimated_cost: { kind: "unknown" } }, signal))
      .resolves.toMatchObject({ dispatch: true, call: { estimated_cost: { kind: "unknown" } } });
    await expect(f.ledger().reserve(f.reservation("c", 0), signal)).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect(await f.ledger().snapshot(signal)).toMatchObject({ reserved_cost_microunits: 3, calls: [{ call_id: "a" }, { call_id: "b" }] });
  } finally {
    await f.close();
  }
});
it("allows series stage progress only while the original root document remains unchanged",async()=>{
 const f=await fixture();try{const state=(await f.store.get(session))!;state.session.current_stage="assets";state.revision++;expect(await f.store.save(state,state.revision-1)).toBe(true);expect((await f.ledger().reserve(f.reservation("a"),signal)).dispatch).toBe(true);const changed=(await f.store.get(session))!;changed.document.revision++;changed.revision++;expect(await f.store.save(changed,changed.revision-1)).toBe(true);await expect(f.ledger().reserve(f.reservation("b"),signal)).rejects.toThrow();}finally{await f.close();}
});
it("charges a sealed repair against the completed original root without reopening it or creating another allowance",async()=>{
 const f=await fixture(2,20);try{
  f.grant();await f.ledger().reserveRepair({schema_version:1,owner_id:owner,operation_id:"voice_revision",kind:"paid",media_nodes:["speech_B","video_B"],input_digest:hash},signal);const state=(await f.store.get(session))!,operation=state.operations[0]!;operation.status="succeeded";operation.outcome={status:"succeeded",provider_receipt:`task_${"r".repeat(26)}`,artifacts:[]};operation.provider_receipt=`task_${"r".repeat(26)}`;state.document.revision++;state.session.phase="completed";state.session.current_stage="final";const revision={schema_version:1,id:"d".repeat(64),request:{schema_version:1,task_session_id:session,expected_revision:state.revision,operation_id:"voice_revision",action_id:"voice_action",kind:"voice",episode_id:"E2",change_digest:hash},request_digest:hash,scope:{root_task_id:operation.provider_receipt,work_id:state.document.id,parent_allowance_id:owner,snapshot_digest:hash,paid_rounds_granted:1,media_nodes:["speech_B","video_B"],effect:{task_id:`task_${"c".repeat(26)}`,operation_id:"voice_revision",admission_digest:hash}},status:"reserved",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};state.production_revision_attempts=[revision as never];state.revision++;await f.store.save(state,state.revision-1);
  const call=(id:string,node_id:string)=>{const {schema_version:_schema,owner_id:_owner,call_id,...identity}=f.reservation(id);return{...identity,task_session_id:session,operation_id:"root_op",call_id,production_revision:{attempt_id:revision.id,node_id}};};let verifications=0;const verify=async()=>{verifications++;};await f.operations().reserveProductionRevisionCall(call("a","speech_B"),verify);await f.operations().reserveProductionRevisionCall(call("b","video_B"),verify);await expect(f.operations().reserveProductionRevisionCall(call("c","video_B"),verify)).rejects.toThrow();await expect(f.operations().reserveProductionRevisionCall(call("d","foreign"),verify)).rejects.toThrow();await expect(f.operations().reserveProductionRevisionCall({...call("e","speech_B"),provider_task_id:`task_${"x".repeat(26)}`},verify)).rejects.toThrow();expect((await f.store.get(session))!.operations[0]!.status).toBe("succeeded");expect((await f.ledger().snapshot(signal)).calls).toHaveLength(2);expect(verifications).toBeGreaterThanOrEqual(2);await expect(f.operations().reserveProviderCall(call("f","video_B"))).rejects.toThrow();
 }finally{await f.close();}
});
it.each([[3,100],[100,20]])('counts delegated single-episode repair SDK calls once with limits %i/%i',async(maxCalls,maxCost)=>{
 const f=await fixture(maxCalls,maxCost,true);try{const rootTask=`task_${'r'.repeat(26)}`,actorTask=`task_${'c'.repeat(26)}`;f.grant();await f.ledger().reserve({...f.reservation('a'),provider_task_id:rootTask},signal);await f.ledger().reserveRepair({schema_version:1,owner_id:owner,operation_id:'voice_revision',kind:'paid',media_nodes:['speech_B','video_B'],input_digest:hash},signal);const state=(await f.store.get(session))!,operation=state.operations[0]!;operation.status='succeeded';operation.outcome={status:'succeeded',provider_receipt:rootTask,artifacts:[]};operation.provider_receipt=rootTask;state.operations.push({...operation,id:'voice_revision',status:'running',observed_cost_microunits:10,provider_receipt:actorTask,provider_calls:undefined,outcome:{status:'running',provider_receipt:actorTask,actual_cost_microunits:10},estimated_cost:{kind:'known',microunits:0}});delete state.operations.at(-1)!.provider_calls;const attempt={schema_version:1,id:'d'.repeat(64),request:{schema_version:1,task_session_id:session,expected_revision:state.revision,operation_id:'voice_revision',action_id:'voice_action',kind:'voice',change_digest:hash},request_digest:hash,scope:{root_task_id:rootTask,work_id:state.document.id,parent_allowance_id:owner,snapshot_digest:hash,paid_rounds_granted:1,media_nodes:['speech_B','video_B'],effect:{task_id:actorTask,operation_id:'voice_revision',admission_digest:hash}},status:'reserved',created_at:clock.now().toISOString(),updated_at:clock.now().toISOString()};state.production_revision_attempts=[attempt as never];state.revision++;await f.store.save(state,state.revision-1);for(const [id,node_id]of [['b','speech_B'],['c','video_B']] as const){const{schema_version:_schema,owner_id:_owner,call_id,...identity}=f.reservation(id);await f.operations().reserveProductionRevisionCall({...identity,task_session_id:session,operation_id:'root_op',call_id,production_revision:{attempt_id:attempt.id,node_id}},async()=>{});}expect((await f.ledger().snapshot(signal)).calls).toHaveLength(3);expect((await f.ledger().snapshot(signal)).reserved_cost_microunits).toBe(15);
 }finally{await f.close();}
});
