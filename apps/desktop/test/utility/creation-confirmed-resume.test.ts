import {expect,it,vi} from "vitest";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {compositionDigest as digest} from "../../src/utility/media/creation-composition-authority.js";
import {confirmedCreationResume} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-confirmed-resume.js";
function fixture(){
 const h=phaseFeedbackFixture(),phase=h.state.production_phase,document={...h.proposed,revision:4},review={...phase.review,id:"confirmed_latest",document_revision:4};
 const operation={id:h.parent.operation_id,status:"running",dispatched_at:"2026-10-26T08:00:00Z",input_digest:h.parent.input_digest,provider_calls:[] as {status:string}[]};
 const state={...h.state,revision:31,document,operations:[operation],session:{...h.state.session,phase:"working",confirmations:[{...review,confirmed_at:"2026-10-26T08:33:49Z"}],pending_review:undefined},production_phase:{...phase,review,derivations:[{proof:{to:{revision:4,digest:digest(document)}}}]}};
 const waiting={task_id:h.parent.task_id,status:"awaiting_review",origin:{kind:"creation",task_session_id:h.parent.task_session_id,operation_id:h.parent.operation_id},review:{phase_id:phase.proof.phase_id,stage:"rough_cut",checkpoint_digest:phase.proof.checkpoint_digest,request_digest:phase.proof.request_digest,work:{id:document.id,revision:phase.proof.prepared_document_revision}}};
 const head=h.head()!;delete head.continuation!.phase_feedback;
 const entry={sessions:{get:async()=>structuredClone(state)},originalAdmission:vi.fn(async()=>h.parent),dependencies:{tasks:{loadRun:async()=>waiting},phaseResume:vi.fn()},journal:{readHead:async()=>structuredClone(head),visit:async(_id:string,visit:(event:typeof h.events[number])=>void)=>{h.events.filter(event=>event.sequence<4).forEach(visit);}}};
 return {h,state,waiting,head,entry:entry as unknown as Parameters<typeof confirmedCreationResume>[0]};
}
it("proves only the original confirmed paused checkpoint without executing or rewriting it",async()=>{
 const f=fixture(),before=structuredClone(f.state),waiting=structuredClone(f.waiting);
 expect(await confirmedCreationResume(f.entry,f.h.parent.task_session_id)).toBe(f.h.parent.task_id);
 expect(f.state).toEqual(before);expect(f.waiting).toEqual(waiting);
 expect(f.entry.dependencies.phaseResume).not.toHaveBeenCalled();
});
it.each(["unconfirmed","wrong_confirmation","changed_document","paused_revision_changed","foreign_origin","cancelled","unknown_provider","other_unknown","model_unknown","nested","missing_checkpoint","changed_owner"] as const)("keeps %s unavailable for an original resume",async kind=>{
 const f=fixture();
 if(kind==="unconfirmed")f.state.session.confirmations=[];
 if(kind==="wrong_confirmation")f.state.session.confirmations[0]!.document_revision=3;
 if(kind==="changed_document")f.state.document.revision++;
 if(kind==="paused_revision_changed")f.waiting.review.work.revision=f.state.document.revision;
 if(kind==="foreign_origin")f.waiting.origin.operation_id="foreign";
 if(kind==="cancelled")Object.assign(f.state.operations[0]!,{cancel_requested_at:"2026-10-26T08:34:00Z"});
 if(kind==="unknown_provider")f.state.operations[0]!.provider_calls.push({status:"unknown"});
 if(kind==="other_unknown")f.state.operations.push({...f.state.operations[0]!,id:"other",status:"unknown"});
 if(kind==="model_unknown")Object.assign(f.head.continuation!,{active_request:{event_id:"pending",status:"unknown"}});
 if(kind==="nested")Object.assign(f.head.continuation!,{conversation:{conversation_id:"pending"}});
 if(kind==="missing_checkpoint")Object.assign(f.state.production_phase,{checkpoint:undefined});
 if(kind==="changed_owner")f.entry.originalAdmission=async()=>({...f.h.parent,task_session_id:"foreign"}) as Awaited<ReturnType<typeof f.entry.originalAdmission>>;
 expect(await confirmedCreationResume(f.entry,f.h.parent.task_session_id)).toBeUndefined();
});
function producerFixture(){
 const f=fixture(),parent=f.h.parent,pipeline="asset-preparation" as const;
 if("kind"in parent.request)throw Error("pipeline_fixture_required");
 parent.request={...parent.request,pipeline_id:pipeline} as typeof parent.request;
 parent.input_digest=digest(parent.request);
 const proof={schema_version:1 as const,pipeline_id:pipeline,operation_id:parent.operation_id,task_id:parent.task_id,phase_id:"producer_confirmed",stage:"brief" as const,request_digest:parent.input_digest,checkpoint_digest:"b".repeat(64),work:{id:f.state.document.id,revision:f.state.document.revision,digest:digest(f.state.document)},resources:[],artifacts:[],summary:"Review the original sources"};
 const state={...f.state,production_phase:undefined,pipeline_stage_review:proof,session:{...f.state.session,confirmations:[{id:proof.phase_id,stage:proof.stage,document_revision:proof.work.revision,confirmed_at:"2026-10-26T08:33:49Z"}]}};
 state.operations[0]!.input_digest=parent.input_digest;
 const waiting={...f.waiting,pipeline_id:pipeline,review:{phase_id:proof.phase_id,stage:proof.stage,checkpoint_digest:proof.checkpoint_digest,request_digest:proof.request_digest,work:{id:proof.work.id,revision:proof.work.revision}}};
 const dependencies={...f.entry.dependencies,tasks:{loadRun:async()=>waiting},producerStageResume:vi.fn()};
 const entry={...f.entry,sessions:{get:async()=>structuredClone(state)},dependencies} as unknown as Parameters<typeof confirmedCreationResume>[0];
 return {...f,state,waiting,entry,proof,dependencies};
}
it("routes a confirmed producer checkpoint to its original task without executing a resume",async()=>{
 const f=producerFixture(),before=structuredClone(f.state);
 expect(await confirmedCreationResume(f.entry,f.h.parent.task_session_id)).toBe(f.h.parent.task_id);
 expect(f.state).toEqual(before);expect(f.dependencies.producerStageResume).not.toHaveBeenCalled();
});
it.each(["unconfirmed","wrong_confirmation","changed_document","foreign_pipeline","foreign_origin","cancelled","unknown_provider","other_unknown","model_unknown","nested","changed_checkpoint","changed_owner"] as const)("keeps producer %s unavailable for an original resume",async kind=>{
 const f=producerFixture();
 if(kind==="unconfirmed")f.state.session.confirmations=[];
 if(kind==="wrong_confirmation")f.state.session.confirmations[0]!.document_revision--;
 if(kind==="changed_document")f.state.document.revision++;
 if(kind==="foreign_pipeline")Object.assign(f.waiting,{pipeline_id:"short-drama"});
 if(kind==="foreign_origin")f.waiting.origin.operation_id="foreign";
 if(kind==="cancelled")Object.assign(f.state.operations[0]!,{cancel_requested_at:"2026-10-26T08:34:00Z"});
 if(kind==="unknown_provider")f.state.operations[0]!.provider_calls.push({status:"unknown"});
 if(kind==="other_unknown")f.state.operations.push({...f.state.operations[0]!,id:"other",status:"unknown"});
 if(kind==="model_unknown")Object.assign(f.head.continuation!,{active_request:{event_id:"pending",status:"unknown"}});
 if(kind==="nested")Object.assign(f.head.continuation!,{conversation:{conversation_id:"pending"}});
 if(kind==="changed_checkpoint")f.waiting.review.checkpoint_digest="c".repeat(64);
 if(kind==="changed_owner")f.entry.originalAdmission=async()=>({...f.h.parent,task_session_id:"foreign"}) as Awaited<ReturnType<typeof f.entry.originalAdmission>>;
 expect(await confirmedCreationResume(f.entry,f.h.parent.task_session_id)).toBeUndefined();
});
