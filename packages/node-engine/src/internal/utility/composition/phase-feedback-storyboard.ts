import {canonicalCreationValue,pipelineRunCompositionRecordSchema,selectedCompositionArtifacts,type CreationArtifactSourceSelection,type PhaseFeedbackStoryboardProof,type PipelineRunCompositionRecord,type PipelineRunCompositionStore} from "@onepix/application";
import type {CreationArtifactRevisionRef,VideoCreationDocumentV2} from "@onepix/domain";
import {historyJsonValueSchema} from "@onepix/domain";
import {compositionSourceEvidenceSchema} from "@onepix/media";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import {compositionDigest,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
import {feedbackStoryboardOwnerId,type DesktopPhaseFeedbackAuthority} from "./phase-feedback-authority.js";
import {DesktopPipelineSourceOwner} from "./pipeline-source-owner.js";
import type {DesktopPipelineRunCompositionPort,DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export function feedbackSourceTargets(document:VideoCreationDocumentV2,ref:CreationArtifactRevisionRef):CreationArtifactSourceSelection["target"][]{
 return [...document.shots.filter(shot=>same(shot.selected_visual,ref)).map(shot=>({role:"visual" as const,shot_id:shot.id})),...document.audio_tracks.flatMap(track=>track.clips.filter(clip=>same(clip.artifact,ref)).map(clip=>({role:"audio" as const,track_id:track.id,clip_id:clip.id,audio_role:track.role})))];
}
function inheritedSource(original:PipelineRunCompositionRecord,document:VideoCreationDocumentV2,ref:CreationArtifactRevisionRef){
 const required=feedbackSourceTargets(document,ref),previous=feedbackSourceTargets(original.document,ref);
 return required.length&&required.every(target=>previous.some(row=>same(row,target)))?original.sources.find(source=>same({id:source.original.id,revision:source.original.revision},ref)):undefined;
}
/** Verify every current logical source either against the immutable parent mapping or its exact child receipt. */
export async function verifyFeedbackStoryboardSources(options:DesktopPipelineRunCompositionPortOptions,original:PipelineRunCompositionRecord,owner:PipelineRunCompositionRecord,proof:PhaseFeedbackStoryboardProof,signal:AbortSignal){
 const selected=selectedCompositionArtifacts(owner.document);
 if(owner.sources.length!==selected.length)throw Error("phase_feedback_source_inventory_mismatch");
 const materializer=new DesktopPipelineSourceOwner(options);
 for(const artifact of selected){
  const ref={id:artifact.id,revision:artifact.revision},source=owner.sources.find(row=>same({id:row.original.id,revision:row.original.revision},ref));
  if(!source||source.original.digest!==artifact.digest)throw Error("phase_feedback_source_inventory_mismatch");
  const inherited=inheritedSource(original,owner.document,ref);
  if(inherited&&same(inherited,source))continue;
  const mappings:import("@onepix/application").PipelineSourceMaterialization[]=[];for(const receipt of source.materializations??[])mappings.push(await materializer.verifyReceipt(receipt,signal));
  const targets=feedbackSourceTargets(owner.document,ref);
  if(!mappings.some(mapping=>same(mapping.intended.artifact,source.artifact))||mappings.length!==targets.length||targets.some(target=>!mappings.some(mapping=>mapping.selection.kind==="creation-artifact"&&same(mapping.selection.original,ref)&&same(mapping.selection.target,target)&&same(mapping.feedback_derivation,proof)&&mapping.intended.artifact.digest===artifact.digest)))throw Error("phase_feedback_source_mapping_missing");
 }
}
export interface DesktopFeedbackStoryboardOptions extends DesktopPipelineRunCompositionPortOptions {
 feedbackAuthority:Pick<DesktopPhaseFeedbackAuthority,"verify">;
 owners:PipelineRunCompositionStore;
 composition:DesktopPipelineRunCompositionPort;
}
/** One local application has one immutable child. Lookup never calls the renderer or admits a source. */
export class DesktopFeedbackStoryboardService {
 constructor(readonly options:DesktopFeedbackStoryboardOptions){}
 async lookup(proof:PhaseFeedbackStoryboardProof,signal:AbortSignal){
  await this.options.feedbackAuthority.verify(proof,"read",signal);
  const owner=await this.options.owners.get(feedbackStoryboardOwnerId(proof));
  if(!owner)return undefined;
  if(owner.phase.kind!=="storyboard"||!same(owner.phase.feedback_derivation,proof))throw Error("phase_feedback_child_conflict");
  if(!await this.options.owners.getPublication(owner.id))return undefined;
  const publication=await this.options.composition.readStoryboardPublication(owner.id,signal);
  return {owner,publication};
 }
 async render(proof:PhaseFeedbackStoryboardProof,signal:AbortSignal){
  const o=this.options,verified=await o.feedbackAuthority.verify(proof,"fresh_effect",signal),id=feedbackStoryboardOwnerId(proof),document=verified.document;
  let owner=await o.owners.get(id);
  if(owner){if(owner.phase.kind!=="storyboard"||!same(owner.phase.feedback_derivation,proof)||!same(owner.document,document))throw Error("phase_feedback_child_conflict");}
  else{
   const sources:PipelineRunCompositionRecord["sources"]=[],materializer=new DesktopPipelineSourceOwner(o);
   for(const source of selectedCompositionArtifacts(document)){
    const ref={id:source.id,revision:source.revision},inherited=inheritedSource(verified.owner,document,ref);
    if(inherited){await verifiedCompositionBytes(o.artifacts,inherited.artifact,inherited.record,signal);sources.push(inherited);continue;}
    if(!o.creationAuthority?.originalSourceSelection)throw Error("phase_feedback_original_source_reader_missing");
    if(verified.owner.run.pipeline_id==="short-drama")throw Error("drama_phase_new_source_requires_native_adoption");
    const targets=feedbackSourceTargets(document,ref),materializations=[];
    for(const target of targets){
     await o.feedbackAuthority.verify(proof,"fresh_effect",signal);
     const selection=await o.creationAuthority.originalSourceSelection(proof.parent_operation_id,ref,target,signal);
     materializations.push(await materializer.materialize({task_id:verified.owner.run.task_id,pipeline_id:verified.owner.run.pipeline_id,context:verified.checkpoint.context,phase:"storyboard",feedback_derivation:proof,kind:selection.artifact.kind as "image"|"video"|"audio",source:selection},signal));
    }
    const first=materializations[0];if(!first)throw Error("phase_feedback_source_target_missing");
    const artifact=first.artifact,record=(await o.artifacts.list(artifact.task_id)).find(record=>record.path===first.path&&record.sha256===artifact.digest);
    if(!record)throw Error("phase_feedback_source_record_missing");
    await o.feedbackAuthority.verify(proof,"fresh_effect",signal);
    const executor=new FfmpegMediaExecutor({artifactStore:o.artifacts,runtime:o.runtime,utilityRoot:o.utilityRoot,inputBytes:{resolve:async requested=>same(requested,artifact)?verifiedCompositionBytes(o.artifacts,artifact,record,signal):undefined}});
    const result=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},{taskId:artifact.task_id,correlationId:`correlation_${compositionDigest([id,ref,"probe"]).slice(0,26)}`,signal});
    if(result.kind!=="composition-source")throw Error("phase_feedback_source_probe_missing");
    sources.push({artifact,record,original:{...ref,digest:source.digest},evidence:historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(result.evidence)),materializations:materializations.map(value=>value.source_receipt)});
   }
   const original=verified.owner;
   owner=pipelineRunCompositionRecordSchema.parse({...original,id,execution_id:`pipeline_execution_${compositionDigest(id)}`,phase:{kind:"storyboard",phase_id:proof.original.phase_id,feedback_derivation:proof,source_map:document.shots.map(shot=>({shot_id:shot.id,source:shot.selected_visual!,treatment:document.artifacts.some(artifact=>same({id:artifact.id,revision:artifact.revision},shot.selected_visual)&&"placeholder" in artifact&&artifact.placeholder)?"labelled-placeholder":"selected-source"}))},document,document_digest:compositionDigest(document),sources,variant:{id:"storyboard",revision:document.revision,purpose:"preview",policy_version:"production-phase-v1"},budget:{...original.budget,id:`phase_media_${compositionDigest(id)}`,parent:{id,digest:compositionDigest([original.budget,proof])}}});
   await o.feedbackAuthority.verify(proof,"fresh_effect",signal);
   await o.owners.admit(owner);
  }
  const publication=await o.composition.compose({task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,phase:"storyboard",feedback_derivation:proof,context:owner.checkpoint.context,document:owner.document},signal);
  return {owner,publication};
 }
}
