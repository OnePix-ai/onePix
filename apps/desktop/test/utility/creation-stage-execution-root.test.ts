import{expect,it,vi}from"vitest";
import{fixture,id}from"../../../../packages/application/test/creation-execution-root-fixture.js";
import{DesktopCreationLiveStage}from"../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js";
async function setup(){
 const f=await fixture(),state=await f.get(),old=state.operations[0]!,grant=await f.options.authorization.resolve();
 const admission={task_session_id:id,task_id:"task_new",operation_id:f.request.operation_id,scope:"global",identity_digest:f.request.admission_digest,input_digest:f.request.input_digest,document:state.document,request:{pipeline_id:"standard"},source:{kind:"stage",command_input_digest:f.request.command_input_digest,authorization:{kind:"intent",operation_id:"fresh_intent",identity_digest:grant!.grant_digest}}};
 const previous={task_session_id:id,task_id:"task_old",operation_id:old.id,scope:"global",input_digest:old.input_digest,document:{...state.document,revision:0}};
 const lookup=vi.fn(async()=>old.outcome!),originalAdmission=vi.fn(async()=>previous),entry={sessions:f.sessions,admissions:{get:async(operation:string)=>operation===admission.operation_id?admission:undefined},originalAdmission,lookup,dependencies:{clock:f.options.clock}};
 const stage=new DesktopCreationLiveStage(entry as never,{} as never,"current"),verify=vi.spyOn(stage,"verify").mockImplementation(async value=>value);
 vi.spyOn(stage,"authorization").mockResolvedValue({initial:{identity_digest:grant!.grant_digest},source:admission.source.authorization,grant} as never);
 return{f,stage,admission,previous,lookup,originalAdmission,verify};
}
it("authenticates the exact fresh intent and old native terminal receipt before retiring its phase",async()=>{
 const h=await setup(),before=await h.f.get();await h.stage.operations().prepare(h.f.request);const after=await h.f.get();
 expect(after.production_phase).toBeUndefined();expect(after.operations[0]).toEqual(before.operations[0]);expect(after.document).toEqual(before.document);expect(h.verify).toHaveBeenCalledWith(h.admission,true);expect(h.lookup).toHaveBeenCalledExactlyOnceWith(h.previous);
});
it.each(["same-intent","initialization","foreign-admission","foreign-origin","unknown","changed-outcome","cancelled","fresh-guard"])("does not authorize a stage root using %s proof",async defect=>{
 const h=await setup();
 if(defect==="same-intent"){const state=await h.f.get();state.operations[0]!.authorization.grant_digest="b".repeat(64);state.revision++;await h.f.store.save(state,state.revision-1);h.f.request.expected_revision=state.revision;}
 if(defect==="initialization")h.admission.source.authorization.kind="initialization";
 if(defect==="foreign-admission")h.admission.operation_id="foreign";
 if(defect==="foreign-origin")h.previous.task_session_id=`task_session_${"z".repeat(26)}`;
 if(defect==="unknown")h.lookup.mockResolvedValue({status:"unknown"});
 if(defect==="changed-outcome")h.lookup.mockResolvedValue({status:"failed",provider_receipt:"foreign"});
 if(defect==="cancelled"){const state=await h.f.get();state.operations[0]!.cancel_requested_at=h.f.options.clock.now().toISOString();state.revision++;await h.f.store.save(state,state.revision-1);h.f.request.expected_revision=state.revision;}
 if(defect==="fresh-guard")h.verify.mockRejectedValue(Error("creation_stage_authority_changed"));
 const before=await h.f.get();await expect(h.stage.operations().prepare(h.f.request)).rejects.toBeDefined();expect(await h.f.get()).toEqual(before);
});
