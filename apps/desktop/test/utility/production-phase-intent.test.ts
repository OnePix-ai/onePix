import {expect,it} from "vitest";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import * as api from "../../src/utility/composition/production-phase-intent.js";
it("requires genuine consumed original feedback and refuses any newer user intent or control",()=>{
 const h=phaseFeedbackFixture();expect(api.assertProductionPhaseIntent).toBeTypeOf("function");
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,h.state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:h.proof.request_event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 h.append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,text:"Current preview",verified_previews:[]},2);
 const state={...h.state,receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2}],production_phase:{...h.state.production_phase,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id},receipt_revision:2}]}};
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).not.toThrow();
 h.append({type:"user.message",text:"New unconsumed instruction"});expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
});

it("consumes only a completed maintenance conversation bound to the original pending pipeline action",async()=>{
 const {compositionDigest:hash}=await import("../../src/utility/media/creation-composition-authority.js"),{catalogFixture}=await import("../../../../packages/agent-contracts/test/creation-catalog-fixture.js");
 const h=phaseFeedbackFixture();
 h.append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:h.proof.request_event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 h.append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,text:"Current preview",verified_previews:[]},2);
 const state={...h.state,revision:2,document:h.proposed,receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2}],production_phase:{...h.state.production_phase,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id},receipt_revision:2}]}};
 const user=h.append({type:"user.message",text:"Explain the source material without revising this preview."},2),outer=h.events.find(event=>event.event_id===h.parent.source.action_event_id)!;
 const run={continuation_id:"continuation",conversation_id:"maintenance"};
 h.append({type:"conversation.start",...run,binding:{outer_action:{event_id:outer.event_id,operation_id:h.parent.operation_id,digest:hash(outer)},message_event_id:user.event_id,message_sequence:user.sequence,message_digest:hash(user),state_revision:2,work_digest:hash(state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(state.session.pending_review),policy_digest:hash("policy"),model_digest:h.parent.source.model_digest,phase:"awaiting_review"}},2);
 const request=h.append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]},2);
 const decision=h.append({type:"model.decision",...run,request_event_id:request.event_id,decision:{schema_version:2,type:"reply",assistant_message:"The preview is unchanged",rolling_summary:"Answered"}},2);
 h.append({type:"assistant.response",...run,decision_event_id:decision.event_id,text:"The preview is unchanged",verified_previews:[]},2);
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"conversation.finish",...run,reason:"reply"},2);
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).not.toThrow();
 const corrupt=structuredClone(h.events),start=corrupt.find(event=>event.payload.type==="conversation.start")!;
 if(start.payload.type==="conversation.start")start.payload.binding.outer_action!.operation_id="unrelated_pipeline";
 expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,corrupt,h.head())).toThrow("production_phase_unconsumed_intent");
 h.append({type:"user.message",text:"New direction"},2);expect(()=>api.assertProductionPhaseIntent(h.parent as never,state as never,h.events,h.head())).toThrow("production_phase_unconsumed_intent");
});


