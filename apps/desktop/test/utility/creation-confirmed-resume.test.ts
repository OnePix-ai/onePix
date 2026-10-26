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
