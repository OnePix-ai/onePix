import {applyNativeDramaPresentation} from "./presentation.js";
import {z} from "zod";
import {productionSnapshotSchema,resourceRefSchema,type ResourceRef,type ProductionDependencyV1} from "@onepix/domain";
import {shortDramaPipelineInputSchema,productionSnapshotInputSchema,productionPackageRecordSchema,productionPackageInputSchema,productionAssetViewNodeId,productionStyleInputSchema,buildDramaStoryboardDocument,canonicalCreationValue,type ProductionSnapshotInputV1,type ProductionPlan,type VerifiedConditionedAppearance} from "@onepix/application";
import {imageGenerationRequestSchema,parseSpeechRequest} from "@onepix/model-ports";
import {inspectDialogueWav} from "@onepix/media/node";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import {NativeAssetViewNodeStore} from "../assets/preparation-owner.js";
import {DramaStoryboardBarrierOwner} from "./storyboard-owner.js";
import type {NativeDramaStoryboardOwner,NativeDramaStoryboardOptions} from "./storyboard-production.js";
import type {NativeDramaDialogueRecovery} from "./dialogue-owner.js";
import {NativeProductionFiles,productionDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
interface Options extends NativeDramaStoryboardOptions {storyboards:Pick<NativeDramaStoryboardOwner,"produce">;plans?:{read(admission:CreationAdmissionV2,signal:AbortSignal):Promise<ProductionPlan>};dialogueRecovery?:NativeDramaDialogueRecovery;}
const metadataSchema=productionSnapshotInputSchema.omit({packages:true}).extend({packages:z.array(productionPackageRecordSchema).max(64)});
const styleSchema=productionStyleInputSchema.omit({purpose:true,technical_view:true});
const object=z.record(z.string(),z.json());
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Original native facts are rehydrated only in memory. Checkpoints and task JSON never contain decoded image bytes. */
export class NativeDramaSnapshotOwner {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private files(admission:CreationAdmissionV2){return new NativeProductionFiles({...this.options,task_id:admission.task_id,admit:async()=>{if(!same(await this.options.originalAdmission(admission.task_id),admission))throw Error("drama_snapshot_original_owner");}});}
 private stages(admission:CreationAdmissionV2){return new NativeProductionStageStore({...this.options,admission});}
 private async current(admission:CreationAdmissionV2,signal:AbortSignal){const owner=await this.options.authority.resolveProducerOwner(admission.operation_id,signal);return same(owner.parent,admission)&&same(await this.options.originalAdmission(admission.task_id),admission);}
 async prepare(admission:CreationAdmissionV2,signal:AbortSignal){
  if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video"||!await this.current(admission,signal))throw Error("drama_snapshot_original_owner");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input),prepared=await this.options.storyboards.produce(admission,signal),files=this.files(admission),document=await buildDramaStoryboardDocument({original:admission.document,input,screenplay:prepared.screenplay,clock:prepared.dialogue.clock,performances:prepared.bindings.performances,dialogue:prepared.dialogue.bindings,storyboards:prepared.storyboards});
  document.production={schema_version:1,recipe:{id:"short-drama",version:"1.0.0"},screenplay:admission.document.production?.screenplay??prepared.screenplay.reference,assets_manifest:resourceRefSchema.parse(await this.stages(admission).read("assets",signal))};
  Object.assign(document,await this.presentation(admission,document,signal));
  const globalStyle=this.options.styles?await this.options.styles.resolve(admission,input.style,signal):{value:input.style??{schema_version:1 as const,locked_invariants:[]},sources:[]},style=styleSchema.parse(globalStyle.value),shot_styles=[];
  for(const row of prepared.references){const resolved=object.parse(await files.readJson(row.style,signal)),value=styleSchema.parse(resolved.value);shot_styles.push({shot_id:row.value.shot_id,value,reference:await files.putJson(value,signal)});}
  const consumptions:ProductionDependencyV1[]=[];
  for(const row of prepared.packages)for(const view of row.package.view_set.views){
   const evidence=object.parse(await files.readJson(view.origin.evidence,signal)),consumer=await productionAssetViewNodeId(row.package.scope,row.package.asset_id,view.angle,view.custom_angle),consumed=object.parse(evidence.style_consumption??{});
   consumptions.push({consumer,consumer_kind:"asset-view",source_kind:"style",source_id:`style_${view.id}`,digest:productionDigest(consumed),fields:Object.keys(consumed)});
   if(view.origin.kind==="generation"){
    const request=imageGenerationRequestSchema.parse(await this.options.requests.originalRequest(admission,{capability:"image",snapshot:this.options.lease.snapshot,request:{task_id:admission.task_id,correlation_id:`correlation_${view.id.slice(5,31)}`}},signal));
    for(const reference of request.inputs){for(const source of row.package.view_set.views.filter(source=>source.id!==view.id&&source.media.digest===reference.resource.digest))consumptions.push({consumer,consumer_kind:"asset-view",source_kind:"node",source_id:await productionAssetViewNodeId(row.package.scope,row.package.asset_id,source.angle,source.custom_angle),digest:source.media.digest,fields:["selected_media"]});}
   }
  }
  const metadata=metadataSchema.parse({task_id:admission.task_id,...(input.video.dialogue_route==="voiceover"?{dialogue_mode:"voiceover"}:{}),id:`snapshot_${productionDigest(admission.operation_id).slice(0,40)}`,revision:0,document,screenplay:{reference:prepared.screenplay.reference,value:prepared.screenplay.value},packages:prepared.packages,...prepared.bindings,dialogue:prepared.dialogue.bindings,storyboards:prepared.storyboards,style:{reference:await files.putJson(style,signal),value:style},shot_styles,capability_plan:prepared.capability_plan,clock:{reference:await files.putJson(prepared.dialogue.clock,signal),value:prepared.dialogue.clock},references:prepared.references.map(({reference,value})=>({reference,value})),consumptions});
  const retained=await files.putJson(metadata,signal);await this.stages(admission).retain("snapshot-inputs",retained,signal);const result=await this.barrier(admission).seal(admission.operation_id,signal);await this.stages(admission).retain("snapshot",result.reference,signal);return{...result,document};
 }
 async sealPlan(admission:CreationAdmissionV2,plan:ProductionPlan,signal:AbortSignal){
  if(!this.options.plans||!same(await this.options.plans.read(admission,signal),plan))throw Error("drama_snapshot_original_plan");
  const files=this.files(admission),stages=this.stages(admission),initialRef=resourceRefSchema.parse(await stages.read("snapshot",signal));await this.verify(admission,initialRef,signal);
  const original=metadataSchema.parse(await files.readJson(resourceRefSchema.parse(await stages.read("snapshot-inputs",signal)),signal));
  if(plan.request_digest!==admission.input_digest||plan.prepared_document_digest!==productionDigest(original.document))throw Error("drama_snapshot_original_plan");
  if(same(plan.document,original.document))return this.verify(admission,initialRef,signal);
  const hash=productionDigest(plan),metadata=metadataSchema.parse({...original,id:`snapshot_${hash.slice(0,40)}`,revision:original.revision+1,document:plan.document}),metadataRef=await files.putJson(metadata,signal);await stages.retain(`plan_inputs_${hash}`,metadataRef,signal);
  const saved=await stages.read(`plan_snapshot_${hash}`,signal),result=await this.barrier(admission,saved===undefined?undefined:resourceRefSchema.parse(saved),metadataRef).seal(admission.operation_id,signal);await stages.retain(`plan_snapshot_${hash}`,result.reference,signal);return result;
 }
 private async metadataReference(admission:CreationAdmissionV2,signal:AbortSignal,selected?:ResourceRef){
  const stages=this.stages(admission),initial=resourceRefSchema.parse(await stages.read("snapshot",signal));
  if(!selected||same(selected,initial))return resourceRefSchema.parse(await stages.read("snapshot-inputs",signal));
  if(!this.options.plans)throw Error("drama_snapshot_original_selection");const plan=await this.options.plans.read(admission,signal),hash=productionDigest(plan),retained=resourceRefSchema.parse(await stages.read(`plan_snapshot_${hash}`,signal));if(!same(selected,retained))throw Error("drama_snapshot_original_selection");return resourceRefSchema.parse(await stages.read(`plan_inputs_${hash}`,signal));
 }
 async verify(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal){return this.barrier(admission,reference,await this.metadataReference(admission,signal,reference)).seal(admission.operation_id,signal);}
 async readInputs(admission:CreationAdmissionV2,signal:AbortSignal,selected?:ResourceRef){return this.hydrate(admission,signal,await this.metadataReference(admission,signal,selected));}
 private async hydrate(admission:CreationAdmissionV2,signal:AbortSignal,reference:ResourceRef){
  const files=this.files(admission),metadata=metadataSchema.parse(await files.readJson(reference,signal)),packages=[];
  for(const row of metadata.packages){const media:z.infer<typeof productionPackageInputSchema>["media"]=[];for(const view of row.package.view_set.views){if(media.some(value=>same(value.artifact,view.media)))continue;const {bytes}=await files.readArtifact(view.media,signal);media.push({bytes:new Uint8Array(bytes),media_type:bytes[0]===137?"image/png":bytes[0]===255?"image/jpeg":"image/webp",artifact:view.media});}packages.push({...row,media});}
  return productionSnapshotInputSchema.parse({...metadata,packages});
 }
 private async presentation(admission:CreationAdmissionV2,document:import("@onepix/domain").VideoCreationDocumentV2,signal:AbortSignal){const value=await this.stages(admission).read("composition-inputs",signal);return value===undefined?document:applyNativeDramaPresentation(document,shortDramaPipelineInputSchema.parse("kind"in admission.request?undefined:admission.request.input),value);}
 private barrier(admission:CreationAdmissionV2,existing?:ResourceRef,metadataRef?:ResourceRef){
  const files=this.files(admission);return new DramaStoryboardBarrierOwner({readAdmission:async operation=>operation===admission.operation_id?this.options.originalAdmission(admission.task_id):undefined,readInputs:async(original,active)=>this.hydrate(original,active,metadataRef??resourceRefSchema.parse(await this.stages(original).read("snapshot-inputs",active))),isCurrent:(original,_input,active)=>this.current(original,active),verifyMedia:async(_original,ref,active)=>{await files.readArtifact(ref,active);},verifyResource:async(_original,ref,active)=>{await files.readJson(ref,active);},verifyBindings:(original,input,active)=>this.verifyBindings(original,input,active,metadataRef),putJson:async(value,_original,active)=>{if(existing){if(!same(productionSnapshotSchema.parse(await files.readJson(existing,active)),value))throw Error("drama_snapshot_original_binding");return existing;}return files.putJson(value,active);}});
 }
 private async verifyBindings(admission:CreationAdmissionV2,raw:ProductionSnapshotInputV1,signal:AbortSignal,metadataRef?:ResourceRef){
  if(admission.document.work_kind!=="video")throw Error("drama_snapshot_original_owner");
  const input=productionSnapshotInputSchema.parse(raw),files=this.files(admission),stages=this.stages(admission),original=shortDramaPipelineInputSchema.parse("kind"in admission.request?undefined:admission.request.input),originalMetadata=metadataSchema.parse(await files.readJson(resourceRefSchema.parse(await stages.read("snapshot-inputs",signal)),signal)),metadata=metadataRef?metadataSchema.parse(await files.readJson(metadataRef,signal)):originalMetadata;
  if(input.dialogue_mode!==(original.video.dialogue_route==="voiceover"?"voiceover":undefined))throw Error("drama_snapshot_original_dialogue_mode");
  if(!same(metadata,originalMetadata)){if(!this.options.plans)throw Error("drama_snapshot_original_plan");const plan=await this.options.plans.read(admission,signal);if(!same(metadata,{...originalMetadata,id:`snapshot_${productionDigest(plan).slice(0,40)}`,revision:originalMetadata.revision+1,document:plan.document})||plan.prepared_document_digest!==productionDigest(originalMetadata.document))throw Error("drama_snapshot_original_plan");}
  if(!same(metadata,{...input,packages:input.packages.map(({media:_media,...row})=>row)})||input.document.id!==admission.document.id||!same(original.work,{id:admission.document.id,revision:admission.document.revision,digest:productionDigest(admission.document)}))throw Error("drama_snapshot_original_binding");
  const screenplay=object.parse(await stages.read("screenplay",signal)),assets=object.parse(await files.readJson(resourceRefSchema.parse(await stages.read("assets",signal)),signal)),dialogue=object.parse(await files.readJson(resourceRefSchema.parse(await stages.read("dialogue",signal)),signal)),boards=object.parse(await files.readJson(resourceRefSchema.parse(await stages.read("storyboards",signal)),signal));
  if(!same(screenplay.reference,input.screenplay.reference)||!same(screenplay.value,input.screenplay.value)||!same(assets.packages,input.packages.map(row=>row.reference))||!same(dialogue.bindings,input.dialogue)||!same(dialogue.clock,input.clock.value)||!same(boards.storyboards,input.storyboards)||!same(boards.capability_plan,input.capability_plan.reference)||!same(boards.references&&z.array(object).parse(boards.references).map(row=>({shot_id:row.shot_id,projection:row.projection})),input.references.map(row=>({shot_id:row.value.shot_id,projection:row.reference}))))throw Error("drama_snapshot_original_binding");
  const nodes=new NativeAssetViewNodeStore({task_id:admission.task_id,artifacts:this.options.artifacts,admitRetention:async()=>{throw Error("drama_snapshot_verification_readonly");}});
  const conditioned: VerifiedConditionedAppearance[] = [];
  for(const row of input.packages){if(!same(await files.readJson(row.reference,signal),row.package)||!same(await files.readJson(row.package.definition,signal),row.definition)||!original.asset_preparation.plan.assets.some(asset=>same(asset.definition,row.definition)))throw Error("drama_snapshot_original_asset");for(const view of row.package.view_set.views)if(view.origin.kind==="generation"){
   const evidence=object.parse(await files.readJson(view.origin.evidence,signal)),request=imageGenerationRequestSchema.parse(await this.options.requests.originalRequest(admission,{capability:"image",snapshot:this.options.lease.snapshot,request:{task_id:admission.task_id,correlation_id:`correlation_${view.id.slice(5,31)}`}},signal));if(!same(await nodes.readNode(view.id,signal),view)||view.origin.request_digest!==productionDigest(request)||evidence.request_digest!==productionDigest(request)||evidence.output_digest!==view.media.digest||evidence.operation_id!==admission.operation_id)throw Error("drama_snapshot_original_asset");
   const asset = original.asset_preparation.plan.assets.find(asset => same(asset.definition, row.definition));
   const node = asset?.nodes.find(node => node.kind === "generate" && node.angle === view.angle && same(node.custom_angle, view.custom_angle));
   if (node?.reference_artifact) {
    const source = node.reference_artifact;
    if (!same(request.inputs.map(input => input.resource.digest), [source.digest]) || !same(evidence.input_digests, [source.digest])) throw Error("drama_snapshot_original_asset");
    conditioned.push({ original: source, derived: view.media });
   }
  }}
  for(const row of input.references){const retained=object.parse(await stages.read(`board_${productionDigest([admission.identity_digest,row.value])}`,signal)),request=imageGenerationRequestSchema.parse(retained.request),board=input.storyboards.find(board=>board.shot_id===row.value.shot_id);if(!same(retained.board,board)||!same(retained.projection,row.reference)||request.prompt!==row.value.prompt||!same(request.selection,row.value.selection)||request.inputs.length!==row.value.inputs.length||request.inputs.some((ref,index)=>ref.resource.digest!==row.value.inputs[index]!.digest)||!same(await this.options.requests.originalRequest(admission,{capability:"image",snapshot:this.options.lease.snapshot,request},signal),request)||!board||!same(await files.readJson(board.generation_receipt,signal),retained.receipt))throw Error("drama_snapshot_original_storyboard");}
  const reused=new Set(original.dialogue_recovery?.decisions.filter(row=>row.kind==="reuse").map(row=>row.utterance_id));
  for(const binding of input.dialogue){
   if(reused.has(binding.utterance_id)){
    if(!admission.series_parent||!this.options.dialogueRecovery)throw Error("drama_dialogue_recovery_authority");
    await this.options.dialogueRecovery.verify(admission,binding,signal);
    continue;
   }
   const receipt=object.parse(await files.readJson(binding.generation_receipt,signal)),full=object.parse(receipt.request),{selection,...body}=full,request=parseSpeechRequest(body),measured=inspectDialogueWav((await files.readArtifact(binding.canonical_audio,signal)).bytes);if(receipt.operation_id!==admission.operation_id||receipt.utterance_id!==binding.utterance_id||!same(receipt.canonical,binding.canonical_audio)||!same(receipt.measurement,binding.measurement)||request.voice!==binding.voice.voice_id||request.speed!==binding.voice.speed||!same(selection,binding.voice.selection)||request.text!==input.screenplay.value.scenes.flatMap(scene=>scene.utterances).find(line=>line.utterance_id===binding.utterance_id)?.text||measured.samples!==binding.measurement.samples||measured.sample_rate!==binding.measurement.sample_rate||!same(await this.options.requests.originalRequest(admission,{capability:"speech",snapshot:this.options.lease.snapshot,request:full},signal),full))throw Error("drama_snapshot_original_dialogue");
  }
  const expected=await buildDramaStoryboardDocument({original:admission.document,input:original,screenplay:input.screenplay,clock:input.clock.value,performances:input.performances,dialogue:input.dialogue,storyboards:input.storyboards});expected.production=originalMetadata.document.production;if(!same(await this.presentation(admission,expected,signal),originalMetadata.document))throw Error("drama_snapshot_original_document");
  return conditioned;
 }
}
