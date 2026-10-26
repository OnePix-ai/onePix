import {expect,it,vi} from "vitest";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
function fixture(){
 const h=phaseFeedbackFixture(),phase=h.state.production_phase,document={...h.proposed,revision:3},review={...phase.review,id:"review_latest",document_revision:3},state={...h.state,document,operations:[{id:h.parent.operation_id,status:"running",dispatched_at:"2026-10-01T00:00:00Z"}],session:{...h.state.session,phase:"working",confirmations:[{...review,confirmed_at:"2026-10-01T00:01:00Z"}],pending_review:undefined},production_phase:{...phase,review,derivations:[{proof:{to:{revision:3,digest:compositionDigest(document)}}}]}};
 const resumed:string[]=[],verified:string[]=[],run={status:"awaiting_review",review:{stage:"rough_cut",phase_id:phase.proof.phase_id,request_digest:phase.proof.request_digest,checkpoint_digest:phase.proof.checkpoint_digest,work:{id:document.id,revision:phase.proof.prepared_document_revision}}};
 const entry=new DesktopCreationEntry({root:"/private/tmp/onepix-quality-constructor-only",clock:{now:()=>new Date()},tasks:{loadRun:async()=>run},kernel:{resume:async(id:string)=>{resumed.push(id);}},phaseResume:async(id:string)=>{verified.push(id);}} as never);
 vi.spyOn(entry,"originalAdmission").mockResolvedValue(h.parent as never);vi.spyOn(entry.sessions,"get").mockResolvedValue(state as never);vi.spyOn(entry.journal,"visit").mockImplementation(async()=>{});vi.spyOn(entry.controller,"recover").mockResolvedValue(undefined as never);
 return {h,entry,state,run,resumed,verified};
}
it("resumes the original checkpoint after exact latest feedback confirmation and authenticated derivation",async()=>{
 const h=fixture();await h.entry.resume(h.h.parent.task_id);expect(h.verified).toEqual([h.h.parent.task_session_id]);expect(h.resumed).toEqual([h.h.parent.task_id]);
});
it("does not resume a latest-looking draft without the phase owner's exact verification",async()=>{
 const h=fixture();h.entry.dependencies.phaseResume=async()=>{throw Error("exact_derivation_unavailable");};await expect(h.entry.resume(h.h.parent.task_id)).rejects.toThrow("exact_derivation_unavailable");expect(h.resumed).toEqual([]);
});
it("rejects an older confirmation and a foreign original waiting checkpoint before resume",async()=>{
 const h=fixture();h.state.session.confirmations[0]!.document_revision=1;await expect(h.entry.resume(h.h.parent.task_id)).rejects.toThrow("creation_phase_confirmation_required");expect(h.resumed).toEqual([]);
 const j=fixture();j.run.review.work.revision=2;await expect(j.entry.resume(j.h.parent.task_id)).rejects.toThrow("creation_phase_confirmation_required");expect(j.resumed).toEqual([]);
});

it("keeps the original paused review revision distinct from the latest confirmed derivation",async()=>{
 const h=fixture(),original=structuredClone(h.run.review);
 await h.entry.resume(h.h.parent.task_id);
 expect(h.run.review).toEqual(original);expect(h.state.document.revision).toBe(3);expect(h.run.review.work.revision).toBe(1);
 const forged=fixture();forged.run.review.work.revision=forged.state.document.revision;
 await expect(forged.entry.resume(forged.h.parent.task_id)).rejects.toThrow("creation_phase_confirmation_required");
 expect(forged.resumed).toEqual([]);
});
