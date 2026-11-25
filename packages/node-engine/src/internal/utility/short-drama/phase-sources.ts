import {shortDramaPresentationSchema} from "@onepix/pipelines";
import {z} from "zod";
import {artifactRefSchema,pipelineCheckpointSchema,resourceRefSchema,historyJsonValueSchema,type PipelineCheckpointV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {productionPhaseDraftSchema,selectedCompositionArtifacts,canonicalCreationValue,type ProductionPhaseDraft,type PipelineRunCompositionRecord} from "@onepix/application";
import {compositionSourceEvidenceSchema} from "@onepix/media";
import {FfmpegMediaExecutor} from "@onepix/media/node";
import type {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import type {NativeDramaStoryboardOptions} from "./storyboard-production.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
import type {NativeDramaAuthoredAudio} from "./authored-audio.js";
export interface NativeDramaPhaseInputs {draft:ProductionPhaseDraft;document:VideoCreationDocumentV2;sources:PipelineRunCompositionRecord["sources"];}
interface Options extends NativeDramaStoryboardOptions {snapshots:Pick<NativeDramaSnapshotOwner,"verify"|"readInputs">;authoredAudio?:Pick<NativeDramaAuthoredAudio,"read">;runtime:ConstructorParameters<typeof FfmpegMediaExecutor>[0]["runtime"];utilityRoot:string;}
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Read-only native adapter into the shared phase/composition owners. No model, admission, artifact publication or clock adjustment. */
export class NativeDramaPhaseSources {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async read(raw:PipelineCheckpointV1,signal:AbortSignal):Promise<NativeDramaPhaseInputs>{
  const options=this.options,checkpoint=pipelineCheckpointSchema.parse(raw),admission=await options.originalAdmission(checkpoint.task_id);
  if(!admission||"kind"in admission.request||admission.request.pipeline_id!=="short-drama"||checkpoint.pipeline_id!=="short-drama"||checkpoint.completed_stage!=="plan_storyboards"||checkpoint.next_stage!=="prepare_production"||checkpoint.request_sha256!==admission.input_digest||!same(checkpoint.original_request,admission.request)||!same(checkpoint.context.input,admission.request.input)||checkpoint.context.task_id!==admission.task_id)throw Error("drama_phase_original_checkpoint");
  const owner=await options.authority.resolveProducerOwner(admission.operation_id,signal);if(!same(owner.parent,admission)||admission.provider_snapshot?.digest!==productionDigest(options.lease.snapshot)||!same(checkpoint.context.provider_snapshot,{provider_snapshot_id:options.lease.snapshot_id,provider_snapshot_sha256:options.lease.snapshot_id.slice("provider_snapshot_".length)}))throw Error("drama_phase_original_checkpoint");
  const stages=new NativeProductionStageStore({...options,admission}),files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{throw Error("drama_phase_sources_readonly");}}),snapshot=resourceRefSchema.parse(await stages.read("snapshot",signal)),script=z.object({reference:resourceRefSchema}).passthrough().parse(await stages.read("screenplay",signal));
  const presentation=await stages.read("composition-inputs",signal);if(presentation!==undefined){const value=shortDramaPresentationSchema.parse(presentation);if(!same(checkpoint.context.prepared_style,value.prepared_style)||!same(checkpoint.context.prepared_recipes,value.prepared_recipes))throw Error("drama_phase_original_presentation");}else if(checkpoint.context.prepared_style!==undefined||checkpoint.context.prepared_recipes!==undefined)throw Error("drama_phase_original_presentation");
  for(const key of ["assets","dialogue","storyboards"] as const)if(!same(checkpoint.context[key],await stages.read(key,signal)))throw Error("drama_phase_original_checkpoint");if(!same(checkpoint.context.screenplay,script.reference)||checkpoint.context.snapshot!==null&&!same(checkpoint.context.snapshot,snapshot))throw Error("drama_phase_original_checkpoint");
  await options.snapshots.verify(admission,snapshot,signal);const input=await options.snapshots.readInputs(admission,signal),document=input.document,sources:PipelineRunCompositionRecord["sources"]=[];
  for(const selected of selectedCompositionArtifacts(document)){
   const original=artifactRefSchema.parse(selected.content),authored=selected.kind==="audio"?await options.authoredAudio?.read(admission,{id:selected.id,revision:selected.revision},signal):undefined;
   if(authored&&!same(authored.originalArtifact,original))throw Error("drama_authored_audio_original_selection");
   const artifact=authored?.artifact??original;
   const {record,bytes}=authored??await files.readArtifact(artifact,signal);
   const executor=new FfmpegMediaExecutor({artifactStore:options.artifacts,runtime:options.runtime,utilityRoot:options.utilityRoot,
    inputBytes:{resolve:async ref=>same(ref,artifact)?bytes:undefined}});
   const probe=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},
    {taskId:admission.task_id,correlationId:`correlation_${productionDigest([admission.operation_id,selected.id,"drama-phase-probe"]).slice(0,26)}`,signal});
   if(probe.kind!=="composition-source")throw Error("drama_phase_source_probe");sources.push({artifact,record,original:{id:selected.id,revision:selected.revision,digest:selected.digest},evidence:historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(probe.evidence))});
  }
  const draft=productionPhaseDraftSchema.parse({schema_version:1,task_id:admission.task_id,pipeline_id:"short-drama",context:checkpoint.context,title:document.brief.title,objective:document.brief.objective,output:document.brief.output,narration_requested:false,shots:document.shots.map(shot=>({id:shot.id,text:shot.intent,duration_frames:shot.duration_frames,visual_prompt:shot.intent,source_in_frame:0,visual_motion:{kind:"still"}}))});
  signal.throwIfAborted();return{draft,document,sources};
 }
}
