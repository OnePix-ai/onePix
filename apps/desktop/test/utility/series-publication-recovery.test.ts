import {expect,it,vi} from "vitest";
import {creationAdmissionAuthorization,creationAdmissionIdentity,type CreationAdmissionV2} from "@onepix/agent-contracts";
import {creationStateSchema,producerCheckpointCaptureSchema,shortDramaPipelineInputSchema,type CreationStateV2} from "@onepix/application";
import {artifactRefSchema,pipelineCheckpointSchema,type TaskEventRecordV1,type TaskRunV1} from "@onepix/domain";
import {shortDramaPipelineOutputSchema} from "@onepix/pipelines";
import {canonicalNativeManifestSha256} from "../../../../packages/node-engine/src/internal/native-fs-guard/protocol.js";
import {productionBytesDigest,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeProductionStageStore} from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";

it("reconciles the reserved original episode without replay and refuses unsettled accounting",async()=>{
 const {f,input,options}=await dramaProductionHostFixture(),signal=new AbortController().signal,now="2026-11-11T00:00:00.000Z";
 const child=f.f.admission,task_id=child.task_id,project_id=`project_${"p".repeat(26)}`,rootTaskId=`task_${"r".repeat(26)}`;
 const root={...child,task_id:rootTaskId,task_session_id:`task_session_${"x".repeat(26)}`,operation_id:"root_series",scope:"project",project_id} as CreationAdmissionV2;
 root.request={schema_version:1,pipeline_id:"series-production",pipeline_version:"1.0.0",input:{recovery:{schema_version:1}}};
 root.input_digest=productionDigest(root.request);root.identity_digest=productionDigest(creationAdmissionIdentity(root));
 const json=(value:unknown,id=task_id)=>options.resources.putJson(id,value,signal);
 child.scope="project";child.project_id=project_id;child.source={kind:"series_child",execution_policy:{schema_version:1,mode:"direct",submitted_input_revision:child.document.revision}};
 child.series_parent={task_id:root.task_id,operation_id:root.operation_id,identity_digest:root.identity_digest,plan:await json({sealed:true},root.task_id),node_id:"episode_2"};
 const recovered=shortDramaPipelineInputSchema.parse({...input,dialogue_recovery:{schema_version:1,original_task_id:`task_${"o".repeat(26)}`,
  decisions:input.shots.flatMap(shot=>shot.dialogue_cues.map(cue=>({utterance_id:cue.utterance_id,kind:"reuse"}))),padding:[]}});
 child.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(recovered))};
 child.input_digest=productionDigest(child.request);child.identity_digest=productionDigest(creationAdmissionIdentity(child));
 const put=async(kind:"video"|"image",path:string,marker:string)=>{
  const bytes=new TextEncoder().encode(marker),record=await options.artifacts.put({task_id,path,kind,bytes});
  const artifact=artifactRefSchema.parse({schema_version:1,task_id,id:`art_${marker.repeat(26)}`,kind,digest:productionBytesDigest(bytes)});
  return {artifact,record};
 };
 const video=await put("video",`media/art_${"v".repeat(26)}.mp4`,"v"),thumbnail=await put("image",`media/art_${"t".repeat(26)}.png`,"t");
 const publication=await json({committed:true}),work=await json(child.document),snapshot=await json({snapshot:true}),assessment=await json({assessment:true}),thumbReceipt=await json({thumbnail:true});
 const media_summary={format:{duration:45,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:1080,height:1920}]};
 const output=shortDramaPipelineOutputSchema.parse({schema_version:1,task_id,pipeline:{id:"short-drama",version:"1.0.0"},final_video:video.artifact,thumbnail:thumbnail.artifact,
  snapshot,publication,work,assessment,media_summary,inventory:[
   {artifact:video.artifact,operation:"final",frame_index:null,path:video.record.path,size_bytes:video.record.size,generation_receipt:publication},
   {artifact:thumbnail.artifact,operation:"thumbnail",frame_index:null,path:thumbnail.record.path,size_bytes:thumbnail.record.size,generation_receipt:thumbReceipt},
  ]});
 const composition=await json({owner_id:"original_compositor"});
 await new NativeProductionStageStore({...options,admission:child}).retain("final",{output,composition},signal);
 const checkpoint=pipelineCheckpointSchema.parse({schema_version:1,task_id,pipeline_id:"short-drama",pipeline_version:"1.0.0",completed_stage:"finalize",next_stage:null,
  original_request:child.request,request_sha256:child.input_digest,external_task_refs:{},updated_at:now,context:{schema_version:2,task_id,input:child.request.input,
   screenplay:snapshot,assets:snapshot,dialogue:snapshot,storyboards:snapshot,videos:snapshot,snapshot,composition,output,inventory:output.inventory,verified:true,
   provider_snapshot:{provider_snapshot_id:child.provider_snapshot!.id,provider_snapshot_sha256:child.provider_snapshot!.id.slice("provider_snapshot_".length)}}});
 const capture=producerCheckpointCaptureSchema.parse({schema_version:1,producer:{operation_id:child.operation_id,task_id,task_session_id:child.task_session_id,scope:{kind:"project",project_id},
  admission_digest:productionDigest(child),identity_digest:child.identity_digest,input_digest:child.input_digest,run_created_at:now,pipeline_id:"short-drama",pipeline_version:"1.0.0"},
  checkpoint,checkpoint_digest:productionDigest(checkpoint)});
 const error={code:"WORKFLOW_FAILED" as const,message:"Task execution failed",retryable:false};
 let run:TaskRunV1={schema_version:1,task_id,origin:{kind:"creation",operation_id:child.operation_id,task_session_id:child.task_session_id},provider_invocation_scope:"direct",
  pipeline_id:"short-drama",pipeline_version:"1.0.0",status:"failed",error,created_at:now,updated_at:now};
 const events:TaskEventRecordV1[]=[
  {schema_version:1,task_id,journal_sequence:0,kind:"pipeline",event:{schema_version:1,type:"stage.completed",stage:"finalize",timestamp:now,sequence:0}},
  {schema_version:1,task_id,journal_sequence:1,kind:"trace",event:{schema_version:1,name:"pipeline.completed",attributes:{task_id},timestamp:now,sequence:0}},
  {schema_version:1,task_id,journal_sequence:2,kind:"pipeline",event:{schema_version:1,type:"pipeline.failed",error,timestamp:now,sequence:1}},
 ];
 const resultBody={schema_version:1,kind:"creation-provider-result",call_id:`provider_${"c".repeat(48)}`,request_digest:"c".repeat(64),provider_task_id:task_id,provider_snapshot_digest:child.provider_snapshot!.digest,output:{artifact:video.artifact}};
 const call={id:resultBody.call_id,provider_task_id:task_id,capability:"video",status:"succeeded",request_digest:resultBody.request_digest,provider_snapshot_digest:resultBody.provider_snapshot_digest,result_ref:await json(resultBody)};
 const childOperation={id:child.operation_id,provider_id:"desktop_pipeline",provider_receipt:task_id,dispatched_at:now,capability:"short-drama",status:"failed",input_digest:child.input_digest,
  authorization:creationAdmissionAuthorization(child),document_revision:child.document.revision,input_revision:child.input_revision,stage:"brief",
  resource_versions:child.document.resource_bindings,estimated_cost:{kind:"unknown"},created_at:now,updated_at:now,
  outcome:{status:"failed",provider_receipt:task_id,error:{code:error.code,retryable:false}}};
 const rootOperation={id:root.operation_id,status:"running",input_digest:root.input_digest,authorization:creationAdmissionAuthorization(root),provider_calls:[call]};
 let childState=creationStateSchema.parse({schema_version:2,revision:8,document:child.document,
  session:{task_session_id:child.task_session_id,phase:"working",scope:"project",project_id,execution_policy:child.source.execution_policy,
   current_stage:"brief",confirmations:[],resource_catalog_revision:child.resource_catalog_revision,created_at:now,updated_at:now},
  operations:[childOperation],parent_allowance:creationAdmissionAuthorization(child).parent_allowance,undo_stack:[],redo_stack:[],receipts:[]});
 const rootState={...childState,document:root.document,operations:[rootOperation]};
 const rows=[...await options.artifacts.list(task_id)].sort((a,b)=>a.path<b.path?-1:1);
 const manifest_sha256=canonicalNativeManifestSha256(rows.map((row,index)=>({index,relative_path:row.path,byte_count:row.size,sha256:row.sha256})));
 let intent={schema_version:1,protocol_version:"2.0",task_id,output_owner_task_id:task_id,project_id,attempt_id:"original_attempt",slot:1,
  expected_project_revision:0,expected_root_identity:"nfi1:windows:ffffffffffffffff:fedcba98765432100123456789abcdef",artifact_count:rows.length,total_bytes:rows.reduce((n,row)=>n+row.size,0),manifest_sha256,prepared_at:now,updated_at:now,state:"retained"};
 const reconcileOriginal=vi.fn(async(_expected:unknown,check:()=>Promise<void>)=>{await check();intent={...intent,state:"committed"};});
 let loseApplicationCommit=true;
 const complete=vi.fn(async(_run:TaskRunV1,result:unknown,check:()=>Promise<void>)=>{
  await check();
  if(loseApplicationCommit){loseApplicationCommit=false;throw Error("local_ack_interrupted");}
  events.push({schema_version:1,task_id,journal_sequence:3,kind:"pipeline",event:{schema_version:1,type:"pipeline.completed",output:result as never,timestamp:now,sequence:2}});
  run={...run,error:undefined,status:"completed"};
 });
 const save=vi.fn(async(state:CreationStateV2,expected:number)=>{if(childState.revision!==expected)return false;childState=structuredClone(state);return true;});
 const finish=vi.fn(async()=>({status:"succeeded"}));
 const {NativeSeriesPublicationRecovery}=await import("../../../../packages/node-engine/src/internal/utility/series/publication-recovery.js");
 const recovery=new NativeSeriesPublicationRecovery({...options,entry:()=>({originalAdmission:async()=>child,journal:{visit:async()=>{}},
  recoveryAdmission:()=>({signal,assertActive:()=>{},verify:async()=>{}}),controller:{recover:finish},
  sessions:{get:async(id:string)=>structuredClone(id===child.task_session_id?childState:rootState),store:{get:async()=>structuredClone(childState),getDocument:async()=>child.document,save}},
  dependencies:{clock:{now:()=>new Date(now)},tasks:{loadRun:async()=>run,loadMetadata:async()=>({created_at:now,input:"kind" in child.request?{}:child.request.input})},events:{read:async()=>events}}}) as never,
  assertReserved:async()=>root,captures:{getFinal:async()=>capture},intents:{load:async()=>intent as never},publisher:{reconcileOriginal},complete:complete as never,
  composition:()=>({readProjectReconciliationPublication:async()=>({publication:{video:{...video,probe:media_summary},
   thumbnail:{...thumbnail,receipt_ref:thumbReceipt},receipt_ref:publication,binding:{work_ref:work}}} as never)})});
 call.status="unknown";
 await expect(recovery.recover(child,signal)).rejects.toThrow();
 expect(reconcileOriginal).not.toHaveBeenCalled();
 call.status="succeeded";
 await expect(recovery.recover(child,signal)).rejects.toThrow("local_ack_interrupted");
 expect(childState.operations[0]?.status).toBe("running");
 expect(intent.state).toBe("committed");
 await expect(recovery.recover(child,signal)).resolves.toBe(true);
 expect(reconcileOriginal).toHaveBeenCalledTimes(2);
 expect(complete).toHaveBeenCalledTimes(2);
 expect(save).toHaveBeenCalledOnce();
 expect(events.map(row=>row.kind==="pipeline"?row.event.type:row.event.name)).toEqual(["stage.completed","pipeline.completed","pipeline.failed","pipeline.completed"]);
 expect(finish).toHaveBeenCalledOnce();
});
