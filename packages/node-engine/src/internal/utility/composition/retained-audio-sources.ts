import {canonicalCreationValue,type CreationWorkSourceSelector,type PipelineRunCompositionRecord,type PipelineSourceMaterialization} from "@onepix/application";
import type {VideoCreationDocumentV2,CreationArtifactRevisionRef} from "@onepix/domain";
import {pipelineProductionDraft} from "@onepix/pipelines";
import type {CompletedRetainedAudioRequest} from "../media/creation-composition-authority.js";
import {createHash} from "node:crypto";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
type Source=PipelineRunCompositionRecord["sources"][number];
/** The caller has authenticated the completed publication; this grants only its unchanged locked audio. */
export function completedRetainedAudioSource(input:CompletedRetainedAudioRequest,owner:PipelineRunCompositionRecord):Source{
 const fail=():never=>{throw Error("composition_retained_audio_binding_mismatch");};
 const {parent,producer,run,checkpoint,artifact,document}=input,originalDocument=parent.document;
 if(document.work_kind!=="video"||producer.document.work_kind!=="video"||artifact.kind!=="video"||owner.phase.kind!=="final"||
  run.status!=="completed"||run.origin?.kind!=="creation"||run.origin.operation_id!==producer.operation_id||run.origin.task_session_id!==producer.task_session_id||
  !same(owner.run,{task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin})||
  producer.task_id!==run.task_id||parent.task_session_id!==producer.task_session_id||document.id!==parent.document.id||document.id!==owner.document.id||producer.document.id!==owner.document.id||
  parent.scope!==producer.scope||parent.project_id!==producer.project_id||!same(owner.scope,producer.scope==="global"?{kind:"global"}:{kind:"project",project_id:producer.project_id})||
  !same(owner.request,producer.request)||owner.request_digest!==producer.input_digest||checkpoint.task_id!==run.task_id||checkpoint.pipeline_id!==run.pipeline_id||checkpoint.pipeline_version!==run.pipeline_version||
  checkpoint.completed_stage!=="finalize"||checkpoint.next_stage!==null||checkpoint.request_sha256!==producer.input_digest||!same(checkpoint.original_request,producer.request)||
  !same(owner.snapshots.creation,{operation_id:producer.operation_id,task_session_id:producer.task_session_id,admission_digest:createHash("sha256").update(canonicalCreationValue(producer)).digest("hex"),identity_digest:producer.identity_digest,input_digest:producer.input_digest,source_kind:producer.source.kind})||
  !same(checkpoint.context.composition&&typeof checkpoint.context.composition==="object"&&!Array.isArray(checkpoint.context.composition)?checkpoint.context.composition.document:undefined,owner.document)||
  (checkpoint.context.composition as {owner_id?:unknown}|undefined)?.owner_id!==owner.id||
  !owner.document.artifacts.some(row=>same(row,artifact))||!document.artifacts.some(row=>same(row,artifact))||!originalDocument.artifacts.some(row=>same(row,artifact)))return fail();
 const ref={id:artifact.id,revision:artifact.revision},tracks=document.audio_tracks.filter(track=>track.clips.some(clip=>same(clip.artifact,ref)));
 if(!tracks.length||originalDocument.work_kind!=="video"||tracks.some(track=>!track.locked||track.role!=="source"||!owner.document.audio_tracks.some(original=>same(original,track))||!originalDocument.audio_tracks.some(original=>same(original,track)))||
   document.shots.some(shot=>same(shot.selected_visual,ref))||document.timeline.clips.some(clip=>same(clip.artifact,ref)))return fail();
 const source=owner.sources.find(row=>same(row.original,{...ref,digest:artifact.digest}));
 if(!source||!source.materializations?.length||!same(source.artifact,artifact.content)||source.record.task_id!==producer.task_id||source.record.kind!=="video"||source.record.sha256!==artifact.digest)return fail();
 return source;
}
export function retainedAudioTargets(document:VideoCreationDocumentV2,ref:CreationArtifactRevisionRef){return document.audio_tracks.flatMap(track=>track.clips.filter(clip=>same(clip.artifact,ref)).map(clip=>({role:"audio" as const,track_id:track.id,clip_id:clip.id,audio_role:track.role})));}
/** Complete the original storyboard's selected audio inventory through the existing source owner. */
export async function prepareRetainedAudioSources(document:VideoCreationDocumentV2,original:VideoCreationDocumentV2,existing:readonly Source[],copy:(source:CreationWorkSourceSelector)=>Promise<Omit<Source,"original">>,signal:AbortSignal):Promise<Source[]>{
 const sources=[...existing],seen=new Set<string>();
 for(const track of document.audio_tracks)for(const clip of track.clips){
  signal.throwIfAborted();const ref=clip.artifact,key=canonicalCreationValue(ref);if(seen.has(key))continue;seen.add(key);
  const artifact=document.artifacts.find(row=>same({id:row.id,revision:row.revision},ref));if(!artifact||artifact.kind!=="audio"&&artifact.kind!=="video")throw Error("retained_audio_source_missing");
  const present=sources.find(row=>same({id:row.original.id,revision:row.original.revision},ref));
  if(present){if(present.original.digest!==artifact.digest||present.artifact.digest!==artifact.digest)throw Error("retained_audio_source_conflict");continue;}
  const targets=retainedAudioTargets(document,ref),previous=retainedAudioTargets(original,ref);
  if(!targets.length||targets.some(target=>!previous.some(row=>same(row,target))))throw Error("retained_audio_original_target_missing");
  const copies=[];for(const target of targets)copies.push(await copy({kind:"creation-work",original:ref,target}));
  const first=copies[0]!;if(copies.some(row=>row.artifact.digest!==artifact.digest||row.artifact.kind!==artifact.kind)||copies.some(row=>!row.materializations?.length))throw Error("retained_audio_copy_mismatch");
  sources.push({...first,original:{...ref,digest:artifact.digest},materializations:copies.flatMap(row=>row.materializations!)});
 }
 return sources;
}
/** Final reuse is read-only and limited to the identical original audio targets. */
export function retainedAudioSource(document:VideoCreationDocumentV2,artifact:VideoCreationDocumentV2["artifacts"][number],owner:PipelineRunCompositionRecord):Source|undefined{
 const ref={id:artifact.id,revision:artifact.revision},targets=retainedAudioTargets(document,ref);if(!targets.length)return undefined;
 const previous=retainedAudioTargets(owner.document,ref);if(targets.some(target=>!previous.some(row=>same(row,target))))throw Error("retained_audio_final_target_mismatch");
 const source=owner.sources.find(row=>same({id:row.original.id,revision:row.original.revision},ref));
 if(!source||source.original.digest!==artifact.digest||!source.materializations?.length)throw Error("retained_audio_original_mapping_missing");return source;
}

