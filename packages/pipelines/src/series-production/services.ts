import type {PipelineStepRuntime} from "@onepix/application";
import type {ResourceRef,PipelineCheckpointV1,PipelineReviewV1} from "@onepix/domain";
import type {SeriesProductionContextV1,SeriesProductionOutputV1} from "./contracts.js";
export interface SeriesProductionServices {readonly series:{
 preflight(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<void>;
 resolve(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareScripts(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 prepareSharedAssets(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 materializeEpisodes(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 sealEpisodeInputs(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 produceEpisodes(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 assess(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<ResourceRef>;
 finalize(context:SeriesProductionContextV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<SeriesProductionOutputV1>;
 verify(context:SeriesProductionContextV1,output:SeriesProductionOutputV1,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<void>;
 afterCheckpoint?(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;
};}
