import type {AssetPackageV1,AssetSourceBindingV1,PipelineCheckpointV1,PipelineReviewV1} from "@onepix/domain";
import type {AssetPreparationPipelineInputV1,AssetPreparationPipelineOutputV1} from "./contracts.js";
export interface AssetPreparationPipelineServices {readonly assets:{
 preflight(taskId:string,input:AssetPreparationPipelineInputV1,signal:AbortSignal):Promise<void>;
 normalize(taskId:string,input:AssetPreparationPipelineInputV1,signal:AbortSignal):Promise<readonly AssetSourceBindingV1[]>;
 prepare(taskId:string,input:AssetPreparationPipelineInputV1,sources:readonly AssetSourceBindingV1[],signal:AbortSignal):Promise<readonly AssetPackageV1[]>;
 deliver(taskId:string,input:AssetPreparationPipelineInputV1,packages:readonly AssetPackageV1[],signal:AbortSignal):Promise<AssetPreparationPipelineOutputV1>;
 verify(taskId:string,input:AssetPreparationPipelineInputV1,packages:readonly AssetPackageV1[],output:AssetPreparationPipelineOutputV1,signal:AbortSignal):Promise<void>;
 afterCheckpoint?(checkpoint:PipelineCheckpointV1,signal:AbortSignal):Promise<PipelineReviewV1|undefined>;
};}