async function consumedAdoptedFeedback(){
 const {creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts"),{compositionDigest:hash}=await import("../../src/utility/media/creation-composition-authority.js"),{catalogFixture}=await import("../../../../packages/agent-contracts/test/creation-catalog-fixture.js");
 const h=phaseFeedbackFixture(),rows=h.events.slice(0,5),user=rows.at(-1)!,outer=rows[3]!;
 let journalHead:import("@onepix/agent-contracts").CreationJournalHeadV2|undefined;
 const append=(payload:unknown,document_revision=1,event_id=`adopted_${rows.length}`)=>{const event=creationJournalEventSchema.parse({...user,event_id,sequence:rows.length,document_revision,stage:payload&&typeof payload==="object"&&"type"in payload&&payload.type==="control.notice"?"final":user.stage,payload});rows.push(event);if(journalHead)journalHead=reduceCreationJournal(journalHead,event);return event;};
 const run={continuation_id:"continuation",conversation_id:"adopted_feedback"};
 append({type:"conversation.start",...run,binding:{outer_action:{event_id:outer.event_id,operation_id:h.parent.operation_id,digest:hash(outer)},message_event_id:user.event_id,message_sequence:user.sequence,message_digest:hash(user),state_revision:1,work_digest:hash(h.state.document),scope_digest:hash({scope:"global",project_id:null}),review_digest:hash(h.state.session.pending_review),policy_digest:hash("policy"),model_digest:h.parent.source.model_digest,phase:"awaiting_review"}});
 const model=append({type:"model.request",...run,resource_catalog:catalogFixture(0),applied_resources:[]});
 const decision=h.events[6]!;if(decision.payload.type!=="phase.feedback.decision")throw Error("fixture");
 const adopted=append({type:"model.decision",...run,request_event_id:model.event_id,decision:decision.payload.decision});
 const request=h.events[5]!;if(request.payload.type!=="phase.feedback.request")throw Error("fixture");
 append({...request.payload,adopted_conversation_id:run.conversation_id,adopted_decision_event_id:adopted.event_id},1,request.event_id);
 append(decision.payload,1,decision.event_id);append(h.events[7]!.payload,1,h.events[7]!.event_id);
 append({type:"phase.feedback.observation",continuation_id:"continuation",request_event_id:request.event_id,operation_id:h.proof.application.operation_id,status:"succeeded",receipt_revision:2},2);
 append({type:"phase.feedback.response",continuation_id:"continuation",request_event_id:request.event_id,decision_event_id:decision.event_id,text:"Current preview",verified_previews:[]},2);
 const review={...h.state.production_phase.review,document_revision:2},state={...h.state,revision:3,document:h.proposed,session:{...h.state.session,current_stage:"final",phase:"working",pending_review:undefined,confirmations:[{...review,confirmed_at:user.timestamp}]},receipts:[{operation_id:h.proof.application.operation_id,revision:2,document_revision:2},{operation_id:"confirm",revision:3,document_revision:2,command_identity:hash({kind:"confirm_review",task_session_id:user.task_session_id,operation_id:"confirm",stage:review.stage,document_revision:2})}],production_phase:{...h.state.production_phase,review,derivations:[{proof:{operation_id:h.proof.application.operation_id,feedback_event_id:h.proof.binding.feedback.event_id,from:{revision:1,digest:hash(h.state.document)},to:{revision:2,digest:hash(h.proposed)}},receipt_revision:2,review}]}};
 journalHead=rows.reduce((value,event)=>reduceCreationJournal(value,event),undefined as import("@onepix/agent-contracts").CreationJournalHeadV2|undefined);
 const head=()=>journalHead!;
 return {h,rows,state,append,head,hash,run};
}
it("consumes adopted feedback through its exact successful derivation without an ordinary reply finish",async()=>{
 const f=await consumedAdoptedFeedback();expect(f.head().continuation?.conversation).toBeUndefined();
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.state as never,f.rows,f.head())).not.toThrow();
});
it.each(["adopted-decision","outer-action","feedback-response","receipt","unknown","new-user"])("rejects invalid adopted feedback proof: %s",async defect=>{
 const f=await consumedAdoptedFeedback();
 if(defect==="adopted-decision"){const e=f.rows.find(e=>e.payload.type==="phase.feedback.request")!;if(e.payload.type==="phase.feedback.request")e.payload.adopted_decision_event_id="foreign";}
 if(defect==="outer-action"){const e=f.rows.find(e=>e.payload.type==="conversation.start")!;if(e.payload.type==="conversation.start")e.payload.binding.outer_action!.operation_id="foreign";}
 if(defect==="feedback-response")f.rows.pop();
 if(defect==="receipt")f.state.receipts=[];
 if(defect==="unknown"){const e=f.rows.find(e=>e.payload.type==="phase.feedback.observation")!;if(e.payload.type==="phase.feedback.observation")e.payload.status="unknown";}
 if(defect==="new-user")f.append({type:"user.message",text:"New instructions"},2);
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.state as never,f.rows,{...f.head(),continuation:{...f.head().continuation!,conversation:undefined,phase_feedback:undefined}})).toThrow("production_phase_unconsumed_intent");
});
it("accepts only the original host Continue bound to the exact confirmed phase receipt",async()=>{
 const f=await consumedAdoptedFeedback(),request={schema_version:1,task_session_id:f.rows[0]!.task_session_id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:3,document_revision:2};
 f.append({type:"control.notice",text:`Continue creation: ${JSON.stringify(request,Object.keys(request).sort())}`},2,`control_${f.hash(request.operation_id)}`);
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.state as never,f.rows,f.head())).not.toThrow();
});
it.each(["event-id","task","document","stale-revision","extra-field","receipt","unconfirmed","cancel","unknown-slot","new-user","reused"])("refuses invalid Continue phase proof: %s",async defect=>{
 const f=await consumedAdoptedFeedback(),request={schema_version:1,task_session_id:f.rows[0]!.task_session_id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:3,document_revision:2};
 if(defect==="task")request.task_session_id=`task_session_${"b".repeat(26)}`;
 if(defect==="document")request.document_revision=1;
 if(defect==="stale-revision")request.expected_revision=2;
 const value=defect==="extra-field"?{...request,scope:"global"}:request;
 const event=f.append({type:"control.notice",text:`Continue creation: ${JSON.stringify(value,Object.keys(value).sort())}`},2,defect==="event-id"?"forged":`control_${f.hash(request.operation_id)}`);
 if(defect==="receipt")f.state.receipts=f.state.receipts.filter(r=>r.operation_id!=="confirm");
 if(defect==="unconfirmed")f.state.session.confirmations=[];
 if(defect==="cancel")f.append({type:"control.notice",text:"The user cancelled future progression."},2);
 if(defect==="new-user")f.append({type:"user.message",text:"Use a different scene"},2);
 if(defect==="reused")f.rows.push({...event,event_id:"reused",sequence:f.rows.length});
 const head=f.head();
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.state as never,f.rows,defect==="unknown-slot"?{...head,continuation:{...head.continuation!,active_request:{event_id:"unknown",status:"unknown"}}} as never:head)).toThrow("production_phase_unconsumed_intent");
});

