import {expect,it,vi} from "vitest";
import {artifactRefSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import type {CreationStateV2} from "@onepix/application";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {DesktopCreationLiveStage} from "../../src/utility/task-session/creation-live-stage.js";

const video=artifactRefSchema.parse({schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_final",kind:"video",digest:"a".repeat(64)});
function fixture(){
 const document:VideoCreationDocumentV2=creationFixture();document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"look",kind:"style",shot_ids:["shot_1","shot_2"],invariants:"Same illustrated art mode",visual_inputs:[]}]};
 const state={document,session:{task_session_id:"task_session_"+"a".repeat(26)},operations:[],model_calls:[],tool_calls:[]} as unknown as CreationStateV2;
 const scope={modes:["video"],selections:{vision:{model_id:"vision"}},snapshot:{},limits:{max_source_bytes:1024}};
 const grant={max_calls:null,max_tool_calls:null,capabilities:["asset.analysis"],cost_policy:{kind:"unknown_allowed"}},auth={initial:{analysis_scope:scope},grant};
 const report={subject:"video",artifacts:[video],analysis:[] as {operation_id:string}[]};
 const quality={current:vi.fn(async()=>({status:"current",report,publication:{output:video}})),analysisSource:vi.fn(async()=>({proof:{record:{size:32}}}))};
 const stage=new DesktopCreationLiveStage({dependencies:{quality},admissions:{get:vi.fn()}} as never,{} as never);
 vi.spyOn(stage,"authorization").mockImplementation(async()=>auth as never);
 return {stage,state,scope,grant,report,quality};
}
it("requires the existing authorized joint check before final submission without dispatching providers",async()=>{
 const f=fixture();expect(await f.stage.reviewCheck(f.state,"final",new AbortController().signal)).toEqual({artifact:video});
 expect(f.quality.analysisSource).toHaveBeenCalledOnce();expect(await f.stage.reviewCheck(f.state,"script",new AbortController().signal)).toBeUndefined();
});
it.each(["independent","already-assessed","no-vision","too-large","budget"] as const)("keeps existing review policy and explicit unavailable coverage for %s",async mode=>{
 const f=fixture();
 if(mode==="independent")(f.state.document as VideoCreationDocumentV2).continuity!.requirements=[];
 if(mode==="already-assessed")f.report.analysis=[{operation_id:"original-analysis"}];
 if(mode==="no-vision")f.scope.modes=[];
 if(mode==="too-large")f.scope.limits.max_source_bytes=1;
 if(mode==="budget")Object.assign(f.grant,{max_calls:1});
 expect(await f.stage.reviewCheck(f.state,"final",new AbortController().signal)).toBeUndefined();
});
it("exposes the pending check on a normal completed producer before finalizing the original policy",async()=>{
 const f=fixture(),operation_id="original_producer";
 f.state.pending_continuity_analysis={pipeline_operation_id:operation_id,document_revision:f.state.document.revision};
 f.state.operations=[{id:operation_id,status:"succeeded"} as never];
 const admission={operation_id,task_session_id:f.state.session.task_session_id};
 Object.assign(f.stage.entry.admissions,{get:vi.fn(async()=>admission)});
 Object.assign(f.stage.entry,{sessions:{get:vi.fn(async()=>f.state),submitReview:vi.fn()}});
 await expect(f.stage.settled(operation_id,new AbortController().signal)).resolves.toMatchObject({status:"required",required_action:{tool:{id:"creation.asset.analyze"},input:{artifact:video,mode:"video"}}});
 expect(f.stage.entry.sessions.submitReview).not.toHaveBeenCalled();
});
