import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,exactMediaTimingSchema,exactSourceRangeFits,type ArtifactRef,type ResourceRef,type PipelineCheckpointV1,type ProductionCapabilityV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {dramaVideoNodeId,dramaVideoDirectRequest,type DramaVideoRequestV1,type DramaVideoInputV2,type DramaVideoPrimaryOutcome,shortDramaPipelineInputSchema,pipelineProducedInputEvidenceSchema,pipelineWorkflowCollectionSchema,type PipelineWorkflowCollection,type PipelineProducedInputEvidence,type PipelineRunCompositionIdentity,productionPlanSchema,compileProductionVideoStyle,dramaVideoBundleSchema,dramaVideoPreparedInputsSchema,dramaVideoReceiptSchema,canonicalCreationValue,resolveShotDialogue,resolveMeasuredShotDialogue,type PipelineStepRuntime,type ProductionPlan,type DramaVideoPorts,type DramaVideoReceiptV2,type PerformanceDrivingAudioPort} from "@onepix/application";
import {videoGenerationRequestSchema,workflowSubmitRequestSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import {parseStandardCapabilityResolveRequest,parseStandardCapabilityResolution} from "@onepix/pipelines";
import {videoCoverage,compositionSourceEvidenceSchema,compositionLimits,mediaLimits} from "@onepix/media";
import {FfmpegMediaExecutor,inspectDialogueWav,inspectPng,inspectStoryboardPng} from "@onepix/media/node";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {UtilityStandardTaskServiceFactory} from "../standard/services.js";
import type {FilePipelineSourceStore} from "@onepix/persistence";
import {executeWorkflowCollection} from "../composition/pipeline-workflow-collection-execution.js";
import {standardCapabilityDescriptorSchema} from "@onepix/pipelines";
import {invokeTalkingVideo} from "../media/talking-video.js";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import type {NativeDramaSnapshotOwner} from "./snapshot-production.js";
import type {NativeProductionRequestOwner} from "./request-owner.js";
import {rejectDramaStoryboardContactSheet} from "./storyboard-production.js";
import {NativeProductionFiles,productionDigest,productionBytesDigest} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeDramaVideoStore,DramaVideoOwner,dramaVideoSourceMediaSchema,type DramaVideoNodeStore} from "./video-owner.js";
import {resolveNativeDramaCapabilities,sameNativeDramaRoutes} from "./capabilities.js";
export type DramaVideoExecution={kind:"generated"}|{kind:"reused";proof:ResourceRef};
export interface DramaVideoGenerationAuthorityInput {admission:CreationAdmissionV2;request:Record<string,unknown>;artifact:ArtifactRef;call_id:string;execution:DramaVideoExecution;}
export interface DramaVideoWorkflowCollections {
 store:Pick<FilePipelineSourceStore,"workflowCollection"|"workflowCollectionTerminal"|"reserveWorkflowCollection"|"publishWorkflowCollection">;
 context(admission:CreationAdmissionV2,signal:AbortSignal):Promise<{run:PipelineRunCompositionIdentity;checkpoint:PipelineCheckpointV1}>;
 submission(admission:CreationAdmissionV2,request:unknown,external_task_ref:string,adapter:{id:string;version:string},signal:AbortSignal):Promise<PipelineWorkflowCollection["submit"]>;
}
export interface BoundDramaVideoSlot {
 readonly admission:CreationAdmissionV2;
 readonly input:DramaVideoInputV2;
 readonly shot_index:number;
 readonly storyboard:ArtifactRef;
 readonly output:VideoCreationDocumentV2["brief"]["output"];
 readonly range:DramaVideoReceiptV2["range"];
 readonly plan_digest:string;
}
const supplementedVideoSchema=z.object({
 proof:resourceRefSchema,
 output:dramaVideoReceiptSchema.shape.output,
 request:dramaVideoReceiptSchema.shape.requests.element.extend({kind:z.literal("direct")}),
 requested_native_duration_seconds:dramaVideoReceiptSchema.shape.requested_native_duration_seconds,
}).strict();
export type SupplementedDramaVideo=z.infer<typeof supplementedVideoSchema>;
export interface NativeDramaVideoSupplement {
 /** Undefined means the native approval does not cover this slot. An authorized failure must throw. */
 produce(slot:BoundDramaVideoSlot,signal:AbortSignal,runtime:PipelineStepRuntime):Promise<SupplementedDramaVideo|undefined>;
 /** Read the exact protected per-slot result, including its original approval and accounted request. */
 verify(slot:BoundDramaVideoSlot,proof:ResourceRef,signal:AbortSignal):Promise<SupplementedDramaVideo>;
}
export interface NativeDramaVideoOptions extends NativeDramaScreenplayOptions {
 supplement?:NativeDramaVideoSupplement;
 readPrimaryOutcome?(admission:CreationAdmissionV2,primary:DramaVideoRequestV1&{readonly shot_id:string},signal:AbortSignal):Promise<DramaVideoPrimaryOutcome>;
 authenticateGeneration(input:DramaVideoGenerationAuthorityInput,signal:AbortSignal):Promise<PipelineProducedInputEvidence["proof"]>;workflowCollections?:DramaVideoWorkflowCollections;
 lease:ProviderRegistryLease;requests:NativeProductionRequestOwner;snapshots:Pick<NativeDramaSnapshotOwner,"verify"|"readInputs">;
 plans:{read(admission:CreationAdmissionV2,signal:AbortSignal,historical?:boolean):Promise<ProductionPlan>};audio:PerformanceDrivingAudioPort;standardTaskServices:UtilityStandardTaskServiceFactory;
 runtime:ConstructorParameters<typeof FfmpegMediaExecutor>[0]["runtime"];utilityRoot:string;materializeVideo?:DramaVideoPorts["materializeVideo"];
}
const resultSchema=z.object({artifact:artifactRefSchema.refine(row=>row.kind==="video"),receipt:resourceRefSchema}).strict();
const manifestSchema=z.object({schema_version:z.literal(2),kind:z.literal("drama-videos"),snapshot:resourceRefSchema,plan_digest:z.string().regex(/^[a-f0-9]{64}$/u),receipts:z.array(dramaVideoReceiptSchema).min(1).max(128)}).strict();
const object=z.record(z.string(),z.json()),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const generationSchema=z.object({schema_version:z.literal(1),kind:z.literal("drama-video-generation"),execution:z.discriminatedUnion("kind",[z.object({kind:z.literal("generated")}).strict(),z.object({kind:z.literal("reused"),proof:resourceRefSchema}).strict()]),operation_id:z.string(),call_id:z.string(),request:object,request_digest:z.string(),output:artifactRefSchema,authority:pipelineProducedInputEvidenceSchema.shape.proof,visual_assessment:z.literal("not-assessed")}).strict();
/** Local JSON is evidence only after the independent original result authority agrees. */
export async function authenticateDramaVideoGeneration(input:{operation_id:string;call_id:string;request:Record<string,unknown>;artifact:ArtifactRef;execution:DramaVideoExecution;value:unknown;authenticate():Promise<PipelineProducedInputEvidence["proof"]>},signal:AbortSignal){
 signal.throwIfAborted();const receipt=generationSchema.parse(input.value);
 if(receipt.operation_id!==input.operation_id||receipt.call_id!==input.call_id||!same(receipt.execution,input.execution)||!same(receipt.request,input.request)||receipt.request_digest!==productionDigest(input.request)||!same(receipt.output,input.artifact))throw Error("drama_video_original_generation");
 const independent=pipelineProducedInputEvidenceSchema.shape.proof.parse(await input.authenticate());if(!same(receipt.authority,independent))throw Error("drama_video_original_generation");signal.throwIfAborted();return receipt;
}
/** Exact workflow slot projection; reopening authenticates existing resources without importing again. */
export async function authenticateDramaWorkflowInputs(input:{base:ArtifactRef;source:{artifact:ArtifactRef;resource:ResourceRef};driving:{artifact:ArtifactRef;resource:ResourceRef};request:unknown;mapping:NonNullable<ProductionCapabilityV1["workflow_binding"]>;selection:unknown;verifyResource(reference:ResourceRef,expected:ArtifactRef):Promise<void>},signal:AbortSignal){
 signal.throwIfAborted();const request=workflowSubmitRequestSchema.parse(input.request),mapping=input.mapping,resources:ResourceRef[]=[],artifacts:ArtifactRef[]=[];let resourceIndex=0,artifactIndex=0;
 if(!same(input.source.artifact,input.base)||mapping.workflow_id!==request.selection.workflow_id||!same(request.selection,input.selection)||!same(request.parameters,{})||mapping.inputs.length!==2||new Set(mapping.inputs.map(port=>port.role)).size!==2)throw Error("drama_video_original_generation");
 for(const port of mapping.inputs){const actual=port.source==="resource"?request.resources[resourceIndex++]:request.artifacts[artifactIndex++],expected=port.role==="source_video"?input.base:input.driving.artifact;
  if(!actual||actual.task_id!==expected.task_id||actual.digest!==expected.digest||port.source==="artifact"&&!same(actual,expected)||port.source==="resource"&&!same(actual,port.role==="source_video"?input.source.resource:input.driving.resource))throw Error("drama_video_original_generation");
  if(port.source==="resource"){const reference=resourceRefSchema.parse(actual);await input.verifyResource(reference,expected);resources.push(reference);}else artifacts.push(artifactRefSchema.parse(actual));
 }
 if(!same(request.resources,resources)||!same(request.artifacts,artifacts))throw Error("drama_video_original_generation");signal.throwIfAborted();
}
/** Native adaptation of the existing video/DSP/kernel owners. All model effects use the original accounted direct or Workflow ports. */
export class NativeDramaVideoHost {
 private readonly options:NativeDramaVideoOptions;
 constructor(options:NativeDramaVideoOptions){this.options=options;}
 produce(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal,runtime:PipelineStepRuntime){return this.execute(admission,reference,signal,runtime);}
 verify(admission:CreationAdmissionV2,reference:ResourceRef,publication:ResourceRef,signal:AbortSignal){return this.execute(admission,reference,signal,undefined,publication);}
 private async execute(admission:CreationAdmissionV2,reference:ResourceRef,signal:AbortSignal,runtime:PipelineStepRuntime|undefined,readOnly?:ResourceRef){
  const options=this.options;if(typeof options.authenticateGeneration!=="function")throw Error("drama_video_generation_authority_required");if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.document.work_kind!=="video")throw Error("drama_video_original_owner");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input);if(input.video.dialogue_route==="postprocess"&&!options.workflowCollections)throw Error("drama_video_workflow_authority_required");if(input.video.dialogue_route==="postprocess"&&!options.materializeVideo)throw Error("drama_video_original_importer_required");
  const original=async(active:AbortSignal)=>{const owner=await options.authority.resolveProducerOwner(admission.operation_id,active,Boolean(readOnly));if(!same(owner.parent,admission)||!same(await options.originalAdmission(admission.task_id),admission))throw Error("drama_video_original_owner");};await original(signal);
  await options.snapshots.verify(admission,reference,signal);const frozen=await options.snapshots.readInputs(admission,signal,reference),plan=productionPlanSchema.parse(await options.plans.read(admission,signal,Boolean(readOnly)));
  if(frozen.dialogue_mode!==(input.video.dialogue_route==="voiceover"?"voiceover":undefined))throw Error("drama_video_original_dialogue_mode");
  if(!same(plan.document,frozen.document)||!same(plan.work,{id:frozen.document.id,revision:frozen.document.revision,digest:productionDigest(frozen.document)})||plan.effective.pipeline_id!=="short-drama"||plan.request_digest!==admission.input_digest||!sameNativeDramaRoutes(frozen.capability_plan.value,resolveNativeDramaCapabilities(input,options.lease,frozen.screenplay.value,frozen.capability_plan.value)))throw Error("drama_video_exact_plan_required");
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{if(!same(await options.originalAdmission(admission.task_id),admission))throw Error("drama_video_original_owner");}}),nativeStore=new NativeDramaVideoStore({task_id:admission.task_id,artifacts:options.artifacts,admitRetention:async()=>{if(!same(await options.originalAdmission(admission.task_id),admission))throw Error("drama_video_original_owner");}}),store:DramaVideoNodeStore=readOnly?{read:(...args)=>nativeStore.read(...args),retain:async()=>{throw Error("drama_video_readonly_cache_required");}}:nativeStore,standard=readOnly?undefined:options.standardTaskServices.create(options.lease).services,receipts=[];
  const stages=new NativeProductionStageStore({...options,admission}),planDigest=productionDigest(plan);
  const completedWorkflowRefs=new Map<string,string>();
  const retained=readOnly?manifestSchema.parse(await files.readJson(readOnly,signal)):undefined;
  if(retained&&(!same(await stages.read("videos",signal),readOnly)||!same(retained.snapshot,reference)||retained.plan_digest!==planDigest))throw Error("drama_video_original_manifest_changed");
  const probe=async(artifact:Parameters<DramaVideoPorts["probe"]>[0],active:AbortSignal,originalShot?:string)=>{
   const record=await files.resolveRecord(artifact,active,compositionLimits.maxSourceBytes),executor=new FfmpegMediaExecutor({artifactStore:options.artifacts,runtime:options.runtime,utilityRoot:options.utilityRoot,inputBytes:{resolve:async ref=>same(ref,artifact)?(await files.readArtifact(artifact,active,compositionLimits.maxSourceBytes)).bytes:undefined}}),result=await executor.execute({kind:"probe",operation:"collect_stable_probe",inspection:"composition",media:artifact},{taskId:admission.task_id,correlationId:`correlation_${productionDigest([artifact,"drama-video-coverage"]).slice(0,26)}`,signal:active});
   if(result.kind!=="composition-source")throw Error("drama_video_actual_probe_required");const evidence=compositionSourceEvidenceSchema.parse(result.evidence);if(evidence.kind!=="video")throw Error("drama_video_actual_probe_required");if(originalShot&&!evidence.audio)throw Error("drama_original_audio_missing:"+originalShot);if(evidence.width*evidence.height>mediaLimits.maxCanvasPixels)throw Error("drama_video_native_source_limit");return exactMediaTimingSchema.parse({schema_version:1,stream_index:0,...videoCoverage({artifact,original:{id:artifact.id,revision:0,digest:record.sha256},evidence})});
  };
  for(const [performanceIndex,performance] of frozen.performances.entries()){
   const shot=frozen.clock.value.shots.find(row=>row.shot_id===performance.shot_id)!,style=compileProductionVideoStyle({schema_version:1,performance,layout:frozen.layouts.find(row=>row.id===performance.layout.id),instances:frozen.instances,characters:frozen.characters,packages:frozen.packages.map(({media:_media,...row})=>row),style:frozen.shot_styles?.find(row=>row.shot_id===performance.shot_id)?.value??frozen.style.value}),bundle=dramaVideoBundleSchema.parse({snapshot:(await options.snapshots.verify(admission,reference,signal)).snapshot,screenplay:frozen.screenplay.value,clock:frozen.clock.value,capability_plan:frozen.capability_plan.value,style});
   const current=async(active:AbortSignal)=>{await original(active);const actual=productionPlanSchema.parse(await options.plans.read(admission,active,Boolean(readOnly)));if(!same(actual,plan))throw Error("drama_video_exact_plan_required");};
   const rows=await resolveMeasuredShotDialogue(resolveShotDialogue(performance,bundle.screenplay,bundle.snapshot.characters,shot.native_audio?"original":input.video.dialogue_route),shot.shot_id,bundle.clock,bundle.snapshot.dialogue),onScreen=rows.filter(row=>row.cue.delivery==="on_screen"),route=!rows.length?"silent":input.video.dialogue_route==="voiceover"||!onScreen.length?"voiceover":input.video.dialogue_route,videoInput:DramaVideoInputV2={schema_version:2,task_id:admission.task_id,operation_id:admission.operation_id,snapshot:reference,shot_id:shot.shot_id,route},baseKey=`drama_${productionDigest(["drama-video-v2",videoInput])}`;
   const proof=retained?.receipts.find(row=>row.shot_id===shot.shot_id)?.supplement;
   const supplement=options.supplement;
   if(proof&&!supplement)throw Error("drama_video_supplement_authority_required");
   const maySupplement=Boolean(proof)||!readOnly&&runtime!==undefined&&(route==="voiceover"||route==="silent");
   const hasOriginal=supplement&&maySupplement&&(await store.read(baseKey,"result",signal)!==undefined||
    await store.read(`drama_${productionDigest([baseKey,"base"])}`,"raw-result",signal)!==undefined);
   if(proof&&hasOriginal)throw Error("drama_video_supplement_original_result_exists");
   if(supplement&&maySupplement&&!hasOriginal){
    const storyboard=bundle.snapshot.storyboards.find(row=>row.shot_id===shot.shot_id)?.media;
    if(!storyboard||storyboard.task_id!==admission.task_id||(route!=="voiceover"&&route!=="silent")||
       rows.some(row=>row.binding.canonical_audio.task_id!==admission.task_id||row.binding.generation_receipt.task_id!==admission.task_id))throw Error("drama_video_supplement_scope");
    const range={source_in_frame:0 as const,duration_frames:shot.duration_frames,fps:bundle.clock.output.fps};
    const slot:BoundDramaVideoSlot={admission,input:videoInput,shot_index:performanceIndex,storyboard,output:bundle.clock.output,range,plan_digest:planDigest};
    await current(signal);
    const live=proof?undefined:await supplement.produce(slot,signal,runtime!);
    if(proof||live){
     const selected=proof??resourceRefSchema.parse(live!.proof);
     if(selected.task_id!==admission.task_id)throw Error("drama_video_supplement_scope");
     const replacement=supplementedVideoSchema.parse(await supplement.verify(slot,selected,signal));
     if(!same(replacement.proof,selected)||live&&!same(replacement,supplementedVideoSchema.parse(live))||
        replacement.output.task_id!==admission.task_id||replacement.request.receipt.task_id!==admission.task_id||
        ["base","fallback","lip-sync"].some(role=>replacement.request.key===`drama_${productionDigest([baseKey,role])}`)||
        BigInt(replacement.requested_native_duration_seconds)*BigInt(range.fps.numerator)<BigInt(range.duration_frames)*BigInt(range.fps.denominator))throw Error("drama_video_supplement_binding");
     await files.readJson(selected,signal);
     if(!same(selected,replacement.request.receipt))await files.readJson(replacement.request.receipt,signal);
     if(!readOnly)await files.retainArtifact(replacement.output,signal);
     const timing=await probe(replacement.output,signal,shot.native_audio?shot.shot_id:undefined);
     if(!exactSourceRangeFits(timing,range))throw Error("drama_video_source_too_short");
     const receipt=dramaVideoReceiptSchema.parse({
      schema_version:2,id:`drama_${productionDigest(["drama-video-supplement",videoInput,selected])}`,task_id:admission.task_id,
      operation_id:admission.operation_id,snapshot:reference,shot_id:shot.shot_id,route,storyboard,driving:{kind:"none"},
      requested_native_duration_seconds:replacement.requested_native_duration_seconds,output:replacement.output,timing,range,
      requests:[replacement.request],canonical_dialogue:rows.map(row=>({utterance_id:row.cue.utterance_id,canonical_audio:row.binding.canonical_audio})),
      provider_audio:shot.native_audio?"preserve":"discard",visual_assessment:"not-assessed",supplement:selected,
     });
     await current(signal);
     const saved=await store.read(receipt.id,"result",signal);
     if(saved!==undefined||readOnly){if(!same(saved,receipt))throw Error("drama_video_supplement_result_changed");}
     else await store.retain(receipt.id,"result",receipt);
     receipts.push(receipt);
     continue;
    }
   }
   const workflowDescriptor=(request:Record<string,unknown>,descriptor:unknown)=>{
    const parsed=standardCapabilityDescriptorSchema.parse(descriptor),node=bundle.capability_plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,"lip-sync")),binding=node?.descriptor.workflow_binding;
    if(parsed.execution!=="workflow"||parsed.media_kind!=="video"||!node||!binding||!same(parsed.selection,request.selection)||!same(parsed.adapter,node.descriptor.adapter)||parsed.registry_identity!==binding.workflow_id||parsed.reference_inputs?.workflow_digest!==binding.workflow_digest||binding.inputs.some(port=>!parsed.reference_inputs?.inputs.some(input=>input.parameter===port.parameter&&input.source===port.source&&input.required))||parsed.reference_inputs.inputs.some(input=>input.required&&!binding.inputs.some(port=>port.parameter===input.parameter&&port.source===input.source)))throw Error("drama_video_original_workflow_required");return parsed;
   };
   const workflowOwner=async(request:Record<string,unknown>,key:string,external:string,descriptor:unknown,active:AbortSignal)=>{
    const collections=options.workflowCollections;if(!collections)throw Error("drama_video_workflow_authority_required");const context=await collections.context(admission,active),parsed=workflowDescriptor(request,descriptor);
    const submit=await collections.submission(admission,request,external,parsed.adapter,active),id=`collection_${productionDigest([context.run,admission.input_digest,shot.shot_id,"animation",0])}`;
    return pipelineWorkflowCollectionSchema.parse({schema_version:1,id,run:context.run,request:admission.request,request_digest:admission.input_digest,checkpoint:context.checkpoint,checkpoint_digest:productionDigest(context.checkpoint),plan,plan_digest:productionDigest(plan),storyboard_owner:{id:reference.id,digest:reference.digest},shot_id:shot.shot_id,frame_index:performanceIndex,part_index:0,role:"animation",workflow_key:key,provider_request:request,provider_request_digest:productionDigest(request),descriptor:parsed,descriptor_digest:productionDigest(parsed),submit});
   };
   const workflowAuthority=async(request:Record<string,unknown>,key:string,artifact:ArtifactRef,active:AbortSignal)=>{
    const collections=options.workflowCollections;if(!collections)throw Error("drama_video_workflow_authority_required");const context=await collections.context(admission,active),id=`collection_${productionDigest([context.run,admission.input_digest,shot.shot_id,"animation",0])}`,saved=await collections.store.workflowCollection(id),terminal=await collections.store.workflowCollectionTerminal(id);
    if(!saved||!terminal||!same(saved,await workflowOwner(request,key,saved.submit.external_task_ref,saved.descriptor,active))||terminal.owner_digest!==productionDigest(saved)||!same(terminal.artifact,artifact))throw Error("drama_video_original_workflow_result");
    const record=await files.resolveRecord(artifact,active,512*1024*1024);if(!same(record,terminal.record))throw Error("drama_video_original_workflow_result");
    if(readOnly){
     const ref=saved.submit.external_task_ref,prior=completedWorkflowRefs.get(key);
     if(prior!==undefined&&prior!==ref)throw Error("drama_video_original_workflow_result");
     completedWorkflowRefs.set(key,ref);
    }
    return{kind:"workflow-collection" as const,id,terminal_digest:productionDigest(terminal)};
   };
   const verifyGenerated=async(value:z.infer<typeof resultSchema>,request:Record<string,unknown>,key:string,kind:"direct"|"workflow",active:AbortSignal)=>{
    const role=kind==="direct"?(key===`drama_${productionDigest([baseKey,"fallback"])}`?"fallback":"base"):"lip-sync",nodeId=dramaVideoNodeId(shot.shot_id,role),node=bundle.capability_plan.nodes.find(row=>row.requirement.id===nodeId),expectedNode={kind:kind==="direct"?"shot-video":"lip-sync",node_id:nodeId,input_digest:productionDigest({snapshot:reference,request})},call={capability:kind==="direct"?"video":"workflow",request,snapshot:options.lease.snapshot};
    if(key!==`drama_${productionDigest([baseKey,role])}`||request.correlation_id!==`correlation_${productionDigest([baseKey,role]).slice(0,26)}`||!node||!same(request.selection,node.requirement.selection)||!same(await options.requests.node(admission,call,active),expectedNode))throw Error("drama_video_original_generation");
    const execution=await options.requests.execution(admission,request,active);
    await authenticateDramaVideoGeneration({operation_id:admission.operation_id,call_id:key,request,artifact:value.artifact,execution,value:await files.readJson(value.receipt,active),authenticate:()=>kind==="direct"?options.authenticateGeneration({admission,request,artifact:value.artifact,call_id:key,execution},active):workflowAuthority(request,key,value.artifact,active)},active);
    await files.readArtifact(value.artifact,active,512*1024*1024);
   };
   const owner=new DramaVideoOwner({readOnly:Boolean(readOnly),readAdmission:async operation=>operation===admission.operation_id?options.originalAdmission(admission.task_id):undefined,store,...(options.readPrimaryOutcome?{readPrimaryOutcome:async(primary:{key:string;request?:Record<string,unknown>},active:AbortSignal)=>{
     const prepared=dramaVideoPreparedInputsSchema.parse(await store.read(baseKey,"inputs",active)),base=bundle.capability_plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,"base"))!,route=base.descriptor.routes.find(row=>row.id===base.route_id)!,seconds=route.duration_seconds.filter(value=>BigInt(value)*BigInt(bundle.clock.output.fps.numerator)>=BigInt(shot.duration_frames)*BigInt(bundle.clock.output.fps.denominator)).sort((a,b)=>a-b)[0]??Math.ceil(shot.duration_frames*bundle.clock.output.fps.denominator/bundle.clock.output.fps.numerator),request=dramaVideoDirectRequest(videoInput,bundle,base,prepared,seconds,`correlation_${productionDigest([baseKey,"base"]).slice(0,26)}`);
     if(primary.key!==`drama_${productionDigest([baseKey,"base"])}`||primary.request&&!same(primary.request,request))throw Error("drama_video_original_generation");const outcome=await options.readPrimaryOutcome!(admission,{key:primary.key,kind:"direct",shot_id:shot.shot_id,request},active);if(outcome.kind!=="absent"&&!same(await options.requests.node(admission,{capability:"video",request},active),{kind:"shot-video",node_id:dramaVideoNodeId(shot.shot_id,"base"),input_digest:productionDigest({snapshot:reference,request})}))throw Error("drama_video_original_generation");return outcome;
    }}:{}),load:async()=>bundle,isCurrent:async(_admission,_bundle,_input,active)=>{await current(active);return true;},probe:(artifact,active)=>probe(artifact,active,shot.native_audio?shot.shot_id:undefined),
    prepareInputs:async(_input,_bundle,key,active)=>{
     const board=bundle.snapshot.storyboards.find(row=>row.shot_id===performance.shot_id)!,first=await files.readArtifact(board.media,active);
     const dimensions=inspectPng(first.bytes,{width:bundle.clock.output.width,height:bundle.clock.output.height,maxBytes:16*1024*1024}),first_frame={artifact:board.media,resource:await files.imageResource(board.media,"image/png",active),media_type:"image/png",byte_count:first.bytes.length,width:dimensions.width,height:dimensions.height};
     const mode=input.video.dialogue_route,rows=await resolveMeasuredShotDialogue(resolveShotDialogue(performance,bundle.screenplay,bundle.snapshot.characters,shot.native_audio?"original":mode),shot.shot_id,bundle.clock,bundle.snapshot.dialogue),onScreen=rows.filter(row=>row.cue.delivery==="on_screen");
     if(!onScreen.length||mode==="voiceover")return{schema_version:2,first_frame,driving:{kind:"none"}};
     const tracks=await Promise.all(performance.speaker_targets.map(async target=>{
      const character=bundle.snapshot.characters.find(row=>row.instance_id===target.instance_id);if(!character)throw Error("drama_video_target_binding_required");
      const lines=onScreen.filter(row=>row.character.instance_id===target.instance_id),common={character,shot_id:shot.shot_id,duration_frames:shot.duration_frames,start_frame:shot.start_frame,fps:bundle.clock.output.fps,correlation_id:`correlation_${productionDigest([key,"driving",target.slot,target.instance_id]).slice(0,26)}`};
      const driving=lines.length?await options.audio.preparePerformance({schema_version:2,...common,cues:await Promise.all(lines.map(async row=>({binding:row.binding,bytes:new Uint8Array((await files.readArtifact(row.binding.canonical_audio,active)).bytes),offset_samples:row.placement.offset_samples})))},active):await options.audio.prepareSilentPerformance({schema_version:1,task_id:admission.task_id,...common},active);
      const publication=await files.putArtifact(driving.bytes,"audio","wav",active),resource=await options.resources.putDerivedMedia(admission.task_id,{bytes:driving.bytes,mediaType:"audio/wav",displayName:`driving-${shot.shot_id}-${target.slot}.wav`},()=>current(active),active),receipt=await files.putJson(driving.receipt,active);
      return{target:{schema_version:1,shot_id:shot.shot_id,...target,storyboard:board.media,storyboard_receipt:board.generation_receipt,width:dimensions.width,height:dimensions.height,frame_index:0,source:"storyboard-layout"},artifact:publication.artifact,resource,media_type:"audio/wav",byte_count:driving.bytes.length,receipt,value:driving.receipt};
     }));
     const driving=tracks.length===1?{kind:"single",track:tracks[0]}:{kind:"dual",left:tracks.find(row=>row.target.slot==="left"),right:tracks.find(row=>row.target.slot==="right")};
     return dramaVideoPreparedInputsSchema.parse({schema_version:2,first_frame,driving});
    },generate:async(value,active)=>{
     if(readOnly||!runtime||!standard)throw Error("drama_video_readonly_cache_required");
     const request=value.kind==="direct"?videoGenerationRequestSchema.parse(value.request):workflowSubmitRequestSchema.parse(value.request),capability=value.kind==="direct"?"video":"workflow",call={capability,snapshot:options.lease.snapshot,request};
     const role=value.kind==="direct"?value.key===`drama_${productionDigest([baseKey,"fallback"])}`?"fallback":"base":"lip-sync";
     const nodeId=dramaVideoNodeId(shot.shot_id,role),cached=await store.read(value.key,"raw-result",active);
     // Older snapshots can contain a contact sheet accepted before layout inspection.
     // Screen it only before the first accounted submission, preserving an existing request's recovery path.
     if(role==="base"&&cached===undefined&&!await options.requests.lookupNode(admission,nodeId,"video",active)){
      const board=bundle.snapshot.storyboards.find(row=>row.shot_id===shot.shot_id)!;
      const {bytes}=await files.readArtifact(board.media,active);
      const {layout}=inspectStoryboardPng(bytes,{width:bundle.clock.output.width,height:bundle.clock.output.height,maxBytes:16*1024*1024});
      if(layout==="regular-grid")rejectDramaStoryboardContactSheet(shot.shot_id);
     }
     await options.requests.retain(admission,{kind:value.kind==="direct"?"shot-video":"lip-sync",node_id:nodeId,input_digest:productionDigest({snapshot:reference,request})},call,active);
     await runtime.emitProgress((performanceIndex+(value.kind==="direct"?0.25:0.75))/frozen.performances.length,JSON.stringify({kind:"production-node",shot_id:shot.shot_id,operation:value.kind==="direct"?"video":"lip-sync",completed_shots:receipts.length}));
     if(cached!==undefined){const retained=resultSchema.parse(cached);await verifyGenerated(retained,request,value.key,value.kind,active);return retained;}
     let generated;if(value.kind==="direct")generated=await invokeTalkingVideo({kind:"direct",request:videoGenerationRequestSchema.parse(request)},standard,active,runtime);
     else{const selected=workflowSubmitRequestSchema.parse(request),resolve=parseStandardCapabilityResolveRequest({media_kind:"video",registry_identity:selected.selection.workflow_id,selection:selected.selection}),descriptor=parseStandardCapabilityResolution(resolve,await standard.capabilities.resolve(resolve,active));workflowDescriptor(selected,descriptor);if(descriptor.execution!=="workflow")throw Error("drama_video_original_workflow_required");const collections=options.workflowCollections;if(!collections)throw Error("drama_video_workflow_authority_required");const knownContext=await collections.context(admission,active),id=`collection_${productionDigest([knownContext.run,admission.input_digest,shot.shot_id,"animation",0])}`,known=await collections.store.workflowCollection(id);let external=known?.submit.external_task_ref??runtime.externalTaskRef(value.key);if(knownContext.run.task_id!==admission.task_id||knownContext.run.pipeline_id!=="short-drama"||knownContext.run.origin.kind!=="creation"||knownContext.run.origin.operation_id!==admission.operation_id||!same(knownContext.checkpoint.original_request,admission.request)||productionDigest(knownContext.checkpoint)!==plan.checkpoint_digest)throw Error("drama_video_original_workflow_result");
      try{
      if(external===undefined){const submitted=await standard.assets.submitWorkflow(selected,active);if(!same(submitted.adapter,descriptor.adapter))throw Error("drama_video_original_workflow_required");external=submitted.external_task_ref;await runtime.registerExternalTaskRef(value.key,external);}
      active.throwIfAborted();const collection=await workflowOwner(selected,value.key,external,descriptor,active);
      generated=await executeWorkflowCollection({owner:collection,store:collections.store,artifacts:options.artifacts,assertCurrent:async()=>{await current(active);if(!same(await workflowOwner(selected,value.key,external!,descriptor,active),collection))throw Error("drama_video_original_workflow_result");},collect:async()=>{const result=await standard.assets.collectWorkflow({request:selected,external_task_ref:external!},active);if(result.artifact.kind!=="video"||!result.probe)throw Error("drama_video_original_workflow_result");return{...result,probe:result.probe};}},active);
      }catch(error){
       if(external!==undefined&&active.aborted&&descriptor.supports_cancel)await standard.assets.cancelWorkflow({request:selected,external_task_ref:external},AbortSignal.timeout(5_000)).catch(()=>undefined);
       throw error;
      }
     }
     const archive=active.aborted?new AbortController().signal:active;await files.retainArtifact(generated.artifact,archive);const execution=await options.requests.execution(admission,request,archive),authority=value.kind==="direct"?await options.authenticateGeneration({admission,request,artifact:generated.artifact,call_id:value.key,execution},archive):await workflowAuthority(request,value.key,generated.artifact,archive),receipt=await files.putJson(generationSchema.parse({schema_version:1,kind:"drama-video-generation",execution,operation_id:admission.operation_id,call_id:value.key,request,request_digest:productionDigest(request),output:generated.artifact,authority,visual_assessment:"not-assessed"}),archive);return{artifact:generated.artifact,receipt};
    },materializeVideo:async(artifact,active)=>{if(!options.materializeVideo)throw Error("drama_video_original_importer_required");return options.materializeVideo(artifact,active);}});
   const receipt=await owner.produce(videoInput,signal);
   if(!same(receipt.storyboard,bundle.snapshot.storyboards.find(row=>row.shot_id===shot.shot_id)?.media)||!same(receipt.canonical_dialogue,rows.map(row=>({utterance_id:row.cue.utterance_id,canonical_audio:row.binding.canonical_audio})))||!same(receipt.timing,await probe(receipt.output,signal,shot.native_audio?shot.shot_id:undefined)))throw Error("drama_video_frozen_receipt_changed");
   const retainedInputs=dramaVideoPreparedInputsSchema.parse(await store.read(receipt.id,"inputs",signal));
   if(!same(retainedInputs.driving,receipt.driving)||!same(retainedInputs.first_frame.artifact,receipt.storyboard))throw Error("drama_video_original_driving_audio");
   const actualBoard=await files.readArtifact(receipt.storyboard,signal),dimensions=inspectPng(actualBoard.bytes,{width:retainedInputs.first_frame.width,height:retainedInputs.first_frame.height,maxBytes:16*1024*1024});
   const tracks=receipt.driving.kind==="none"?[]:receipt.driving.kind==="single"?[receipt.driving.track]:[receipt.driving.left,receipt.driving.right];
   const frameResource=await options.resources.resolve(retainedInputs.first_frame.resource,signal);
   if(!frameResource||productionBytesDigest(frameResource.bytes)!==receipt.storyboard.digest||retainedInputs.first_frame.resource.task_id!==admission.task_id||retainedInputs.first_frame.byte_count!==actualBoard.bytes.length)throw Error("drama_video_original_driving_audio");
   let last:ArtifactRef|undefined;for(const proof of receipt.requests){const retained=z.object({key:z.string(),kind:z.enum(["direct","workflow"]),request:object}).strict().parse(await store.read(proof.key,"request",signal)),raw=resultSchema.parse(await store.read(proof.key,"raw-result",signal));if(retained.key!==proof.key||retained.kind!==proof.kind||productionDigest(retained.request)!==proof.request_digest||!same(raw.receipt,proof.receipt)||!same(await options.requests.originalRequest(admission,{capability:proof.kind==="direct"?"video":"workflow",snapshot:options.lease.snapshot,request:retained.request},signal),retained.request))throw Error("drama_video_original_generation");if(proof.kind==="direct"){
     const routeTracks=receipt.route==="native"?tracks:[],roles=routeTracks.length===2?["driving_audio_left","driving_audio_right"]:routeTracks.length?["driving_audio"]:[],expectedInputs=[{kind:"first_frame",resource:retainedInputs.first_frame.resource},...routeTracks.map((track,index)=>({kind:roles[index],resource:track.resource}))],node=bundle.capability_plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,receipt.fallback?"fallback":"base"));
     const role=receipt.fallback?"fallback":"base",expectedRequest=node&&dramaVideoDirectRequest(videoInput,bundle,node,retainedInputs,receipt.requested_native_duration_seconds,`correlation_${productionDigest([baseKey,role]).slice(0,26)}`);
     if(!same(retained.request,expectedRequest)||!same(retained.request.inputs,expectedInputs)||!same(retained.request.selection,node?.requirement.selection))throw Error("drama_video_original_generation");
    }
    if(proof.kind==="workflow"){
     if(!last||receipt.driving.kind!=="single")throw Error("drama_video_original_generation");const node=bundle.capability_plan.nodes.find(row=>row.requirement.id===dramaVideoNodeId(shot.shot_id,"lip-sync")),mapping=node?.descriptor.workflow_binding;if(!node||!mapping)throw Error("drama_video_original_generation");
     const source=dramaVideoSourceMediaSchema.parse(await store.read(receipt.id,"postprocess-source",signal));await authenticateDramaWorkflowInputs({base:last,source,driving:receipt.driving.track,request:retained.request,mapping,selection:node.requirement.selection,verifyResource:async(ref,expected)=>{const bytes=await options.resources.resolve(ref,signal);if(productionBytesDigest(bytes.bytes)!==expected.digest)throw Error("drama_video_original_generation");}},signal);
    }
    await verifyGenerated(raw,retained.request,proof.key,proof.kind,signal);last=raw.artifact;}if(!same(last,receipt.output))throw Error("drama_video_original_generation");
   for(const track of tracks){
    const actual=await files.readArtifact(track.artifact,signal),resource=await options.resources.resolve(track.resource,signal),decoded=inspectDialogueWav(actual.bytes),value=track.value;
    if(!same(track.target.storyboard,receipt.storyboard)||track.target.width!==dimensions.width||track.target.height!==dimensions.height||!resource||productionBytesDigest(resource.bytes)!==track.artifact.digest||actual.bytes.length!==track.byte_count||decoded.sample_rate!==48000||decoded.samples!==shot.driving_samples||!same(await files.readJson(track.receipt,signal),value))throw Error("drama_video_original_driving_audio");
    const expected=new Int16Array(shot.driving_samples),lines=onScreen.filter(row=>row.character.instance_id===track.target.instance_id);
    for(const row of lines){const speech=inspectDialogueWav((await files.readArtifact(row.binding.canonical_audio,signal)).bytes);if(speech.sample_rate!==48000||speech.samples!==row.binding.measurement.samples)throw Error("drama_video_original_driving_audio");expected.set(speech.pcm,row.placement.offset_samples);}
    if(!decoded.pcm.every((sample,index)=>sample===expected[index]))throw Error("drama_video_original_driving_audio");
   }
   await current(signal);receipts.push(receipt);
  }
  const manifest=manifestSchema.parse({schema_version:2,kind:"drama-videos",snapshot:reference,plan_digest:planDigest,receipts}),publication=readOnly??await files.putJson(manifest,signal);if(readOnly){if(!same(await stages.read("videos",signal),readOnly)||!same(manifestSchema.parse(await files.readJson(readOnly,signal)),manifest))throw Error("drama_video_original_manifest_changed");}else await stages.retain("videos",publication,signal);
  return{reference:publication,receipts,...(completedWorkflowRefs.size?{completedWorkflowRefs}:{})};
 }
}
