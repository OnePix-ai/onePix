import type {PipelineCheckpointV1,VideoCreationDocumentV2} from "@onepix/domain";
import type {NativeShortDramaOptions} from "./services.js";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaStoryboardOptions} from "./storyboard-production.js";
import {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import {NativeDramaPhaseSources} from "./phase-sources.js";
import {NativeDramaVideoHost} from "./video-production.js";
import {NativeDramaFinalSources} from "./final-sources.js";
import {readDramaEnvironment} from "./environment.js";
import {readSealedProductionPlan} from "../composition/production-plan-owner.js";
/** Cold native evidence adapters. Their constructors and reads cannot resolve a model, publish media or repair missing facts. */
export class NativeDramaEvidenceReaders {
 private readonly options:NativeShortDramaOptions;
 readonly preparation:{read:(checkpoint:PipelineCheckpointV1,signal:AbortSignal)=>ReturnType<NativeDramaPhaseSources["read"]>};
 readonly final:{read:(checkpoint:PipelineCheckpointV1,document:VideoCreationDocumentV2,signal:AbortSignal)=>ReturnType<NativeDramaFinalSources["read"]>};
 constructor(options:NativeShortDramaOptions){this.options=options;this.preparation={read:async(checkpoint,signal)=>(await this.forTask(checkpoint.task_id,signal)).phase.read(checkpoint,signal)};this.final={read:async(checkpoint,document,signal)=>(await this.forTask(checkpoint.task_id,signal)).final.read(checkpoint,document,signal)};}
 private async forTask(taskId:string,signal:AbortSignal){
  const options=this.options,admission=await options.entry().originalAdmission(taskId);if(!admission||admission.task_id!==taskId||"kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_evidence_original_owner");
  const composition=options.composition(),base:NativeDramaScreenplayOptions={...(options.retained?{retained:options.retained}:{}),artifacts:options.artifacts,resources:options.resources,manifest:options.manifest,originalAdmission:task=>options.entry().originalAdmission(task),authority:{resolveProducerOwner:(operation,active)=>composition.sourceAuthority.resolveProducerOwner(operation,active,true)}},lease=await readDramaEnvironment(base,admission,signal),native=composition.fullPipeline.options,plans={read:async(original:typeof admission,active:AbortSignal)=>(await readSealedProductionPlan(native,original.task_id,active)).plan},deny=async():Promise<never>=>{throw Error("drama_evidence_readonly");};
  const storyboard:NativeDramaStoryboardOptions={...base,lease,requests:options.requests,images:{generateImage:deny},preparedAssets:{prepare:deny},dialogue:{produce:deny},canvas:{normalize:deny}},snapshots=new NativeDramaSnapshotOwner({...storyboard,storyboards:{produce:deny},plans}),videos=new NativeDramaVideoHost({...base,lease,requests:options.requests,snapshots,plans,audio:options.audio,standardTaskServices:{create:()=>{throw Error("drama_evidence_readonly");}},runtime:native.runtime,utilityRoot:native.utilityRoot,materializeVideo:deny});
  return{phase:new NativeDramaPhaseSources({...storyboard,snapshots,runtime:native.runtime,utilityRoot:native.utilityRoot}),final:new NativeDramaFinalSources({...base,snapshots,videos,plans})};
 }
}
