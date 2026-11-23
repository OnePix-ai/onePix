import { projectProductionContinuation } from "@onepix/agent-execution";
import{canonicalCreationValue,pipelineAuthoringSchema,inheritPipelineVisualIntent,type ProductionPlan,type PipelineAuthoredShot}from"@onepix/application";
import{CreationExecutionInputFailure,type AgentExecutionRequestV1}from"@onepix/agent-planning";
import type{VideoCreationDocumentV2,PipelineRequestV1}from"@onepix/domain";

type Scope={document:VideoCreationDocumentV2;production:ProductionPlan;request?:PipelineRequestV1};
const same=(left:unknown,right:unknown)=>canonicalCreationValue(left)===canonicalCreationValue(right);
function reject(path:(string|number)[]):never {throw new CreationExecutionInputFailure({schema_version:1,issues:[{code:"invalid_value",path}]});}
/** Only the host-authenticated failed predecessor supplies these constraints. Proxy motion is never a final default. */
export function inheritFailedContinueMotion(execution:AgentExecutionRequestV1,scope:Scope,current:VideoCreationDocumentV2):AgentExecutionRequestV1 {
 const originals=scope.production.effective.shots;
 const originalInput=scope.request?.input;
 const parsedOriginal=originalInput&&"authoring"in originalInput?pipelineAuthoringSchema.safeParse(originalInput.authoring):undefined;
 const originalAuthoring=parsedOriginal?.success?parsedOriginal.data:undefined;
 const required=originals.filter(shot=>shot.visual_requirement?.motion==="required"||scope.document.shots.find(original=>original.id===shot.id)?.visual_requirement?.motion==="required");
 const continuation=execution.kind==="standard"&&execution.kind===scope.production.effective.pipeline_id
  ? projectProductionContinuation({document:current,production_phase:{production:scope.production}}) : undefined;
 if(continuation&&continuation.shots.some(shot=>(shot.status==="ready_image"||shot.status==="ready_video")&&
   !continuation.reuse.some(reused=>reused.shot_id===shot.shot_id)))reject(["input","authoring","shots"]);
 if(!required.length&&!continuation?.reuse.length)return execution;
 if((execution.kind!=="standard"&&execution.kind!=="asset-based")||execution.kind!==scope.production.effective.pipeline_id)reject(["kind"]);
 const authoring=execution.input.authoring;
 if(!authoring)reject(["input","authoring"]);
 const shots:PipelineAuthoredShot[]=authoring.shots??originals.map(shot=>({id:shot.id,visual_kind:authoring.visual_kind,duration_frames:shot.duration_frames}));
 if(shots.length!==originals.length||shots.some((shot,index)=>shot.id!==originals[index]?.id))reject(["input","authoring","shots"]);
 const inherited=shots.map((shot,index)=>{
  const adopted=continuation?.reuse.find(candidate=>candidate.shot_id===shot.id);
  const selected=adopted&&current.artifacts.find(artifact=>artifact.id===adopted.source_work.id&&artifact.revision===adopted.source_work.revision);
  if(adopted&&selected&&(selected.kind==="image"||selected.kind==="video")){
   const currentShot=current.shots.find(candidate=>candidate.id===shot.id)!;
   const { source: _source, source_artifact: _artifact, selection: _selection, animation: _animation, image_size: _imageSize, video_size: _videoSize, source_audio: _audio, visual_motion: _motion, ...rest }=shot;
   return {...rest,visual_kind:selected.kind,source_work:adopted.source_work,duration_frames:adopted.duration_frames,
    source_in_frame:adopted.source_in_frame,...(adopted.source_audio?{source_audio:adopted.source_audio}:{}),
    ...(currentShot.visual_motion?{visual_motion:currentShot.visual_motion}:{})};
  }
  const original=required.find(original=>original.id===shot.id);if(!original)return shot;
  const previous=scope.document.shots.find(previous=>previous.id===shot.id);
  const requirement=original.visual_requirement?.motion==="required"?original.visual_requirement:previous?.visual_requirement;
  const originalShot=originalAuthoring?.shots?.find(shot=>shot.id===original.id);
  const moving=original.visual_motion??((originalShot?.visual_kind??originalAuthoring?.visual_kind)==="video"?{kind:"native_video" as const}:undefined);
  const path=["input","authoring","shots",index] as (string|number)[];
  if(shot.visual_requirement?.motion==="optional")reject([...path,"visual_requirement","motion"]);
  if(moving?.kind!=="native_video"&&moving?.kind!=="image_pan_zoom")reject([...path,"visual_motion"]);
  const visualKind=moving.kind==="native_video"?"video":"image";
  if(shot.visual_kind!==visualKind)reject([...path,"visual_kind"]);
  if(shot.visual_motion&&shot.visual_motion.kind!==moving.kind)reject([...path,"visual_motion","kind"]);
  if(shot.animation?.mode==="provider"){
   const oldShot=originalAuthoring?.shots?.find(value=>value.id===shot.id);
   if(!oldShot||!same(oldShot.animation,shot.animation))reject([...path,"animation"]);
  }
  let source=false;
  if(shot.source_work){
   const artifact=current.artifacts.find(artifact=>same({id:artifact.id,revision:artifact.revision},shot.source_work));
   if(!artifact||artifact.kind!==visualKind||"placeholder"in artifact&&artifact.placeholder)reject([...path,"source_work"]);
   source=true;
  }
  if(shot.source_artifact){
   const artifact=current.artifacts.find(artifact=>artifact.kind===visualKind&&same(artifact.content,shot.source_artifact));
   if(!artifact||"placeholder"in artifact&&artifact.placeholder)reject([...path,"source_artifact"]);
   source=true;
  }
  if(shot.source){
   if(original.source?.kind!=="task-resource"||!same(original.source.ref,shot.source))reject([...path,"source"]);
   source=true;
  }
  if(!source&&execution.kind==="standard"&&!shot.selection&&"mode"in execution.input.visual&&execution.input.visual.mode==="none")reject(["input","visual"]);
  return{...shot,visual_requirement:shot.visual_requirement??requirement!,visual_motion:shot.visual_motion??moving};
 });
 const next=inheritPipelineVisualIntent({...authoring,shots:inherited},current.shots)!;
 return execution.kind==="standard"?{...execution,input:{...execution.input,authoring:next}}:{...execution,input:{...execution.input,authoring:next}};
}