it("retains exact consumed Continue authority after the original operation finished successfully",async()=>{
 const f=await consumedAdoptedFeedback(),request={schema_version:1,task_session_id:f.rows[0]!.task_session_id,operation_id:`task_session_operation_${"c".repeat(26)}`,expected_revision:3,document_revision:2};
 f.append({type:"control.notice",text:`Continue creation: ${JSON.stringify(request,Object.keys(request).sort())}`},2,`control_${f.hash(request.operation_id)}`);
 const head={...f.head(),continuation:{...f.head().continuation!,status:"finished" as const,active_action:undefined,active_decision:undefined}};
 const state={...f.state,operations:[{id:f.h.parent.operation_id,status:"succeeded",outcome:{status:"succeeded"}}]};
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,state as never,f.rows,head)).not.toThrow();
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,{...state,operations:[{id:f.h.parent.operation_id,status:"failed",outcome:{status:"failed"}}]} as never,f.rows,head)).toThrow("production_phase_unconsumed_intent");
});

async function rejectedFeedback(application:boolean,notice:boolean){
 const {recordPhaseFeedbackRejection,CreationPhaseFeedbackRejection}=await import("@onepix/agent-execution");
 const {creationJournalEventSchema,reduceCreationJournal}=await import("@onepix/agent-contracts");
 const h=phaseFeedbackFixture(),rows=h.events.slice(0,application?undefined:-1);
 let head=rows.reduce((current,event)=>reduceCreationJournal(current,event),undefined as import("@onepix/agent-contracts").CreationJournalHeadV2|undefined)!;
 const append=(payload:unknown)=>{const event=creationJournalEventSchema.parse({...rows.at(-1)!,event_id:`rejected_${rows.length}`,sequence:head.event_count,payload});head=reduceCreationJournal(head,event);rows.push(event);return event;};
 if(notice)append({type:"control.notice",text:"Creation capability unavailable: production_plan_target_expansion_denied"});
 await recordPhaseFeedbackRejection({
  journal:{readHead:async()=>head,append:async(event:import("@onepix/agent-contracts").CreationJournalEventV2,expected:number|null)=>{expect(expected).toBe(head.revision);head=reduceCreationJournal(head,event);rows.push(event);return{appended:true,event,head};}} as never,
  sessions:{get:async()=>h.state} as never,clock:{now:()=>new Date(rows[0]!.timestamp)},
  task_session_id:rows[0]!.task_session_id,continuation_id:"continuation",request_event_id:h.proof.request_event_id,decision_event_id:h.proof.decision.event_id,
  ...(application?{operation_id:h.proof.application.operation_id}:{}),binding:h.proof.binding,
  rejection:new CreationPhaseFeedbackRejection(application?"production_plan_candidate_pins_changed":"production_plan_target_expansion_denied"),signal:new AbortController().signal,
 });
 return{h,rows,head:()=>head,append};
}
it.each([true,false])("consumes an exact known rejected feedback without a derivation or spending again: application=%s",async application=>{
 const f=await rejectedFeedback(application,!application);
 expect(f.head().continuation!.phase_feedback).toBeUndefined();
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.h.state as never,f.rows,f.head())).not.toThrow();
 expect(f.h.state.production_phase.derivations).toEqual([]);
});
it.each(["unknown","missing-response","foreign-reason","failure-id","response-id","foreign-notice","new-user","receipt","binding-model"] as const)("keeps a rejected-feedback boundary closed when proof is incomplete: %s",async defect=>{
 const f=await rejectedFeedback(true,false);
 const failed=f.rows.find(event=>event.payload.type==="phase.feedback.observation")!;
 if(failed.payload.type!=="phase.feedback.observation")throw Error("fixture");
 if(defect==="unknown")failed.payload.status="unknown";
 if(defect==="missing-response")f.rows.pop();
 if(defect==="foreign-reason")failed.payload.message="renderer outcome unavailable";
 if(defect==="failure-id")failed.event_id="foreign_failure";
 if(defect==="response-id")f.rows.at(-1)!.event_id="foreign_response";
 if(defect==="foreign-notice")f.append({type:"control.notice",text:"Changed execution selections"});
 if(defect==="new-user")f.append({type:"user.message",text:"New requested work"});
 if(defect==="receipt")Object.assign(f.h.state,{receipts:[{operation_id:f.h.proof.application.operation_id,revision:2,document_revision:2}]});
 if(defect==="binding-model"){const request=f.rows.find(event=>event.payload.type==="phase.feedback.request")!;if(request.payload.type==="phase.feedback.request")request.payload.binding.model_digest="f".repeat(64);}
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.h.state as never,f.rows,f.head())).toThrow("production_phase_unconsumed_intent");
});
it("never consumes a matching-looking failure notice without the exact closed preflight rejection",async()=>{
 const f=await rejectedFeedback(false,true),failure=f.rows.find(event=>event.payload.type==="phase.feedback.failure")!;
 failure.event_id="foreign_failure";
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.h.state as never,f.rows,f.head())).toThrow("production_phase_unconsumed_intent");
});

