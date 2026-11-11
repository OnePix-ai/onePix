import type {PipelineStepRuntime} from "@onepix/application";
import type {ResourceRef,PipelineCheckpointV1,PipelineReviewV1} from "@onepix/domain";
import type {ShortDramaPresentationV1,ShortDramaContextV2,ShortDramaPipelineOutputV1,ShortDramaPreparedV1,ShortDramaProducedV1} from "./contracts.js";
export interface ShortDramaPipelineServices {readonly drama:{
 preflight(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ShortDramaPresentationV1|void>;
 resolveScreenplay(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareAssets(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 synthesizeDialogue(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 planStoryboards(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareProduction(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ShortDramaPreparedV1>;
 produceAssets(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ShortDramaProducedV1>;
 postProduction(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 finalize(context:ShortDramaContextV2,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ShortDramaPipelineOutputV1>;
 verify(context:ShortDramaContextV2,output:ShortDramaPipelineOutputV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<void>;
 afterCheckpoint?(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;
 retainedExport?:{
  preflight(context:ShortDramaContextV2,signal:AbortSignal):Promise<void>;
  produce(context:ShortDramaContextV2,signal:AbortSignal):Promise<ResourceRef>;
  finalize(context:ShortDramaContextV2,signal:AbortSignal):Promise<ShortDramaPipelineOutputV1>;
 };
};}
