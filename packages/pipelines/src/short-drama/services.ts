import type {PipelineStepRuntime} from "@onepix/application";
import type {ResourceRef,PipelineCheckpointV1,PipelineReviewV1} from "@onepix/domain";
import type {ShortDramaContextV1,ShortDramaPipelineOutputV1} from "./contracts.js";
export interface ShortDramaPipelineServices {readonly drama:{
 preflight(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<void>;
 resolveScreenplay(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareAssets(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 synthesizeDialogue(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 planStoryboards(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareProduction(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 produceAssets(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 postProduction(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 finalize(context:ShortDramaContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ShortDramaPipelineOutputV1>;
 verify(context:ShortDramaContextV1,output:ShortDramaPipelineOutputV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<void>;
 afterCheckpoint?(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;
};}