it.each(["failure-id","response-id","binding-model","foreign-reason","missing-response"] as const)("does not fall back to legacy failure consumption after strict no-app proof rejects: %s",async defect=>{
 const f=await rejectedFeedback(false,false);
 const failure=f.rows.find(event=>event.payload.type==="phase.feedback.failure")!;
 if(defect==="failure-id")failure.event_id="foreign_failure";
 if(defect==="response-id")f.rows.at(-1)!.event_id="foreign_response";
 if(defect==="binding-model"){const request=f.rows.find(event=>event.payload.type==="phase.feedback.request")!;if(request.payload.type==="phase.feedback.request")request.payload.binding.model_digest="f".repeat(64);}
 if(defect==="foreign-reason"&&failure.payload.type==="phase.feedback.failure")failure.payload.message="external outcome unknown";
 if(defect==="missing-response")f.rows.pop();
 expect(()=>api.assertProductionPhaseIntent(f.h.parent as never,f.h.state as never,f.rows,f.head())).toThrow("production_phase_unconsumed_intent");
});

it("retains approved short-drama checkpoint authority for the exact original Continue command", async () => {
  const { compositionDigest: digest } = await import("../../src/utility/media/creation-composition-authority.js");
  const h = phaseFeedbackFixture();
  const parent = {
    ...h.parent,
    source: { kind: "approved_plan" },
    request: { ...h.parent.request, pipeline_id: "short-drama" },
    input_revision: 1,
    intent_journal_revision: 0,
  };
  const state = {
    ...h.state,
    revision: 9,
    operations: [{ id: parent.operation_id, status: "dispatched", stage: "rough_cut", dispatched_at: "2026-10-01T00:00:01Z" }],
    receipts: [{ operation_id: `approve_${digest(parent.operation_id)}`, revision: 7, document_revision: 1 }],
    production_phase: {
      ...h.state.production_phase,
      checkpoint: { ...h.state.production_phase.checkpoint, updated_at: "2026-10-01T00:00:03Z" },
      proof: { ...h.state.production_phase.proof, original_document_revision: 1 },
    },
  };
  const request = {
    document_revision: 1,
    expected_revision: 8,
    operation_id: `task_session_operation_${"c".repeat(26)}`,
    schema_version: 1,
    task_session_id: parent.task_session_id,
  };
  const command = {
    ...h.events[0]!,
    timestamp: "2026-10-01T00:00:02Z",
    event_id: `control_${digest(request.operation_id)}`,
    payload: { type: "control.notice" as const, text: `Continue creation: ${JSON.stringify(request)}` },
  };
  const head = { ...h.head(), revision: 1, event_count: 1 };
  const verify = (events: typeof h.events, current = state, journal = head) =>
    api.assertProductionPhaseIntent(parent as never, current as never, events, journal);
  expect(() => verify([command])).not.toThrow();
  expect(() => verify([{ ...command, timestamp: "2026-10-01T00:00:04Z" }])).toThrow("production_phase_unconsumed_intent");
  expect(() => verify([command], { ...state, receipts: [] })).toThrow("production_phase_unconsumed_intent");
  expect(() => verify([command, {
    ...command,
    sequence: 1,
    event_id: "new_intent",
    payload: { type: "user.message", text: "Change the scene" },
  }], state, { ...head, revision: 2, event_count: 2 })).toThrow("production_phase_unconsumed_intent");
});

