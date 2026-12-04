import {expect,it,vi} from "vitest";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
import {packagedCreationFixture} from "./packaged-creation-fixture.js";
import {intentDigest} from "../../src/utility/task-session/creation-intent.js";

const oldStyle={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"1e51263cca16bc9bc818d5ce85d3b7c6c5aa831e4fdaa56519f9783cab605ac2"};
const originalDeadlineMs = 220_000;
const historicalTestTimeoutMs = originalDeadlineMs + 40_000;
it.each(["new_intent","send","adopted_send","unavailable","tampered","review"] as const)("keeps historical chat maintenance read-only and prepares only an explicit pending intent (%s)",async(action)=>{
 const f=await packagedCreationFixture({originalDeadlineMs});let passed=false;
 try{
  const forbidden=async()=>{throw Error("No planning or paid generation is authorized by this test");};
  const service=new CreationTaskSessionService({entry:f.entry,metadata:f.metadata,clock:f.clock,planner:{get:async()=>undefined,plan:forbidden,recoverGenerate:forbidden,approve:forbidden,reject:forbidden,cancel:forbidden}});
  const id=`task_session_${"o".repeat(26)}`,composition={schema_version:3 as const,source_selections:{knowledge:[],skills:[],style:{schema_version:1 as const,preset:oldStyle}}};
  const originalResources=f.entry.dependencies.resources!;
  f.entry.dependencies.resources={...originalResources,resolve:async()=>{throw Error("held_original_readiness");}};
  await expect(service.createAgent({schema_version:1,task_session_id:id,idempotency_key:`task_session_operation_${"o".repeat(26)}`,display_title:"Preserved conversation",output_policy:"global",agent_composition:composition})).rejects.toThrow("held_original_readiness");
  f.entry.dependencies.resources=originalResources;
  const initialization=await f.entry.initializations.get(id);let state=(await f.entry.sessions.get(id))!;
  await f.entry.sessions.reviseDocument({task_session_id:id,operation_id:action==="adopted_send"?`readiness_bind_${intentDigest(id).slice(0,40)}`:"retained_original_work",expected_revision:state.revision,document:{...state.document,revision:state.document.revision+1,resource_bindings:[{ref:oldStyle}]}});
  state=(await f.entry.sessions.get(id))!;
  const before=f.stats();await service.initialize();
  expect((await service.get({schema_version:1,task_session_id:id})).creation_readiness?.status).toBe(action==="adopted_send"?"ready":"resource_preparation_pending");
  {
    const context=await f.access.resolve((await f.metadata.get(id))!,{purpose:"context",original:state.session,...(action==="adopted_send"?{}:{boundResources:[{ref:oldStyle}]}),signal:f.consumer.signal});
    expect(context.diagnostics).toContain("style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue");expect(context.pages).toEqual([]);
  }
  expect(f.stats()).toEqual(before);
  const request={schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"n".repeat(26)}`,expected_revision:state.revision,document_revision:state.document.revision,expected_metadata_revision:0,message:"Continue the original work",agent_composition:composition,creation_authorization:{schema_version:1 as const,execution_policy:{mode:"interactive" as const},capabilities:["creation.compose" as const],budget:{max_calls:3,cost_policy:{kind:"unknown_allowed" as const}}}};
  if(action!=="new_intent"&&action!=="adopted_send"){
    f.entry.dependencies.resources={...originalResources,resolve:async()=>{throw Error("held_original_readiness");}};
    await expect(service.creationNewIntent(request,f.consumer.signal)).rejects.toThrow("held_original_readiness");f.entry.dependencies.resources=originalResources;
  }
  const originalIntent=action!=="new_intent"&&action!=="adopted_send"?(await import("../../src/utility/task-session/creation-intent.js")).currentCreationIntent(f.entry,id):undefined;
  if(action==="unavailable"){
    vi.spyOn(f.stylePreparation.options.bridge,"render").mockRejectedValue(Error("renderer_outcome_unknown"));
    await expect(service.creationNewIntent(request,f.consumer.signal)).rejects.toThrow("recover its original operation");
  }
  if(action==="tampered")f.entry.dependencies.resources={...originalResources,resolve:async()=>{throw Error("creation_resource_preparation_owner_changed");}};
  if(action==="review"){
    const current=(await f.entry.sessions.get(id))!;
    await f.entry.sessions.submitReview({task_session_id:id,expected_revision:current.revision,operation_id:"preserved_review",stage:current.session.current_stage,document_revision:current.document.revision,artifacts:[],summary:"Review remains pending"});
  }
  const send={schema_version:1 as const,task_session_id:id,expected_revision:(await f.metadata.get(id))!.revision,idempotency_key:`task_session_operation_${"s".repeat(26)}`,message:"Continue"};
  if(action==="tampered"){
    await expect(service.send(send,f.consumer.signal)).rejects.toThrow("creation_resource_preparation_owner_changed");expect(f.stats().calls).toBe(0);passed=true;return;
  }
  const result=action==="new_intent"?await service.creationNewIntent(request,f.consumer.signal):await service.send(send,f.consumer.signal);
  if(action==="review"){
    expect(result.creation_readiness?.status).toBe("resource_preparation_pending");expect((await f.entry.sessions.get(id))!.session.pending_review?.id).toBe("preserved_review");expect(f.stats()).toEqual(before);passed=true;return;
  }
  if(action==="unavailable"){
    expect(result.creation_readiness?.status).toBe("resource_preparation_pending");expect(f.stats().renders).toBeGreaterThan(0);expect(f.stats().calls).toBe(0);
    const attempted=f.stats();await service.send({...send,idempotency_key:`task_session_operation_${"t".repeat(26)}`},f.consumer.signal);expect(f.stats().renders).toBe(attempted.renders);expect(f.stats().calls).toBe(0);passed=true;return;
  }
  expect(result.creation_readiness?.status).toBe("ready");expect(result.creation_document?.resource_bindings).toEqual([{ref:oldStyle}]);expect(f.stats().calls).toBe(0);
  if(action==="adopted_send"){
    // Ordinary maintenance cannot re-run an already adopted preparation. A new
    // explicit production intent must obtain its own exact rendering proof.
    expect(f.stats()).toEqual(before);
    const current=(await f.entry.sessions.get(id))!;expect(current.document).toEqual(state.document);expect(current.receipts).toEqual(state.receipts);
    expect((await f.access.resolve((await f.metadata.get(id))!,{purpose:"context",original:current.session,signal:f.consumer.signal})).styleRoot).toEqual(oldStyle);
    const fresh=await service.creationNewIntent({...request,expected_revision:current.revision,document_revision:current.document.revision,expected_metadata_revision:(await f.metadata.get(id))!.revision},f.consumer.signal);
    expect(fresh.creation_readiness?.status).toBe("ready");expect(fresh.creation_document?.resource_bindings).toEqual([{ref:oldStyle}]);
  }
  expect(f.stats().renders).toBeGreaterThan(0);expect(f.stats().calls).toBe(0);
  expect(await f.entry.initializations.get(id)).toEqual(initialization);if(originalIntent)expect((await (await import("../../src/utility/task-session/creation-intent.js")).currentCreationIntent(f.entry,id))?.grant).toEqual((await originalIntent)?.grant);const complete=f.stats();await service.get({schema_version:1,task_session_id:id});expect(f.stats()).toEqual(complete);passed=true;
 }finally{vi.restoreAllMocks();await f.close(passed);}
// These cases perform fresh package initialization and real representative-media
// publication; keep a bounded original lifetime plus a separate drain margin.
},historicalTestTimeoutMs);
