import {expect,it} from "vitest";
import {DEFAULT_CREATION_ANALYSIS_LIMITS,artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {creationCompositionAnalysisSourceSchema} from "@onepix/application";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
import {DesktopCreationLiveStage} from "../../src/utility/task-session/creation-live-stage.js";
const now="2026-10-02T00:00:00Z",id=`task_session_${"a".repeat(26)}`;
function fixture(){
 const document=creationFixture(),artifact=artifactRefSchema.parse({schema_version:1,id:`art_${"v".repeat(26)}`,task_id:"task_producer",kind:"video",digest:"a".repeat(64)}),ref=resourceRefSchema.parse({schema_version:1,id:`res_${"r".repeat(26)}`,task_id:artifact.task_id,digest:"b".repeat(64)});
 const source=creationCompositionAnalysisSourceSchema.parse({kind:"composition-publication",artifact,proof:{schema_version:1,task_session_id:id,scope:{kind:"global"},work:{id:document.id,revision:0,digest:hash(document),render_input_digest:hash(document)},publication:{kind:"pipeline-run",owner_id:"owner",owner_digest:hash("owner"),parent_operation_id:"parent",admission_digest:hash("parent"),receipt:ref},record:{schema_version:1,task_id:artifact.task_id,kind:"video",path:"private/original.mp4",sha256:artifact.digest,size:10,created_at:now}}});
 const scope={modes:["video","transcription"],work_id:document.id,task_session_id:id,selections:{vision:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"vision"},transcription:{profile_id:`provider_profile_${"a".repeat(26)}`,provider_id:"fixture",model_id:"speech"}},snapshot:{id:"original"},limits:DEFAULT_CREATION_ANALYSIS_LIMITS};
 const state={document,session:{task_session_id:id}},admission={operation_id:"analysis",task_session_id:id,task_id:"task_analysis",document};let reads=0,published=0;
 const evidence={task_id:admission.task_id,input_digest:hash("input"),mode:"video",source:{source,target:ref,byte_count:10},text:"",description:"Observed",basis:"model-derived",confidence:"unknown",coverage:{kind:"sampled-video",sample_count:0,complete:false},adapter:{id:"fixture",version:"1"},provider_result_refs:[],diagnostics:[]};
 const entry={dependencies:{root:"/unused",clock:{now:()=>new Date(now)},events:{read:async()=>[{kind:"pipeline",event:{type:"pipeline.completed",output:{schema_version:2,task_id:admission.task_id,input_digest:evidence.input_digest,result_ref:{...ref,task_id:admission.task_id}}}}]},quality:{analysisSource:async()=>{reads++;return source;},publishAnalysis:async(session:string,operation:string)=>{expect(session).toBe(id);expect(operation).toBe(admission.operation_id);published++;return {id:"report",work:{revision:0}};}}},admissions:{get:async()=>admission},completedAnalysis:async()=>evidence,sessions:{get:async()=>state}};
 const stage=new DesktopCreationLiveStage(entry as never,{} as never);
 return {stage,state,source,scope,artifact,admission,reads:()=>reads,published:()=>published};
}
it("prepares exact current composition source under original mode, bytes and deadline without accepting model proof",async()=>{
 const h=fixture(),command={schema_version:2,artifact:h.artifact,mode:"video",question:"Review"};
 const invoke=(raw:unknown,at=now)=>h.stage["analysis"](raw,h.state as never,{initial:{analysis_scope:h.scope}} as never,at);
 expect(await invoke(command)).toMatchObject({source:h.source,selection:h.scope.selections.vision,authorization_digest:hash(h.scope),deadline:"2026-10-02T00:02:00.000Z"});expect(h.reads()).toBe(1);
 await expect(invoke({...command,source:h.source})).rejects.toThrow();
 await expect(invoke({...command,mode:"transcription"})).rejects.toThrow(/mode/);expect(h.reads()).toBe(1);
 await expect(invoke(command,"2026-10-01T00:00:00Z")).rejects.toThrow(/deadline/);expect(h.reads()).toBe(1);
 h.source.proof.work.digest="f".repeat(64);await expect(invoke(command)).rejects.toThrow(/source/);
});
it("admits only a bounded transcription interval on the authenticated current composition",async()=>{
 const h=fixture(),command={schema_version:2,artifact:h.artifact,mode:"transcription",question:"Transcribe exactly what is spoken",audio_range:{start_ms:47000,end_ms:49000}};
 const invoke=(raw:unknown)=>h.stage["analysis"](raw,h.state as never,{initial:{analysis_scope:h.scope}} as never,now);
 h.source.proof.record.size=56*1024*1024;
 expect(await invoke(command)).toMatchObject({source:h.source,selection:h.scope.selections.transcription,audio_range:command.audio_range});
 await expect(invoke({...command,audio_range:{start_ms:49000,end_ms:49000}})).rejects.toThrow();
 await expect(invoke({...command,audio_range:{start_ms:47000,end_ms:79000}})).rejects.toThrow();
 await expect(invoke({...command,mode:"video"})).rejects.toThrow();
});
it("links a completed current analysis to the report and omits host path authority from the model projection",async()=>{
 const h=fixture(),result=await h.stage.project("analysis");expect(h.published()).toBe(1);expect(result).toMatchObject({quality_report:{id:"report",work:{revision:0}},source:{source:{kind:"composition-publication",artifact:h.artifact}}});expect(JSON.stringify(result)).not.toContain("private/original.mp4");
 h.state.document={...h.state.document,revision:1};await h.stage.project("analysis");expect(h.published()).toBe(1);
});
