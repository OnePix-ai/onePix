import {productionSnapshotSchema,resourceRefSchema,type ArtifactRef,type ResourceRef,type ProductionSnapshotV2} from "@onepix/domain";
import {productionSnapshotInputSchema,sealProductionSnapshot,productionValueDigest,type ProductionSnapshotInputV1,type VerifiedConditionedAppearance} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
export interface DramaStoryboardBarrierPorts {
 readAdmission(operationId:string):Promise<CreationAdmissionV2|undefined>;
 readInputs(admission:CreationAdmissionV2,signal:AbortSignal):Promise<unknown>;
 isCurrent(admission:CreationAdmissionV2,input:ProductionSnapshotInputV1,signal:AbortSignal):Promise<boolean>;
 verifyMedia(admission:CreationAdmissionV2,artifact:ArtifactRef,signal:AbortSignal):Promise<void>;
 verifyBindings(admission:CreationAdmissionV2,input:ProductionSnapshotInputV1,signal:AbortSignal):Promise<readonly VerifiedConditionedAppearance[] | void>;
 verifyResource(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal):Promise<void>;
 putJson(value:ProductionSnapshotV2,admission:CreationAdmissionV2,signal:AbortSignal):Promise<ResourceRef>;
}
/** Inputs come from the original retained checkpoint, never a caller-provided replacement snapshot. */
export class DramaStoryboardBarrierOwner {
 constructor(private readonly ports:DramaStoryboardBarrierPorts){}
 async seal(operationId:string,signal:AbortSignal){
  signal.throwIfAborted();const admission=await this.ports.readAdmission(operationId);if(!admission||admission.schema_version!==2||admission.operation_id!==operationId||"kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("drama_storyboard_original_admission");
  const input=productionSnapshotInputSchema.parse(await this.ports.readInputs(admission,signal));if(input.task_id!==admission.task_id||input.document.id!==admission.document.id||!await this.ports.isCurrent(admission,input,signal))throw Error("drama_storyboard_original_work");
  const media:ArtifactRef[]=[...input.storyboards.map(row=>row.media),...input.dialogue.map(row=>row.canonical_audio),...input.characters.flatMap(row=>row.voice?.reference_audio?[row.voice.reference_audio]:[]),...input.packages.flatMap(row=>[...row.package.view_set.views.map(view=>view.media),...row.package.sources.flatMap(source=>[source.source,...(source.normalized_source?[source.normalized_source]:[])])])];
  const resources:ResourceRef[]=[input.screenplay.reference,input.style.reference,input.clock.reference,input.capability_plan.reference,...(input.shot_styles??[]).map(row=>row.reference),...input.references.map(row=>row.reference),...input.storyboards.map(row=>row.generation_receipt),...input.dialogue.map(row=>row.generation_receipt),...input.packages.flatMap(row=>[row.reference,row.package.definition,...row.package.evidence,...row.package.view_set.views.map(view=>view.origin.evidence),...row.package.sources.flatMap(source=>[source.origin.kind==="asset-version"?source.origin.adoption:source.origin.evidence,...(source.transformation_receipt?[source.transformation_receipt]:[])])])];
  for(const artifact of new Map(media.map(ref=>[JSON.stringify(ref),ref])).values()){if(artifact.task_id!==admission.task_id)throw Error("drama_storyboard_original_scope");signal.throwIfAborted();await this.ports.verifyMedia(admission,artifact,signal);}
  for(const ref of new Map(resources.map(ref=>[JSON.stringify(ref),ref])).values()){if(ref.task_id!==admission.task_id)throw Error("drama_storyboard_original_scope");signal.throwIfAborted();await this.ports.verifyResource(admission,ref,signal);}
  const conditioned=await this.ports.verifyBindings(admission,input,signal);
  const snapshot=productionSnapshotSchema.parse(await sealProductionSnapshot(input,conditioned??[]));if(!await this.ports.isCurrent(admission,input,signal))throw Error("drama_storyboard_original_work");signal.throwIfAborted();const reference=resourceRefSchema.parse(await this.ports.putJson(snapshot,admission,signal));
  if(reference.task_id!==admission.task_id||reference.digest!==await productionValueDigest(snapshot,true))throw Error("drama_storyboard_publication_mismatch");if(!await this.ports.isCurrent(admission,input,signal))throw Error("drama_storyboard_original_work");signal.throwIfAborted();return{snapshot,reference};
 }
}
