import {expect,it,vi} from "vitest";
import {CreationTaskSessionService} from "../../src/utility/task-session/creation-service.js";
function fixture(stage:"rough_cut"|"final",runStatus:"awaiting_review"|"running"|"completed"){
 const id=`task_session_${"a".repeat(26)}`,review={id:"review_original",stage:"rough_cut",document_revision:4},phase={proof:{task_id:"task_original",pipeline_operation_id:"original_operation"},review},state={revision:8,document:{revision:stage==="final"?5:4},receipts:[],session:{phase:"awaiting_review"},production_phase:phase};
 const resume=vi.fn(async()=>{if(runStatus==="completed")throw Error("creation_phase_not_resumable");}),confirm=vi.fn(async()=>{state.session.phase=stage==="final"?"completed":"working";}),loadRun=vi.fn(async()=>({status:runStatus}));
 const service=new CreationTaskSessionService({entry:{sessions:{get:async()=>state},controller:{confirm},resume,dependencies:{tasks:{loadRun}}}} as never);
 const internals=service as unknown as {creationDocumentCommand:()=>Promise<unknown>;publish:()=>Promise<unknown>;run:()=>Promise<unknown>};
 vi.spyOn(internals,"creationDocumentCommand").mockResolvedValue(state);vi.spyOn(internals,"publish").mockResolvedValue({});const progress=vi.spyOn(internals,"run").mockResolvedValue({});
 return {service,resume,confirm,progress,state,request:{schema_version:1 as const,task_session_id:id,operation_id:`task_session_operation_${"a".repeat(26)}`,expected_revision:8,document_revision:state.document.revision,review_id:stage==="rough_cut"?review.id:"review_final",stage}};
}
it("acknowledges final confirmation without resuming an already completed original pipeline",async()=>{
 const h=fixture("final","completed");await expect(h.service.creationConfirmReview(h.request)).resolves.toEqual({});expect(h.confirm).toHaveBeenCalledTimes(1);expect(h.resume).not.toHaveBeenCalled();expect(h.progress).toHaveBeenCalledWith(h.request.task_session_id,h.request.operation_id);expect(h.state.session.phase).toBe("completed");
});
it("resumes only the exact rough-cut review of the waiting original task",async()=>{
 const h=fixture("rough_cut","awaiting_review");await h.service.creationConfirmReview(h.request);expect(h.resume).toHaveBeenCalledWith("task_original",h.request.task_session_id);expect(h.progress).not.toHaveBeenCalled();
});
it.each(["running","completed"] as const)("does not repeat a kernel resume for an already %s original",async status=>{
 const h=fixture("rough_cut",status);await h.service.creationConfirmReview(h.request);expect(h.resume).not.toHaveBeenCalled();expect(h.progress).toHaveBeenCalledTimes(1);
});