/** Receipts have already passed the original source owner's byte and authority checks. */
export function assertRetainedAudioSourceProofs(
 document:VideoCreationDocumentV2, artifact:VideoCreationDocumentV2["artifacts"][number],
 owner:PipelineRunCompositionRecord, source:Source, proofs:readonly PipelineSourceMaterialization[],
):void {
 const fail=():never=>{throw Error("retained_audio_original_proof_mismatch");};
 const ref={id:artifact.id,revision:artifact.revision},targets=retainedAudioTargets(document,ref);
 if(!targets.length||!source.materializations?.length||document.id!==owner.document.id||
   !owner.document.artifacts.some(row=>same(row,artifact))||
   !same(source.original,{...ref,digest:artifact.digest})||source.artifact.digest!==artifact.digest||
   !proofs.some(proof=>same(proof.intended.artifact,source.artifact)))return fail();
 // A creation-work read still needs its exact original audio target. A visual
 // permission never substitutes for a retained audio permission.
 if(targets.every(target=>proofs.some(proof=>proof.selection.kind==="creation-artifact"&&
   same(proof.selection.original,ref)&&same(proof.selection.target,target)&&
   proof.intended.artifact.digest===artifact.digest)))return;
 const phase=owner.phase;
 if(phase.kind!=="storyboard"||phase.feedback_derivation||source.artifact.kind!=="video"||
   !same(owner.checkpoint.original_request,owner.request)||
   !same(owner.checkpoint.context.input,owner.request.input))return fail();
 const kind=owner.run.pipeline_id;
 if(kind!=="standard"&&kind!=="asset-based")return fail();
 const draft=pipelineProductionDraft(kind,owner.checkpoint.context as never);
 for(const target of targets){
  const track=document.audio_tracks.find(row=>row.id===target.track_id);
  const original=owner.document.audio_tracks.find(row=>row.id===target.track_id);
  const clip=track?.clips.find(row=>row.id===target.clip_id);
  const shot=owner.document.shots.find(row=>track?.id===`source_${row.id}`&&same(row.selected_visual,ref));
  const authored=shot&&draft.shots.find(row=>row.id===shot.id);
  const selected=authored&&"source" in authored?authored.source:undefined;
  if(!track||!original||!clip||!shot||!authored?.source_audio||selected?.kind!=="task-resource")return fail();
  const visual=owner.document.timeline.clips.filter(row=>row.shot_id===shot.id);
  if(target.audio_role!=="source"||!same(track,original)||
    authored.source_audio.locked!==track.locked||authored.source_audio.gain!==clip.gain||
    clip.id!==`source_clip_${shot.id}`||clip.duration_frames!==authored.duration_frames||
    clip.source_in_frame!==(authored.source_in_frame??0)||visual.length!==1||
    clip.start_frame!==visual[0]!.start_frame||clip.duration_frames!==visual[0]!.duration_frames||
    clip.source_in_frame!==visual[0]!.source_in_frame||
    !phase.source_map.some(row=>row.shot_id===shot.id&&row.treatment==="selected-source"&&same(row.source,ref)))return fail();
  if(!proofs.some(proof=>proof.phase==="storyboard"&&proof.production_plan===undefined&&
    same(proof.selection,selected)&&proof.source.kind==="task-resource"&&same(proof.source.ref,selected.ref)&&
    same(proof.run,owner.run)&&same(proof.request,owner.request)&&proof.request_digest===owner.request_digest&&
    same(proof.checkpoint,owner.checkpoint)&&proof.checkpoint_digest===owner.checkpoint_digest&&
    same(proof.workspace,owner.workspace)&&proof.workspace_root_digest===owner.workspace_root_digest&&
    same(proof.intended.artifact,source.artifact)&&proof.intended.path===source.record?.path))return fail();
 }
}