it.each(["approved_plan","direct"] as const)("retains %s short-drama production only for the original local resume receipt", async kind => {
  const {compositionDigest:digest}=await import("../../src/utility/media/creation-composition-authority.js");
  const h=phaseFeedbackFixture();
  const pipelineRequest={...h.parent.request,pipeline_id:"short-drama"};
  const parent={...h.parent,source:{kind},request:pipelineRequest,input_digest:digest(pipelineRequest),intent_journal_revision:0};
  const state={...h.state,revision:9,
    operations:[{id:parent.operation_id,status:"running",dispatched_at:"2026-10-01T00:00:01Z"}],
    production_phase:{...h.state.production_phase,
      proof:{...h.state.production_phase.proof,request_digest:parent.input_digest},
      production:{work:{id:h.state.document.id,revision:h.state.document.revision}},
    },
  };
  const request={schema_version:1,task_session_id:parent.task_session_id,operation_id:`task_session_operation_${"d".repeat(26)}`,
    expected_revision:8,document_revision:state.document.revision};
  const receipt={...h.events[0]!,event_id:`control_${digest(request.operation_id)}`,timestamp:"2026-10-01T00:00:02Z",
    payload:{type:"local.production.resume.accepted" as const,request_digest:digest(request),position_digest:digest("stopped"),
      operation_id:request.operation_id,expected_revision:request.expected_revision,task_id:parent.task_id,
      pipeline_operation_id:parent.operation_id,admission_digest:digest(parent)},
  };
  const verify=(events:typeof h.events)=>api.assertProductionPhaseIntent(parent as never,state as never,events,
    {...h.head(),revision:events.length,event_count:events.length});
  expect(()=>verify([receipt])).not.toThrow();
  for(const invalid of [
    {...receipt,event_id:"different_receipt"},
    {...receipt,document_revision:receipt.document_revision+1},
    {...receipt,payload:{...receipt.payload,task_id:"task_foreign"}},
    {...receipt,payload:{...receipt.payload,pipeline_operation_id:"foreign_pipeline"}},
    {...receipt,payload:{...receipt.payload,admission_digest:digest("foreign")}},
    {...receipt,payload:{...receipt.payload,request_digest:digest("changed")}},
    {...receipt,payload:{...receipt.payload,position_digest:"malformed"}},
  ])expect(()=>verify([invalid])).toThrow("production_phase_unconsumed_intent");
  expect(()=>verify([receipt,{...receipt,sequence:1,event_id:"new_intent",payload:{type:"user.message",text:"Change the scene"}}]))
    .toThrow("production_phase_unconsumed_intent");
});
