import {resourceRefSchema,pipelineCheckpointSchema,type ResourceRef,type PipelineCheckpointV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {buildDramaFinalDocument,shortDramaPipelineInputSchema,productionPlanSchema,selectedCompositionArtifacts,canonicalCreationValue,resolveShotDialogue} from "@onepix/application";
import {shortDramaSourceInventoryItemSchema,type ShortDramaSourceInventoryItemV1} from "@onepix/pipelines/composition-sources";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import type {NativeDramaVideoHost,NativeDramaVideoOptions} from "./video-production.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
import type {NativeDramaAuthoredAudio} from "./authored-audio.js";
interface Options extends NativeDramaScreenplayOptions {snapshots:Pick<NativeDramaSnapshotOwner,"verify"|"readInputs">;videos:Pick<NativeDramaVideoHost,"verify">;plans:NativeDramaVideoOptions["plans"];authoredAudio?:Pick<NativeDramaAuthoredAudio,"read">;}
export interface NativeDramaFinalInputs {
 document:VideoCreationDocumentV2;
 inventory:ShortDramaSourceInventoryItemV1[];
 authoredAudio?:{ original:{id:string;revision:number;digest:string}; inventory:ShortDramaSourceInventoryItemV1 }[];
 completedWorkflowRefs?:ReadonlyMap<string,string>;
}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Original native publications enter the existing composition/source owners. Reads can never regenerate missing media. */
export class NativeDramaFinalSources {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private files(admission:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{if(!same(await this.options.originalAdmission(admission.task_id),admission))throw Error("drama_final_original_owner");}});}
 private async resolve(admission:CreationAdmissionV2,snapshot:ResourceRef,videos:ResourceRef,signal:AbortSignal):Promise<NativeDramaFinalInputs>{
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("drama_final_original_owner");const owner=await options.authority.resolveProducerOwner(admission.operation_id,signal);if(!same(owner.parent,admission))throw Error("drama_final_original_owner");
  const stages=new NativeProductionStageStore({...options,admission}),files=this.files(admission);if(!same(await stages.read("videos",signal),videos))throw Error("drama_final_original_publication");
  const frozen=await options.snapshots.verify(admission,snapshot,signal),inputs=await options.snapshots.readInputs(admission,signal,snapshot),generated=await options.videos.verify(admission,snapshot,videos,signal),plan=productionPlanSchema.parse(await options.plans.read(admission,signal)),document=await buildDramaFinalDocument({task_id:admission.task_id,intent:{document:admission.document,work:shortDramaPipelineInputSchema.parse(admission.request.input).work},prepared:plan.document,screenplay:inputs.screenplay.value,clock:inputs.clock.value,snapshot:{reference:snapshot,value:frozen.snapshot},receipts:generated.receipts}),inventory:ShortDramaSourceInventoryItemV1[]=[];
  const authoredAudio:NonNullable<NativeDramaFinalInputs["authoredAudio"]>=[];
  for(const [index,board]of frozen.snapshot.storyboards.entries()){const record=await files.resolveRecord(board.media,signal);inventory.push(shortDramaSourceInventoryItemSchema.parse({artifact:board.media,frame_index:index,operation:"visual",path:record.path,size_bytes:record.size,generation_receipt:board.generation_receipt}));}
  for(const selected of selectedCompositionArtifacts(document)){
   const artifact=selected.content,matches=(ref:{id:string;revision:number})=>ref.id===selected.id&&ref.revision===selected.revision;
   const authored=selected.kind==="audio"&&document.audio_tracks.some(track=>(track.role==="music"||track.role==="effect")&&track.clips.some(clip=>matches(clip.artifact)));
   if(authored){
    const source=await options.authoredAudio?.read(admission,{id:selected.id,revision:selected.revision},signal);
    if(!source||!same(source.originalArtifact,artifact)||document.audio_tracks.some(track=>track.role==="dialogue"&&track.clips.some(clip=>matches(clip.artifact))))throw Error("drama_final_unbound_source");
    const item=shortDramaSourceInventoryItemSchema.parse({artifact:source.artifact,frame_index:null,operation:"authored_audio",path:source.record.path,size_bytes:source.record.size,generation_receipt:source.receipt});
    inventory.push(item);authoredAudio.push({original:{id:selected.id,revision:selected.revision,digest:selected.digest},inventory:item});continue;
   }
   const record=await files.resolveRecord(artifact,signal,512*1024*1024);
   // Equal media bytes can serve distinct utterances or shots. Authenticate each
   // logical use against its own producer instead of selecting by physical hash.
   const uses:{shot_id:string;operation:"visual"|"speech";utterance_id?:string;receipt:ResourceRef}[]=[];
   if(selected.kind==="video")for(const clip of document.timeline.clips.filter(row=>matches(row.artifact))){
    const video=generated.receipts.find(row=>row.shot_id===clip.shot_id),receipt=video?.requests.at(-1)?.receipt;
    if(!video||!receipt||!same(video.output,artifact))throw Error("drama_final_unbound_source");
    uses.push({shot_id:video.shot_id,operation:"visual",receipt});
   }
   if(selected.kind==="audio")for(const track of document.audio_tracks)for(const clip of track.clips.filter(row=>matches(row.artifact))){
    const binding=clip.dialogue_binding,dialogue=inputs.dialogue.find(row=>row.utterance_id===binding?.utterance_id),performance=frozen.snapshot.performances.find(row=>binding&&row.dialogue_cues.some(cue=>cue.utterance_id===binding.utterance_id));
    const row=performance&&resolveShotDialogue(performance,inputs.screenplay.value,frozen.snapshot.characters,frozen.snapshot.dialogue_mode==="voiceover"?"voiceover":"native").find(row=>row.cue.utterance_id===binding?.utterance_id);
    if(track.role!=="dialogue"||!binding||!dialogue||!performance||!row||row.utterance.role_id!==binding.role_id||dialogue.utterance_digest!==productionDigest(row.utterance)||dialogue.character_binding_digest!==productionDigest(row.character)||!same(dialogue.voice,row.character.voice)||binding.binding_digest!==productionDigest(dialogue)||!same(dialogue.canonical_audio,artifact))throw Error("drama_final_unbound_source");
    uses.push({shot_id:performance.shot_id,utterance_id:binding.utterance_id,operation:"speech",receipt:dialogue.generation_receipt});
   }
   if(!uses.length)throw Error("drama_final_unbound_source");
   for(const use of uses){const index=document.shots.findIndex(row=>row.id===use.shot_id);if(index<0)throw Error("drama_final_unbound_source");inventory.push(shortDramaSourceInventoryItemSchema.parse({artifact,frame_index:index,operation:use.operation,...(use.utterance_id?{utterance_id:use.utterance_id}:{}),path:record.path,size_bytes:record.size,generation_receipt:use.receipt}));}
  }
  return{document,inventory,...(authoredAudio.length?{authoredAudio}:{}),
   ...(generated.completedWorkflowRefs?{completedWorkflowRefs:generated.completedWorkflowRefs}:{})};
 }
 async prepare(admission:CreationAdmissionV2,snapshot:ResourceRef,videos:ResourceRef,signal:AbortSignal){const value=await this.resolve(admission,snapshot,videos,signal),work=await this.files(admission).putJson(value.document,signal);return{...value,work};}
 async read(raw:PipelineCheckpointV1,document:VideoCreationDocumentV2,signal:AbortSignal){
  const checkpoint=pipelineCheckpointSchema.parse(raw),admission=await this.options.originalAdmission(checkpoint.task_id);if(!admission||"kind"in admission.request||admission.request.pipeline_id!=="short-drama"||checkpoint.pipeline_id!=="short-drama"||checkpoint.completed_stage!=="produce_assets"||checkpoint.next_stage!=="post_production"||checkpoint.request_sha256!==admission.input_digest||!same(checkpoint.original_request,admission.request)||!same(checkpoint.context.input,admission.request.input))throw Error("drama_final_original_checkpoint");
  const snapshot=resourceRefSchema.parse(checkpoint.context.snapshot),videos=resourceRefSchema.parse(checkpoint.context.videos),work=resourceRefSchema.parse(checkpoint.context.production_work),plan=productionPlanSchema.parse(await this.options.plans.read(admission,signal)),value=await this.resolve(admission,snapshot,videos,signal);
  if(!same(checkpoint.context.production_plan,plan)||!same(value.document,document)||!same(await this.files(admission).readJson(work,signal),document)||!same(checkpoint.context.inventory,value.inventory))throw Error("drama_final_exact_projection");signal.throwIfAborted();return value;
 }
}
