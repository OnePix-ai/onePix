import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {pipelineRunCompositionFixture} from "../../../../packages/application/test/pipeline-run-composition-fixture.js";
import {compositionAdmissionSchema,pipelineRunCompositionRecordSchema} from "@onepix/application";
import {videoCreationDocumentSchema} from "@onepix/domain";
import {DesktopCreationCompositionAuthority,compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
import * as retained from "../../src/utility/composition/retained-audio-sources.js";

const signal=new AbortController().signal;
function fixture(){
 const document=creationFixture(),base=pipelineRunCompositionFixture(),artifact=document.artifacts[2]!;
 if(artifact.kind!=="video")throw Error("native_video_fixture_required");
 const bytes=new Uint8Array([1,2,3,4]),digest=createHash("sha256").update(bytes).digest("hex");
 artifact.content={...artifact.content,task_id:base.run.task_id,digest};artifact.digest=digest;
 const final={...structuredClone(artifact),id:"final_native_video",content:{...artifact.content,id:`art_${"f".repeat(26)}`}};
 document.artifacts.push(final);
 for(const shot of document.shots)if(shot.selected_visual?.id===artifact.id){shot.selected_visual={id:final.id,revision:0};shot.candidates=[shot.selected_visual];}
 for(const clip of document.timeline.clips)if(clip.artifact.id===artifact.id)clip.artifact={id:final.id,revision:0};
 document.audio_tracks=[{id:"source_video",role:"source",locked:true,clips:[{id:"original_audio",artifact:{id:artifact.id,revision:0},start_frame:0,duration_frames:120,source_in_frame:0,gain:.6}]}];
 document.resource_bindings=[];
 const task_session_id=`task_session_${"s".repeat(26)}`,request=base.request,operation_id="original_producer";
 const producer={schema_version:2,source:{kind:"direct"},task_id:base.run.task_id,task_session_id,operation_id,scope:"global",document:{...document,revision:0},request,input_digest:compositionDigest(request),identity_digest:"b".repeat(64)};
 const run={...base.run,origin:{kind:"creation",operation_id,task_session_id},status:"completed"};
 const {status:_status,...identity}=run;
 const source={original:{id:artifact.id,revision:0,digest},artifact:artifact.content,record:{schema_version:1,task_id:run.task_id,path:"assets/original.mp4",kind:"video",sha256:digest,size:bytes.length,created_at:run.created_at},evidence:{kind:"video"},materializations:[{schema_version:1,task_id:run.task_id,id:`res_${"r".repeat(26)}`,digest:"a".repeat(64)}]};
 const owner={...base,id:`pipeline_${compositionDigest(identity)}`,run:identity,request,request_digest:producer.input_digest,checkpoint:{...base.checkpoint,request_sha256:producer.input_digest,original_request:request,context:{...base.checkpoint.context,input:request.input}},document,document_digest:compositionDigest(document),sources:[source],snapshots:{...base.snapshots,creation:{operation_id,task_session_id,admission_digest:compositionDigest(producer),identity_digest:producer.identity_digest,input_digest:producer.input_digest,source_kind:"direct"}}};
 owner.checkpoint_digest=compositionDigest(owner.checkpoint);owner.budget.parent.id=owner.id;
 const checkpoint={...base.checkpoint,request_sha256:producer.input_digest,original_request:request,completed_stage:"finalize",next_stage:null,context:{task_id:run.task_id,input:request.input,inventory:[],composition:{owner_id:owner.id,document}}};
 const parent={...producer,task_id:`task_${"n".repeat(26)}`,operation_id:"current_repair",document:{...structuredClone(document),revision:1}};
 const input={parent,producer,run,checkpoint,artifact:parent.document.artifacts.find(row=>row.id===artifact.id)!,document:parent.document};
 return{bytes,document,artifact,parent,producer,owner,source,input};
}
it("reads only an exact completed producer's retained locked native audio mapping",()=>{
 const f=fixture(),before=structuredClone(f);
 const parsed=pipelineRunCompositionRecordSchema.safeParse(f.owner);expect(parsed.success,JSON.stringify(parsed.error?.issues)).toBe(true);
 expect(retained.completedRetainedAudioSource(f.input as never,f.owner as never)).toEqual(f.source);
 expect(f).toEqual(before);
});
it.each(["owner","producer","work","scope","ref","clip","lock","visual","capture","receipt"] as const)("rejects a completed retained source with changed %s",change=>{
 const f=fixture();
 switch(change){
  case"owner":f.owner.id="foreign_owner";break;
  case"producer":f.owner.run.origin.operation_id="foreign_operation";break;
  case"work":f.input.parent.document.id="foreign_work";break;
  case"scope":f.input.parent.scope="project";break;
  case"ref":f.input.artifact.content={...f.artifact.content,id:"art_undeclared"} as never;break;
  case"clip":f.input.parent.document.audio_tracks[0]!.clips[0]!.gain=.2;break;
  case"lock":f.input.parent.document.audio_tracks[0]!.locked=false;break;
  case"visual":f.input.parent.document.shots[0]!.selected_visual={id:f.artifact.id,revision:0};break;
  case"capture":f.input.checkpoint.context.composition.owner_id="foreign_capture";break;
  case"receipt":f.source.materializations=[];break;
 }
 expect(()=>retained.completedRetainedAudioSource(f.input as never,f.owner as never)).toThrow("composition_retained_audio_binding_mismatch");
});
it.each(["visual","locked_clip"] as const)("checks the actual consuming document's %s binding separately from the original parent",change=>{
 const f=fixture();f.input.document=structuredClone(f.parent.document);
 if(change==="visual")f.input.document.shots[0]!.selected_visual={id:f.artifact.id,revision:0};
 else f.input.document.audio_tracks[0]!.clips[0]!.gain=.2;
 expect(()=>retained.completedRetainedAudioSource(f.input as never,f.owner as never)).toThrow("composition_retained_audio_binding_mismatch");
});
function authorityFixture(){
 const f=fixture(),callback=vi.fn(async()=>f.source.record),read=vi.fn(async()=>f.bytes);
 const authority=new DesktopCreationCompositionAuthority({retainedAudioSource:callback,artifacts:{getVerified:read,list:vi.fn(async()=>[])},sessions:{get:async()=>({operations:[{id:f.producer.operation_id,status:"succeeded"}]})},producerCheckpoints:{get:async()=>({checkpoint_digest:compositionDigest(f.input.checkpoint),checkpoint:f.input.checkpoint,producer:{operation_id:f.producer.operation_id,task_id:f.producer.task_id,task_session_id:f.producer.task_session_id,scope:{kind:"global"},admission_digest:compositionDigest(f.producer),identity_digest:f.producer.identity_digest,input_digest:f.producer.input_digest,run_created_at:f.input.run.created_at,pipeline_id:f.input.run.pipeline_id,pipeline_version:f.input.run.pipeline_version}})},checkpoints:{load:async()=>undefined}} as never);
 vi.spyOn(authority,"resolveProducerOwner").mockImplementation(async operation=>({parent:operation===f.parent.operation_id?f.parent:f.producer,run:f.input.run}) as never);
 const ref={id:f.artifact.id,revision:0},selection={kind:"creation-artifact",parent_operation_id:f.parent.operation_id,admission_digest:compositionDigest(f.parent),work:{id:f.parent.document.id,revision:f.parent.document.revision,digest:compositionDigest(f.parent.document)},original:ref,artifact:f.artifact.content,target:{role:"audio",track_id:"source_video",clip_id:"original_audio",audio_role:"source"},origin:{artifact:ref,producer_operation_id:f.producer.operation_id,checkpoint_digest:compositionDigest(f.input.checkpoint)}};
 return{...f,authority,callback,read,selection};
}
it("uses the readonly callback only for missing final inventory audio and revalidates it on every read",async()=>{
 const f=authorityFixture();
 expect((await f.authority.readOriginalSource(f.selection as never,signal)).bytes).toEqual(f.bytes);expect(f.callback).toHaveBeenCalledTimes(1);
 f.callback.mockRejectedValueOnce(Error("changed_original_receipt"));
 await expect(f.authority.readOriginalSource(f.selection as never,signal)).rejects.toThrow("changed_original_receipt");expect(f.callback).toHaveBeenCalledTimes(2);
});
it.each(["malformed_inventory","foreign_scope","visual_target","unlocked","wrong_capture","io"] as const)("never falls back around %s",async change=>{
 const f=authorityFixture();
 switch(change){
  case"malformed_inventory":f.input.checkpoint.context.inventory=[{}] as never;f.selection.origin.checkpoint_digest=compositionDigest(f.input.checkpoint);break;
  case"foreign_scope":f.producer.scope="project";(f.producer as unknown as {project_id:string}).project_id=`project_${"p".repeat(26)}`;break;
  case"visual_target":f.selection.target={role:"visual",shot_id:"shot_1"} as never;break;
  case"unlocked":f.parent.document.audio_tracks[0]!.locked=false;f.selection.admission_digest=compositionDigest(f.parent);f.selection.work.digest=compositionDigest(f.parent.document);break;
  case"wrong_capture":f.selection.origin.checkpoint_digest="c".repeat(64);break;
  case"io":vi.spyOn(f.authority.options.producerCheckpoints!,"get").mockRejectedValueOnce(Error("original_io_error"));break;
 }
 await expect(f.authority.readOriginalSource(f.selection as never,signal)).rejects.toThrow();expect(f.callback).not.toHaveBeenCalled();
});
it("rejects current native bytes changed after the retained record was authenticated",async()=>{
 const f=authorityFixture();f.read.mockResolvedValueOnce(new Uint8Array([9,9,9,9]));
 await expect(f.authority.readOriginalSource(f.selection as never,signal)).rejects.toThrow("composition_source_bytes_mismatch");
});
it("does not replace a present inventory row whose original record is unavailable",async()=>{
 const f=authorityFixture();f.input.checkpoint.context.inventory=[{artifact:f.artifact.content,operation:"visual",frame_index:0,path:f.source.record.path,size_bytes:f.bytes.length}] as never;
 f.selection.origin.checkpoint_digest=compositionDigest(f.input.checkpoint);
 await expect(f.authority.readOriginalSource(f.selection as never,signal)).rejects.toThrow("composition_artifact_record_mismatch");expect(f.callback).not.toHaveBeenCalled();
});
function admitted(f:ReturnType<typeof authorityFixture>){
 const digest=compositionDigest(f.parent),variant={id:"repair",revision:0,kind:"authored",purpose:"export",policy_version:"composition-v1",title_policy:"first_visual_shot"};
 const request={schema_version:1,id:"repair",parent_operation_id:f.parent.operation_id,expected_parent_digest:digest,task_session_id:f.parent.task_session_id,work:{kind:"existing",revision:f.parent.document.revision},variant,styles:[],origins:[f.selection.origin]};
 return compositionAdmissionSchema.parse({schema_version:1,id:request.id,request,task_id:f.parent.task_id,task_session_id:f.parent.task_session_id,scope:{kind:"global"},parent:{operation_id:f.parent.operation_id,admission_digest:digest,identity_digest:f.parent.identity_digest,input_digest:f.parent.input_digest,document_revision:f.parent.document.revision,run_created_at:f.input.run.created_at,pipeline_id:f.input.run.pipeline_id,pipeline_version:f.input.run.pipeline_version},document:f.parent.document,document_digest:compositionDigest(f.parent.document),output:f.parent.document.brief.output,variant,styles:[],provenance:[{operation_id:f.producer.operation_id,admission_digest:compositionDigest(f.producer),checkpoint_digest:compositionDigest(f.input.checkpoint),checkpoint:f.input.checkpoint}],sources:[{original:f.source.original,source:f.source.artifact,record:f.source.record,producer_operation_id:f.producer.operation_id,intended:{schema_version:1,id:`art_${"r".repeat(26)}`,task_id:f.parent.task_id,kind:"video",digest:f.artifact.digest,path:"sources/repair.mp4"}}],output_artifact:{schema_version:1,id:`art_${"o".repeat(26)}`,task_id:f.parent.task_id,kind:"video",path:"media/repair.mp4"}});
}
it("rechecks the retained receipt when verifying an already admitted composition",async()=>{
 const f=authorityFixture(),admission=admitted(f);
 await f.authority.verify(admission,signal);expect(f.callback).toHaveBeenCalledTimes(1);
 f.callback.mockRejectedValueOnce(Error("retained_receipt_changed_after_admission"));
 await expect(f.authority.verify(admission,signal)).rejects.toThrow("retained_receipt_changed_after_admission");expect(f.callback).toHaveBeenCalledTimes(2);
});
it.each([["visual","prepare"],["locked_clip","prepare"],["visual","verify"],["locked_clip","verify"]] as const)("refuses a legal generated candidate's %s usage before the retained callback in %s",async(change,stage)=>{
 const f=authorityFixture(),candidate=structuredClone(f.parent.document),ref={id:f.artifact.id,revision:f.artifact.revision};candidate.revision++;
 candidate.shots=[];candidate.timeline.clips=[];
 if(change==="visual"){
  candidate.shots=[{...structuredClone(f.parent.document.shots[2]!),candidates:[ref],selected_visual:ref,duration_frames:600,visual_motion:{kind:"native_video"}}];
  candidate.timeline.clips=[{id:"candidate_visual",shot_id:candidate.shots[0]!.id,artifact:ref,start_frame:0,duration_frames:600,source_in_frame:0}];
 }else candidate.audio_tracks[0]!.clips[0]!.gain=.2;
 const document=videoCreationDocumentSchema.parse(candidate),original=admitted(f),work={kind:"generated_candidate" as const,document,checkpoint_digest:f.selection.origin.checkpoint_digest};
 if(stage==="prepare")await expect(f.authority.prepare({...original.request,work},signal)).rejects.toThrow();
 else{const forged=compositionAdmissionSchema.parse({...original,request:{...original.request,work},document,document_digest:compositionDigest(document)});await expect(f.authority.verify(forged,signal)).rejects.toThrow();}
 expect(f.callback).not.toHaveBeenCalled();
});
