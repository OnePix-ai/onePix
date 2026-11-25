import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,productionSnapshotSchema,type ScreenplayV1} from "@onepix/domain";
import {shortDramaPipelineInputSchema,resolveProductionAuthoringBindings,compileProductionReferences,compileProductionStyle,canonicalCreationValue,productionPackageInputSchema,type ProductionPackageRecordV1} from "@onepix/application";
import {imageGenerationRequestSchema,selectImageGenerationSize,type ProviderRegistryLease} from "@onepix/model-ports";
import {inspectPng,inspectStoryboardPng,type ProductionCanvasNormalizer} from "@onepix/media/node";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {StandardAssetPort} from "@onepix/pipelines";
import {NativeDramaScreenplayOwner,type NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaAssetOwner} from "./asset-owner.js";
import type {NativeDramaDialogueOwner} from "./dialogue-owner.js";
import type {NativeProductionRequestOwner} from "./request-owner.js";
import type {NativeProductionStyleOwner} from "./style-owner.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {resolveDramaEnvironmentPlan} from "./environment.js";
export interface NativeDramaStoryboardOptions extends NativeDramaScreenplayOptions {
 lease:ProviderRegistryLease;requests:NativeProductionRequestOwner;images:Pick<StandardAssetPort,"generateImage">;
 preparedAssets:Pick<NativeDramaAssetOwner,"prepare">;dialogue:Pick<NativeDramaDialogueOwner,"produce">;canvas:Pick<ProductionCanvasNormalizer,"normalize">;styles?:Pick<NativeProductionStyleOwner,"resolve">;
}
const boardSchema=productionSnapshotSchema.shape.storyboards.element;
const retainedSchema=z.object({board:boardSchema,request:imageGenerationRequestSchema,original:artifactRefSchema,projection:resourceRefSchema,receipt:z.record(z.string(),z.json())}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const storyboardLayoutEvidence = "seams-and-panel-repetition";
export function rejectDramaStoryboardContactSheet(shotId: string): never {
 throw Object.assign(Error(`Storyboard for shot ${shotId} contains a contact sheet. It needs one full-frame opening image before video generation.`), {
  code:"PROVIDER_REJECTED",retryable:false,
 });
}
/** Actual selected bytes become conditional image inputs. Canonical screenplay and measured clocks remain unchanged. */
export class NativeDramaStoryboardOwner {
 private readonly options:NativeDramaStoryboardOptions;
 constructor(options:NativeDramaStoryboardOptions){this.options=options;}
 async preflight(admission:CreationAdmissionV2,screenplay:ScreenplayV1,signal:AbortSignal){
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_storyboard_original_owner");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input),plan=await resolveDramaEnvironmentPlan(options,admission,options.lease,screenplay,signal);signal.throwIfAborted();
  selectImageGenerationSize({width:input.output.width,height:input.output.height},options.lease.imageConfiguration?.(input.storyboard.selection));
  if(!options.styles&&admission.document.resource_bindings.some(row=>row.ref.kind==="style"))throw Error("production_style_owner_unavailable");
  for(const shot of input.shots)for(const purpose of ["storyboard","shot-video","composition"] as const){
   const style=options.styles?await options.styles.resolve(admission,input.style,signal,shot.shot_id,purpose):{value:input.style??{schema_version:1 as const,locked_invariants:[]},composition_fields:[] as Array<"brand"|"layout">};
   if(purpose==="composition")for(const field of ["brand","layout"] as const)if(input.style?.[field]&&!style.composition_fields?.includes(field))throw Error("production_style_composition_binding_unavailable");
   const ids=new Set(shot.visible_instance_ids.map(id=>input.instances.find(row=>row.instance_id===id)?.asset_id));ids.add(input.layouts.find(row=>row.id===shot.layout_id)!.scene.asset_id);
   const locked_invariants=[...style.value.locked_invariants,...input.asset_preparation.plan.assets.filter(row=>ids.has(row.definition.asset_id)).flatMap(row=>row.definition.invariants)];compileProductionStyle({...style.value,purpose,locked_invariants});
  }
  return plan;
 }
 async produce(admission:CreationAdmissionV2,signal:AbortSignal){
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_storyboard_original_owner");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input),screenplay=await new NativeDramaScreenplayOwner(options).resolve(admission,signal),capabilityPlan=await this.preflight(admission,screenplay.value,signal);
  const current=async(active:AbortSignal)=>{active.throwIfAborted();const owner=await options.authority.resolveProducerOwner(admission.operation_id,active);if(!same(owner.parent,admission)||options.lease.snapshot.snapshot_id!==admission.provider_snapshot?.id)throw Error("drama_storyboard_original_owner");};
  await current(signal);
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{if(!same(await options.originalAdmission(admission.task_id),admission))throw Error("drama_storyboard_original_owner");}}),stages=new NativeProductionStageStore({...options,admission}),prepared=await options.preparedAssets.prepare(admission,signal),dialogue=await options.dialogue.produce(admission,signal),bindings=await resolveProductionAuthoringBindings(input,prepared.packages,screenplay.value);
  const packages=[];for(const row of prepared.packages)packages.push(await this.hydrate(row,files,signal));
  const projections=[];
  // Compile every shot before the first storyboard call, including actual aggregate input-byte constraints.
  for(const performance of bindings.performances){
   const style=options.styles?await options.styles.resolve(admission,input.style,signal,performance.shot_id):{value:input.style??{schema_version:1 as const,locked_invariants:[]},sources:[]};
   if(!options.styles&&admission.document.resource_bindings.some(row=>row.ref.kind==="style"))throw Error("production_style_owner_unavailable");
   const node=capabilityPlan.nodes.find(row=>row.requirement.id===`storyboard_${performance.shot_id}`);if(!node)throw Error("drama_storyboard_capability_missing");
   const original=await options.requests.lookupNode(admission,`storyboard_${performance.shot_id}`,"image",signal);
   const retainedPrompt=original&&imageGenerationRequestSchema.parse(original.request).prompt;
   const value=await compileProductionReferences({schema_version:1,task_id:admission.task_id,performance,layout:bindings.layouts.find(row=>row.id===performance.layout.id),instances:bindings.instances,characters:bindings.characters,packages,capability:node,style:style.value},retainedPrompt);
   if(original&&(original.node.kind!=="storyboard"||original.node.input_digest!==productionDigest(value)))throw Error("drama_storyboard_original_binding");
   projections.push({value,reference:await files.putJson(value,signal),style:await files.putJson({schema_version:1,kind:"production-style-resolution",...style},signal)});
  }
  const storyboards=[];
  for(const row of projections){
   await current(signal);const {value,reference}=row,key=`board_${productionDigest([admission.identity_digest,value])}`,size=selectImageGenerationSize({width:input.output.width,height:input.output.height},options.lease.imageConfiguration?.(value.selection)),inputs=[];
   for(const source of value.inputs)inputs.push({kind:"reference_image" as const,resource:await files.imageResource(source.artifact,source.media_type,signal)});
   const request=imageGenerationRequestSchema.parse({task_id:admission.task_id,correlation_id:`correlation_${productionDigest(key).slice(0,26)}`,selection:value.selection,prompt:value.prompt,width:size.width,height:size.height,...(size.dimension_constraints?{dimension_constraints:size.dimension_constraints}:{}),inputs,parameters:{}}),cached=await stages.read(key,signal);
   let retained:z.infer<typeof retainedSchema>;
   if(cached!==undefined){retained=retainedSchema.parse(cached);if(!same(retained.request,request)||!same(retained.projection,reference)||retained.board.shot_id!==value.shot_id)throw Error("drama_storyboard_original_binding");}
   else{
    await options.requests.retain(admission,{kind:"storyboard",node_id:`storyboard_${value.shot_id}`,input_digest:productionDigest(value)},{capability:"image",snapshot:options.lease.snapshot,request},signal);
    const generated=await options.images.generateImage(request,signal),archive=signal.aborted?new AbortController().signal:signal;await files.retainArtifact(generated.artifact,archive);const original=await files.readArtifact(generated.artifact,archive);let media=generated.artifact,transformation:unknown;
    let canvasBytes=original.bytes;
    if(size.width!==input.output.width||size.height!==input.output.height||original.bytes[0]!==137){const normalized=await options.canvas.normalize({task_id:admission.task_id,correlation_id:request.correlation_id,bytes:original.bytes,source_digest:generated.artifact.digest,width:input.output.width,height:input.output.height},archive);media=(await files.putArtifact(normalized.bytes,"image","png",archive)).artifact;canvasBytes=normalized.bytes;transformation=normalized.evidence;}
    const {layout:frame_layout}=inspectStoryboardPng(canvasBytes,{width:input.output.width,height:input.output.height,maxBytes:16*1024*1024});
    const receipt={schema_version:1,kind:"drama-storyboard-generation",execution:await options.requests.execution(admission,request,archive),operation_id:admission.operation_id,shot_id:value.shot_id,request,request_digest:productionDigest(request),projection:reference,style_resolution:row.style,original:generated.artifact,output:media,...(transformation?{transformation}:{}),frame_layout,...(frame_layout==="regular-grid"?{frame_layout_evidence:storyboardLayoutEvidence}:{}),visual_assessment:"not-assessed"},generation_receipt=await files.putJson(receipt,archive);
    retained=retainedSchema.parse({board:{shot_id:value.shot_id,media,generation_receipt},request,original:generated.artifact,projection:reference,receipt});await stages.retain(key,retained,archive);
   }
   if(!same(await files.readJson(retained.board.generation_receipt,signal),retained.receipt)||!same(retained.receipt.request,request)||!same(retained.receipt.projection,reference)||!same(retained.receipt.style_resolution,row.style)||!same(retained.receipt.output,retained.board.media)||!same(retained.receipt.original,retained.original))throw Error("drama_storyboard_original_binding");
   const originalRequest=await options.requests.originalRequest(admission,{capability:"image",snapshot:options.lease.snapshot,request},signal);if(!same(originalRequest,request))throw Error("drama_storyboard_original_binding");
   await files.readArtifact(retained.original,signal);const actual=await files.readArtifact(retained.board.media,signal);inspectPng(actual.bytes,{width:input.output.width,height:input.output.height,maxBytes:16*1024*1024});
   if (retained.receipt.frame_layout === "regular-grid" && retained.receipt.frame_layout_evidence === storyboardLayoutEvidence) rejectDramaStoryboardContactSheet(value.shot_id);
   storyboards.push(retained.board);
  }
  await current(signal);const capabilityReference=await files.putJson(capabilityPlan,signal),manifest={schema_version:1,kind:"drama-storyboards",screenplay:screenplay.reference,assets:prepared.reference,dialogue:dialogue.reference,capability_plan:capabilityReference,storyboards,references:projections.map(row=>({shot_id:row.value.shot_id,projection:row.reference,style_resolution:row.style}))},reference=await files.putJson(manifest,signal);await stages.retain("storyboards",reference,signal);
  return{reference,screenplay,packages:prepared.packages,bindings,dialogue,capability_plan:{reference:capabilityReference,value:capabilityPlan},storyboards,references:projections};
 }
 private async hydrate(row:ProductionPackageRecordV1,files:NativeProductionFiles,signal:AbortSignal){
  const media:z.infer<typeof productionPackageInputSchema>["media"]=[];for(const view of row.package.view_set.views){if(media.some(value=>same(value.artifact,view.media)))continue;const {bytes}=await files.readArtifact(view.media,signal),media_type=bytes[0]===137?"image/png":bytes[0]===255?"image/jpeg":"image/webp";media.push({bytes:new Uint8Array(bytes),media_type,artifact:view.media});}return productionPackageInputSchema.parse({...row,media});
 }
}
