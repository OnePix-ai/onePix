import {expect,it,vi} from "vitest";
import {DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters/snapshot";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {creationModelFixture} from "./creation-model-fixture.js";
import {requiresCreationContinuityAnalysis} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-continuity-analysis-readiness.js";
import {DesktopCreationEntry} from "../../src/utility/task-session/creation-entry.js";

function fixture(){
 const document=creationFixture();document.revision=1;document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"art",kind:"style",shot_ids:["shot_1","shot_2"],invariants:"Watercolor cartoon",visual_inputs:[]}]};
 const initial=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{throw Error("No model call");}}).state.current,{snapshot_id:_id,...body}=initial,selection=initial.agent_defaults.planning!;
 const snapshot=structuredClone(createProviderConfigSnapshot({...body,defaults:{vision:selection},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:[...model.capabilities,"vision"]}))}))}));
 const budget={max_calls:8,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed" as const}},admission={operation_id:"video",task_session_id:"session",source:{kind:"direct" as const},document:{...document,revision:0},request:{pipeline_id:"standard"},budget,analysis_scope:{schema_version:1,task_session_id:"session",work_id:document.id,scope:{kind:"global"},source_policy:"current-work-committed-snapshots",modes:["video"],limits:DEFAULT_CREATION_ANALYSIS_LIMITS,selections:{vision:selection},snapshot:{id:snapshot.snapshot_id,digest:hash(snapshot),value:snapshot}}},state={document:{...document,revision:0},session:{task_session_id:"session"},model_calls:[{},{}],operations:[{id:"video",capability:"standard",status:"succeeded",outcome:{status:"succeeded"},provider_calls:[{},{},{}]}],tool_calls:[],parent_allowance:{schema_version:1,owner_id:"original",version:0,...budget}};
 return{document,admission,state,check:()=>requiresCreationContinuityAnalysis(admission as never,document,state as never)};
}
function nativeFixture(){
 const h=fixture(),forbidden=()=>{throw Error("No provider or quality effect");},final=h.document.artifacts.find(row=>row.kind==="video")!.content,thumbnail=h.document.artifacts.find(row=>row.kind==="image")!.content;
 if(typeof final==="string"||typeof thumbnail==="string")throw Error("fixture");
 Object.assign(h.admission,{task_id:final.task_id,request:{pipeline_id:"creation.compose",pipeline_version:"1.0.0"}});
 const output={schema_version:1,task_id:final.task_id,pipeline:{id:"creation.compose",version:"1.0.0"},final_video:final,thumbnail,receipt_ref:{schema_version:1,id:`res_${"r".repeat(26)}`,task_id:final.task_id,digest:hash("receipt")},work:{id:h.document.id,revision:0,digest:hash(h.admission.document)},variant:{id:"final",revision:0,purpose:"export",policy_version:"composition-v1"},probe:{format:{duration:20,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920}]},evidence:{}};
 const records=[{schema_version:1,task_id:final.task_id,kind:final.kind,path:"final.mp4",sha256:final.digest,size:10,created_at:"2026-10-02T00:00:00.000Z"}],verify=vi.fn(async()=>output),list=vi.fn(async()=>records);
 const entry=new DesktopCreationEntry({root:"/unused-continuity-readiness",clock:{now:()=>new Date("2026-10-02T00:00:00Z")},metadata:{get:async()=>({kind:"agent"})},analysis:{verify:forbidden},quality:{analysisSource:forbidden,publishAnalysis:forbidden},events:{read:async()=>[{kind:"pipeline",event:{type:"pipeline.completed",output}}]},composition:{verify},artifacts:{list,get:forbidden}} as never);
 entry.controller.dependencies.runners={open:forbidden};
 const read=vi.spyOn(entry.sessions,"get").mockResolvedValue(h.state as never),cursor={continuation_id:"original",status:"yielded",model_call_limit:3,model_calls:0,tool_call_limit:1,tool_calls:0};vi.spyOn(entry.journal,"readHead").mockResolvedValue({continuation:cursor} as never);
 return{...h,entry,records,verify,list,read,cursor,checkNative:()=>entry.controller.dependencies.adoption!.requiresContinuityAnalysis!(h.admission as never,h.document)};
}
it("defers only an originally admitted visual review with three remaining original calls",()=>{const h=fixture();expect(h.check()).toBe(true);h.admission.budget.max_calls=7;expect(h.check()).toBe(false);});
it("keeps an authenticated continuity review eligible with legacy zero monetary fields",()=>{
 const h=fixture(),legacy={cost_policy:{kind:"bounded",max_cost_microunits:0}};
 Object.assign(h.admission.budget,legacy);Object.assign(h.state.parent_allowance,legacy);
 expect(h.check()).toBe(true);
});
it.each(["scope","vision","snapshot","declaration","parent-limit","tool-limit","unverified-vision"] as const)("keeps normal completion when %s makes automatic continuity analysis unavailable",fault=>{
 const h=fixture();
 if(fault==="scope")Object.assign(h.admission,{analysis_scope:undefined});
 if(fault==="vision")Object.assign(h.admission.analysis_scope.selections,{vision:undefined});
 if(fault==="snapshot")h.admission.analysis_scope.snapshot.digest="f".repeat(64);
 if(fault==="declaration")h.document.continuity!.requirements=[];
 if(fault==="parent-limit")h.state.parent_allowance.max_calls=7;
 if(fault==="tool-limit")Object.assign(h.state.parent_allowance,{max_tool_calls:1}),Object.assign(h.state,{tool_calls:[{}]});
 if(fault==="unverified-vision"){Object.assign(h.admission.analysis_scope.snapshot.value.profiles[0]!.models[0]!,{verified:false});h.admission.analysis_scope.snapshot.digest=hash(h.admission.analysis_scope.snapshot.value);}
 expect(h.check()).toBe(false);
});
it("wires the native adoption decision to the original admission without dispatching any effect",async()=>{
 const h=nativeFixture();expect(await h.checkNative()).toBe(true);expect(h.read).toHaveBeenCalledOnce();
 Object.assign(h.admission,{analysis_scope:undefined});expect(await h.checkNative()).toBe(false);
});
it("suppresses automatic continuity analysis for the locally recovered short-drama output",async()=>{
 const h=nativeFixture(),video=h.document.artifacts.find(item=>item.kind==="video")!.content;
 Object.assign(h.admission,{source:{kind:"approved_plan"},request:{pipeline_id:"short-drama",pipeline_version:"1.0.0"}});
 const completedVideo=vi.spyOn(h.entry as unknown as {completedVideo(admission:unknown):Promise<{ref:unknown}>},"completedVideo").mockResolvedValue({ref:video});
 const isLocalOnly=vi.fn(async()=>false);
 Object.assign(h.entry.dependencies,{localProductionRecovery:{isLocalOnly}});
 expect(await h.checkNative()).toBe(true);
 isLocalOnly.mockResolvedValue(true);
 completedVideo.mockClear();
 expect(await h.checkNative()).toBe(false);
 expect(isLocalOnly).toHaveBeenLastCalledWith(h.admission,expect.any(AbortSignal));
 expect(completedVideo).not.toHaveBeenCalled();
});
it("keeps manual one-click completion on its existing path when no Agent runner can perform a follow-up",async()=>{
 const h=fixture(),forbidden=()=>{throw Error("No provider or quality effect");},entry=new DesktopCreationEntry({root:"/unused-continuity-readiness",clock:{now:()=>new Date("2026-10-02T00:00:00Z")},metadata:{get:async()=>({kind:"manual"})},analysis:{verify:forbidden},quality:{analysisSource:forbidden,publishAnalysis:forbidden}} as never);vi.spyOn(entry.sessions,"get").mockResolvedValue(h.state as never);
 expect(await entry.controller.dependencies.adoption!.requiresContinuityAnalysis!(h.admission as never,h.document)).toBe(false);
});
it("does not defer an Agent output while its actual continuation runner is unavailable",async()=>{
 const h=fixture(),forbidden=()=>{throw Error("No provider or quality effect");},entry=new DesktopCreationEntry({root:"/unused-continuity-readiness",clock:{now:()=>new Date("2026-10-02T00:00:00Z")},metadata:{get:async()=>({kind:"agent"})},analysis:{verify:forbidden},quality:{analysisSource:forbidden,publishAnalysis:forbidden}} as never);vi.spyOn(entry.sessions,"get").mockResolvedValue(h.state as never);
 expect(await entry.controller.dependencies.adoption!.requiresContinuityAnalysis!(h.admission as never,h.document)).toBe(false);
});
it.each(["models","tools","active-nonstage","missing"] as const)("preserves the original continuation when its %s prevents a funded idle analysis follow-up",async fault=>{
 const h=fixture(),forbidden=()=>{throw Error("No provider effect");},entry=new DesktopCreationEntry({root:"/unused-continuity-readiness",metadata:{get:async()=>({kind:"agent"})},clock:{now:()=>new Date("2026-10-02T00:00:00Z")},analysis:{verify:forbidden},quality:{analysisSource:forbidden,publishAnalysis:forbidden}} as never);entry.controller.dependencies.runners={open:forbidden};vi.spyOn(entry.sessions,"get").mockResolvedValue(h.state as never);
 const cursor={continuation_id:"original",status:fault==="active-nonstage"?"active":"yielded",model_call_limit:3,model_calls:fault==="models"?1:0,tool_call_limit:1,tool_calls:fault==="tools"?1:0};vi.spyOn(entry.journal,"readHead").mockResolvedValue(fault==="missing"?undefined:{continuation:cursor} as never);
 expect(await entry.controller.dependencies.adoption!.requiresContinuityAnalysis!(h.admission as never,h.document)).toBe(false);
});
it("keeps the funded stage continuation on its exact existing active cursor",async()=>{
 const h=nativeFixture();Object.assign(h.admission,{source:{kind:"stage",continuation_id:"original"}});h.cursor.status="active";
 expect(await h.checkNative()).toBe(true);h.cursor.continuation_id="different";expect(await h.checkNative()).toBe(false);
});
it("defers only while the authenticated final video fits the original analysis source allowance",async()=>{
 const h=nativeFixture();expect(await h.checkNative()).toBe(true);expect(h.verify).toHaveBeenCalledOnce();expect(h.list).toHaveBeenCalledOnce();
 h.records[0]!.size=h.admission.analysis_scope.limits.max_source_bytes+1;expect(await h.checkNative()).toBe(false);
 h.records.length=0;expect(await h.checkNative()).toBe(false);
});
it("skips deferral when the completed native source owner cannot verify the final output",async()=>{
 const h=nativeFixture();h.verify.mockRejectedValueOnce(Error("Final source unavailable"));expect(await h.checkNative()).toBe(false);expect(h.list).not.toHaveBeenCalled();
});
it("preserves completion when the original continuation has no active time remaining",async()=>{
 const h=nativeFixture(),time={policy:{schema_version:1,max_active_ms:100,max_dispatch_ms:100},charged_ms:100,reservations:[]};Object.assign(h.cursor,{execution_time:time});
 expect(await h.checkNative()).toBe(false);time.charged_ms=99;expect(await h.checkNative()).toBe(true);
});
