import {resourceRefSchema,pipelineCheckpointSchema,type ResourceRef,type PipelineCheckpointV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {buildDramaFinalDocument,productionPlanSchema,selectedCompositionArtifacts,canonicalCreationValue} from "@onepix/application";
import {shortDramaSourceInventoryItemSchema,type ShortDramaSourceInventoryItemV1} from "@onepix/pipelines/composition-sources";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import type {NativeDramaVideoHost,NativeDramaVideoOptions} from "./video-production.js";
import {NativeProductionFiles} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
interface Options extends NativeDramaScreenplayOptions {snapshots:Pick<NativeDramaSnapshotOwner,"verify"|"readInputs">;videos:Pick<NativeDramaVideoHost,"verify">;plans:NativeDramaVideoOptions["plans"];}
export interface NativeDramaFinalInputs {document:VideoCreationDocumentV2;inventory:ShortDramaSourceInventoryItemV1[];}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Original native publications enter the existing composition/source owners. Reads can never regenerate missing media. */
export class NativeDramaFinalSources {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private files(admission:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{if(!same(await this.options.originalAdmission(admission.task_id),admission))throw Error("drama_final_original_owner");}});}
 private async resolve(admission:CreationAdmissionV2,snapshot:ResourceRef,videos:ResourceRef,signal:AbortSignal):Promise<NativeDramaFinalInputs>{
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_final_original_owner");const owner=await options.authority.resolveProducerOwner(admission.operation_id,signal);if(!same(owner.parent,admission))throw Error("drama_final_original_owner");
  const stages=new NativeProductionStageStore({...options,admission}),files=this.files(admission);if(!same(await stages.read("videos",signal),videos))throw Error("drama_final_original_publication");
  const frozen=await options.snapshots.verify(admission,snapshot,signal),inputs=await options.snapshots.readInputs(admission,signal,snapshot),generated=await options.videos.verify(admission,snapshot,videos,signal),plan=productionPlanSchema.parse(await options.plans.read(admission,signal)),document=await buildDramaFinalDocument({task_id:admission.task_id,prepared:plan.document,snapshot:{reference:snapshot,value:frozen.snapshot},receipts:generated.receipts}),inventory:ShortDramaSourceInventoryItemV1[]=[];
  for(const [index,board]of frozen.snapshot.storyboards.entries()){const record=await files.resolveRecord(board.media,signal);inventory.push(shortDramaSourceInventoryItemSchema.parse({artifact:board.media,frame_index:index,operation:"visual",path:record.path,size_bytes:record.size,generation_receipt:board.generation_receipt}));}
  for(const selected of selectedCompositionArtifacts(document)){
   const artifact=selected.content,record=await files.resolveRecord(artifact,signal,512*1024*1024),video=generated.receipts.find(row=>same(row.output,artifact)),dialogue=inputs.dialogue.find(row=>same(row.canonical_audio,artifact));
   const shot=video?.shot_id??(dialogue?frozen.snapshot.performances.find(row=>row.utterance_ids.includes(dialogue.utterance_id))?.shot_id:undefined),index=document.shots.findIndex(row=>row.id===shot),receipt=video?.requests.at(-1)?.receipt??dialogue?.generation_receipt;
   if(index<0||!receipt||!video&&!dialogue)throw Error("drama_final_unbound_source");inventory.push(shortDramaSourceInventoryItemSchema.parse({artifact,frame_index:index,operation:video?"visual":"speech",path:record.path,size_bytes:record.size,generation_receipt:receipt}));
  }
  return{document,inventory};
 }
 async prepare(admission:CreationAdmissionV2,snapshot:ResourceRef,videos:ResourceRef,signal:AbortSignal){const value=await this.resolve(admission,snapshot,videos,signal),work=await this.files(admission).putJson(value.document,signal);return{...value,work};}
 async read(raw:PipelineCheckpointV1,document:VideoCreationDocumentV2,signal:AbortSignal){
  const checkpoint=pipelineCheckpointSchema.parse(raw),admission=await this.options.originalAdmission(checkpoint.task_id);if(!admission||"kind"in admission.request||admission.request.pipeline_id!=="short-drama"||checkpoint.pipeline_id!=="short-drama"||checkpoint.completed_stage!=="produce_assets"||checkpoint.next_stage!=="post_production"||checkpoint.request_sha256!==admission.input_digest||!same(checkpoint.original_request,admission.request)||!same(checkpoint.context.input,admission.request.input))throw Error("drama_final_original_checkpoint");
  const snapshot=resourceRefSchema.parse(checkpoint.context.snapshot),videos=resourceRefSchema.parse(checkpoint.context.videos),work=resourceRefSchema.parse(checkpoint.context.production_work),plan=productionPlanSchema.parse(await this.options.plans.read(admission,signal)),value=await this.resolve(admission,snapshot,videos,signal);
  if(!same(checkpoint.context.production_plan,plan)||!same(value.document,document)||!same(await this.files(admission).readJson(work,signal),document)||!same(checkpoint.context.inventory,value.inventory))throw Error("drama_final_exact_projection");signal.throwIfAborted();return value;
 }
}
