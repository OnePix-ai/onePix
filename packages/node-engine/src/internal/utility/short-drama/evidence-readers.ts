import {resourceRefSchema} from "@onepix/domain";
import {NativeProductionStageStore} from "./records.js";
import {dramaFinalRecordSchema} from "./delivery.js";
import {productionDigest} from "./files.js";
import type {PipelineCheckpointV1,VideoCreationDocumentV2} from "@onepix/domain";
import type {NativeShortDramaOptions} from "./services.js";
import {NativeDramaScreenplayOwner,type NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaStoryboardOptions} from "./storyboard-production.js";
import {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import {NativeDramaPhaseSources} from "./phase-sources.js";
import {NativeDramaVideoHost} from "./video-production.js";
import {NativeDramaFinalSources} from "./final-sources.js";
import {NativeDramaAuthoredAudio} from "./authored-audio.js";
import {readDramaEnvironment} from "./environment.js";
import {readSealedProductionPlan} from "../composition/production-plan-owner.js";
/** Cold native evidence adapters. Their constructors and reads cannot resolve a model, publish media or repair missing facts. */
export class NativeDramaEvidenceReaders {
 private readonly options:NativeShortDramaOptions;
 readonly preparation:{read:(checkpoint:PipelineCheckpointV1,signal:AbortSignal)=>ReturnType<NativeDramaPhaseSources["read"]>};
 readonly final:{read:(checkpoint:PipelineCheckpointV1,document:VideoCreationDocumentV2,signal:AbortSignal)=>ReturnType<NativeDramaFinalSources["read"]>};
 constructor(options:NativeShortDramaOptions){this.options=options;this.preparation={read:async(checkpoint,signal)=>(await this.forTask(checkpoint.task_id,signal)).phase.read(checkpoint,signal)};this.final={read:async(checkpoint,document,signal)=>(await this.forTask(checkpoint.task_id,signal)).final.read(checkpoint,document,signal)};}
 /** A complete independently verified original bundle for native media reuse. No missing fact may be recreated. */
 async readProduction(taskId:string,signal:AbortSignal){
  const admission=await this.options.entry().originalAdmission(taskId);if(!admission||"kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_reuse_original_not_completed");const owner=await this.options.composition().sourceAuthority.resolveProducerOwner(admission.operation_id,signal,true),state=await this.options.entry().sessions.get(admission.task_session_id);if(productionDigest(owner.parent)!==productionDigest(admission)||owner.run.status!=="completed"||state?.operations.find(row=>row.id===admission.operation_id)?.status!=="succeeded")throw Error("drama_reuse_original_not_completed");
  const readers=await this.forTask(taskId,signal),stages=new NativeProductionStageStore({...this.options,admission,originalAdmission:id=>this.options.entry().originalAdmission(id)}),final=dramaFinalRecordSchema.parse(await stages.read("final",signal)),reference=final.output.snapshot,snapshot=await readers.snapshots.verify(admission,reference,signal),inputs=await readers.snapshots.readInputs(admission,signal,reference),videos=await readers.videos.verify(admission,reference,resourceRefSchema.parse(await stages.read("videos",signal)),signal);signal.throwIfAborted();return{admission,output:final.output,snapshot,inputs,receipts:videos.receipts};
 }
 private async forTask(taskId:string,signal:AbortSignal){
  const options=this.options,admission=await options.entry().originalAdmission(taskId);if(!admission||admission.task_id!==taskId||"kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_evidence_original_owner");
  const composition=options.composition(),base:NativeDramaScreenplayOptions={...(options.retained?{retained:options.retained}:{}),artifacts:options.artifacts,resources:options.resources,manifest:options.manifest,originalAdmission:task=>options.entry().originalAdmission(task),authority:{resolveProducerOwner:(operation,active)=>composition.sourceAuthority.resolveProducerOwner(operation,active,true)}};
  if(await new NativeProductionStageStore({...base,admission}).read("screenplay",signal)===undefined)throw Error("drama_evidence_screenplay_missing");
  const screenplay=await new NativeDramaScreenplayOwner(base).resolve(admission,signal),lease=await readDramaEnvironment(base,admission,screenplay.value,signal),native=composition.fullPipeline.options,plans={read:async(original:typeof admission,active:AbortSignal)=>(await readSealedProductionPlan(native,original.task_id,active)).plan},deny=async():Promise<never>=>{throw Error("drama_evidence_readonly");};
  const storyboard:NativeDramaStoryboardOptions={...base,lease,requests:options.requests,images:{generateImage:deny},preparedAssets:{prepare:deny},dialogue:{produce:deny},canvas:{normalize:deny}};
  const snapshots=new NativeDramaSnapshotOwner({...storyboard,storyboards:{produce:deny},plans,
   ...(options.dialogueRecovery?{dialogueRecovery:options.dialogueRecovery}:{})});
  const videos=new NativeDramaVideoHost({...base,...(options.supplement?{supplement:options.supplement}:{}),authenticateGeneration:options.authenticateGeneration,...(options.readPrimaryOutcome?{readPrimaryOutcome:options.readPrimaryOutcome}:{}),...(options.workflowCollections?{workflowCollections:options.workflowCollections}:{}),lease,requests:options.requests,snapshots,plans,audio:options.audio,standardTaskServices:{create:()=>{throw Error("drama_evidence_readonly");}},runtime:native.runtime,utilityRoot:native.utilityRoot,materializeVideo:deny});
  const authoredAudio=new NativeDramaAuthoredAudio({...base,sourceAuthority:composition.sourceAuthority,...(options.seriesAudio?{seriesAudio:options.seriesAudio}:{})});
  return{snapshots,videos,phase:new NativeDramaPhaseSources({...storyboard,snapshots,authoredAudio,runtime:native.runtime,utilityRoot:native.utilityRoot}),final:new NativeDramaFinalSources({...base,snapshots,videos,plans,authoredAudio})};
 }
}
