import {recordPipelineStyleExecution} from "./style-execution.js";
import {compileStylePrompt,resolvedStylePlanSchema} from "@onepix/application";
import {projectWorkflowReferences} from "./workflow-reference-projection.js";
import {produceWorkflowOutput,readWorkflowCollectionOutput,retainedWorkflowDescriptor,type PerformWorkflow} from "./pipeline-workflow-output.js";
import {workflowSubmitRequestSchema,type WorkflowSubmitRequest} from "@onepix/model-ports";
import {productionPhaseResultSchema} from "@onepix/application";
import {findCreationProviderPublication,publishCreationProviderPublication,readCreationProviderPublication} from "./pipeline-creation-provider-publication.js";
import type {AssetBasedAnimationRequest,AssetBasedTailFrameRequest,AssetBasedSpeechSynthesisRequest} from "@onepix/pipelines";
import {createHash} from "node:crypto";
import {z} from "zod";
import {assetBasedInputSchema,resolveAssetShotStrategy,capabilitySelectionSchema,pipelineNativeSourceSchema} from "@onepix/application";
import {executeNativeInput} from "./pipeline-native-input-execution.js";
import {type CapabilitySelection,canonicalCreationValue,pipelineObservedProviderSchema,pipelineObservedProviderTerminalSchema,type PipelineProducedInputEvidence} from "@onepix/application";
import {artifactRecordSchema,artifactRefSchema,historyJsonValueSchema,type ResourceRef,type ArtifactRef,type RelativeArtifactPath} from "@onepix/domain";
import {planExtractFrame,normalizedProbeSchema,type NormalizedProbe,type MediaJob} from "@onepix/media";
import {videoGenerationRequestSchema,type VideoGenerationRequest,type ProviderRegistryLease,type SpeechSynthesisRequest} from "@onepix/model-ports";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {compositionDigest as hash,verifiedCompositionBytes} from "../media/creation-composition-authority.js";
import {readCreationProducedProviderResult} from "../task-session/creation-provider-accounting.js";
import {readProducedInputAuthority} from "./pipeline-produced-input-authority.js";
import {verifyPipelineSpeechRequest} from "./pipeline-speech-request.js";
import {DesktopPipelineSourceOwner} from "./pipeline-source-owner.js";
import type {DesktopPipelineRunCompositionPortOptions} from "./full-pipeline-port.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
interface Published {artifact:ArtifactRef;path:RelativeArtifactPath;size:number;probe?:NormalizedProbe;}
type Scope=Awaited<ReturnType<typeof readProducedInputAuthority>>;
/** Captures actual producer output under the same immutable source owner; never dispatches unknown observations again. */
export class DesktopPipelineProducedOutput {
 readonly #store:FilePipelineSourceStore;
 constructor(readonly options:DesktopPipelineRunCompositionPortOptions,readonly lease:ProviderRegistryLease){this.#store=new FilePipelineSourceStore(options.root);}
 async workflowSpeech(input:AssetBasedSpeechSynthesisRequest,perform:PerformWorkflow,signal:AbortSignal){
  const scope=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal),match=/^correlation_([a-z0-9]{12})([a-z0-9]{12})sp$/u.exec(input.correlation_id);
  if(!match)throw Error("pipeline_workflow_speech_target_mismatch");const frame=Number.parseInt(match[1]!,36),part=Number.parseInt(match[2]!,36),descriptor=retainedWorkflowDescriptor(this.lease,input.selection,"speech");
  if(input.workflow_key!==`frame.${frame}.speech.${part}`||!same(input.budget,{max_duration_seconds:3600,max_text_characters:20000})||input.format!=="wav")throw Error("pipeline_workflow_speech_request_mismatch");
  const prepared=productionPhaseResultSchema.safeParse(scope.checkpoint.context.production_preparation),source=input.reference_audio&&prepared.success?prepared.data.continuity_sources?.find(row=>same(row.resource,input.reference_audio)&&row.selection.target.role==="continuity"&&row.selection.target.shot_id===scope.plan.document.shots[frame]?.id&&row.selection.target.input_role==="reference_audio"):undefined;
  const refs=projectWorkflowReferences(descriptor.reference_inputs,input.reference_audio?[{parameter:"reference_audio",kind:"audio",resource:input.reference_audio,artifact:source?.artifact}]:[],input.task_id);
  const request=workflowSubmitRequestSchema.parse({...refs,task_id:input.task_id,correlation_id:input.correlation_id,selection:input.selection,parameters:{operation:"speech",format:input.format,speed:input.speed,text:input.text,voice_id:input.voice}});
  const admit=async()=>{const current=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal);if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_original_changed");await this.#speech(current,{task_id:input.task_id,frame_index:frame,part_index:part,request},signal);return current;};
  await admit();return produceWorkflowOutput({options:this.options,lease:this.lease,scope,frame,part,role:"speech",request,descriptor,admit,perform},signal);
 }
 async speech(input:{task_id:string;frame_index:number;part_index:number;request:SpeechSynthesisRequest&{selection:CapabilitySelection}},dispatch:()=>Promise<Published>,signal:AbortSignal):Promise<Published&{generation_proof:PipelineProducedInputEvidence["proof"]}>{
  const scope=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal);
  await this.#speech(scope,input,signal);
  const admit=async()=>{const current=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal);if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_original_changed");await this.#speech(current,input,signal);return current;};
  if(scope.run.origin?.kind==="creation"){
   const target={frame:input.frame_index,part:input.part_index,role:"speech" as const},known=await findCreationProviderPublication(this.options,await admit(),input.request,target,signal);
   if(known){await admit();return {artifact:known.evidence.artifact,path:known.record.path,size:known.record.size,probe:normalizedProbeSchema.parse(known.probe),generation_proof:known.evidence.proof};}
   const result=await dispatch(),current=await admit();
   if(!current.creationOwner||!current.creation)throw Error("pipeline_produced_creation_result_missing");
   const record=await this.#record(result,input.task_id,signal);
   const generation_proof=await readCreationProducedProviderResult({parent:current.creationOwner.parent,state:current.creation.state,request:input.request,capability:"speech",artifact:result.artifact,resources:this.options.resources},signal);
   await publishCreationProviderPublication(this.options,current,{artifact:result.artifact,proof:generation_proof},record,result.probe,target,signal);
   await admit();return {...result,generation_proof};
  }
  const shot=scope.plan.document.shots[input.frame_index]!,owner=pipelineObservedProviderSchema.parse({schema_version:1,id:`observed_${hash([scope.owner.run,scope.owner.request_digest,shot.id,"speech",input.part_index])}`,run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},shot_id:shot.id,frame_index:input.frame_index,part_index:input.part_index,role:"speech",provider_request:input.request,provider_request_digest:hash(input.request),provider_snapshot:this.lease.snapshot,provider_snapshot_digest:hash(this.lease.snapshot),selection:input.request.selection});
  await admit();const reserved=await this.#store.reserveObservedProvider(owner);
  if(!same(reserved.owner,owner))throw Error("pipeline_produced_observation_changed");
  let terminal;
  if(!reserved.created){
   terminal=await this.#store.observedProviderTerminal(owner.id);if(!terminal)throw Error("pipeline_produced_original_unknown");
   if(terminal.owner_digest!==hash(owner)||terminal.artifact.task_id!==input.task_id||terminal.artifact.kind!=="audio"||terminal.provider_output_digest!==hash(terminal.provider_output))throw Error("pipeline_produced_terminal_mismatch");
   await verifiedCompositionBytes(this.options.artifacts,terminal.artifact,terminal.record,signal);await admit();
  }else{
   await admit();const result=await dispatch();await admit();const record=await this.#record(result,input.task_id,signal);
   terminal=pipelineObservedProviderTerminalSchema.parse({schema_version:1,id:owner.id,owner_digest:hash(owner),artifact:result.artifact,record,probe:normalizedProbeSchema.parse(result.probe),provider_output:historyJsonValueSchema.parse(result),provider_output_digest:hash(result)});
   await admit();terminal=await this.#store.publishObservedProvider(terminal);
  }
  return {artifact:terminal.artifact,path:terminal.record.path,size:terminal.record.size,...(terminal.probe===null?{}:{probe:normalizedProbeSchema.parse(terminal.probe)}),generation_proof:{kind:"provider-observation",id:owner.id,terminal_digest:hash(terminal)}};
 }
 async animation(input:AssetBasedAnimationRequest,dispatch:(request:VideoGenerationRequest)=>Promise<Published>,signal:AbortSignal,performWorkflow?:PerformWorkflow):Promise<Published&{generation_proof:PipelineProducedInputEvidence["proof"];style_receipt?:ResourceRef}>{
  const scope=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal),original=assetBasedInputSchema.parse(scope.owner.request.input),shot=scope.plan.document.shots[input.frame_index],effective=scope.plan.effective.shots[input.frame_index];
  const scenes=z.array(z.object({asset:z.object({kind:z.enum(["image","video"]),resource:z.unknown()}).passthrough(),narrations:z.array(z.string())}).passthrough()).parse(scope.checkpoint.context.scenes),scene=scenes[input.frame_index];
  if(!shot||!effective||!scene||shot.id!==effective.id)throw Error("pipeline_produced_animation_target_mismatch");
  const strategy=resolveAssetShotStrategy(scene.asset as Parameters<typeof resolveAssetShotStrategy>[0],original.authoring?.shots?.[input.frame_index],original.animation);
  if(strategy.kind!=="animate")throw Error("pipeline_produced_animation_strategy_mismatch");
  const {use_narration_audio_as_driving_audio,...parameters}=strategy.parameters,driving=use_narration_audio_as_driving_audio===true,output=scope.plan.effective.output;
  const style=scope.checkpoint.context.resolved_style_plan?resolvedStylePlanSchema.parse(scope.checkpoint.context.resolved_style_plan):undefined;
  const storyboard=z.object({frames:z.array(z.object({image_prompt:z.string().nullable().optional()}).passthrough())}).passthrough().safeParse(scope.checkpoint.context.storyboard),prompt=compileStylePrompt(effective.visual_prompt??(storyboard.success?storyboard.data.frames[input.frame_index]?.image_prompt:undefined)??scene.narrations.join(" "),style,shot.id);
  if(!same(input.selection,strategy.selection)||!same(input.parameters,parameters)||input.prompt!==prompt||input.width!==output.width||input.height!==output.height||input.duration_seconds!==effective.duration_frames*output.fps.denominator/output.fps.numerator||Boolean(input.driving_audio)!==driving||input.output.task_id!==input.task_id||input.output.kind!=="video")throw Error("pipeline_produced_animation_request_mismatch");
  const workflow=input.selection.workflow_id?retainedWorkflowDescriptor(this.lease,input.selection,"animation"):undefined;
  if(workflow&&!performWorkflow)throw Error("pipeline_workflow_animation_executor_missing");
  const roles=workflow?workflow.reference_inputs!.inputs.filter(slot=>slot.parameter==="first_frame"&&(!slot.media_kind||slot.media_kind==="image")||slot.parameter==="driving_audio"&&(!slot.media_kind||slot.media_kind==="audio")).map(slot=>slot.parameter):this.lease.videoInputRoles(input.selection);if(!roles.includes("first_frame")||driving&&!roles.includes("driving_audio"))throw Error("pipeline_produced_animation_role_unsupported");
  const sources=new DesktopPipelineSourceOwner(this.options);
  let reference=input.reference_proof;
  if(input.reference_source_receipt){
   if(reference)throw Error("pipeline_produced_animation_reference_ambiguous");
   const source=await sources.verifyReceipt(input.reference_source_receipt,signal);
   if(!same(source.intended.artifact,input.reference))throw Error("pipeline_produced_animation_reference_mismatch");
   reference={kind:"source-publication",owner_id:source.id,owner_digest:hash(source),receipt:input.reference_source_receipt};
  }
  if(!reference||driving&&!input.driving_audio_proof)throw Error("pipeline_produced_animation_source_required");
  const selected=[{kind:"current-produced" as const,artifact:input.reference,proof:reference,target:{frame_index:input.frame_index,shot_id:shot.id,input_role:"first_frame" as const}},...(input.driving_audio&&input.driving_audio_proof?[{kind:"current-produced" as const,artifact:input.driving_audio,proof:input.driving_audio_proof,target:{frame_index:input.frame_index,shot_id:shot.id,input_role:"driving_audio" as const}}]:[])];
  const copies:Awaited<ReturnType<DesktopPipelineSourceOwner["materializeProduced"]>>[]=[];for(const selection of selected)copies.push(await sources.materializeProduced(selection,signal));
  const request=videoGenerationRequestSchema.parse({correlation_id:`correlation_${input.frame_index.toString(36).padStart(24,"0")}av`,height:input.height,width:input.width,inputs:copies.map((copy,index)=>({kind:index===0?"first_frame":"driving_audio",resource:copy.generation_resource})),parameters:{...parameters,duration_seconds:input.duration_seconds},prompt,selection:input.selection,task_id:input.task_id});
  const finish=async<T extends Published>(result:T,actual:VideoGenerationRequest|WorkflowSubmitRequest,kind:"video"|"workflow")=>{
    if(!style?.shots.find(value=>value.shot_id===shot.id)?.guidance)return result;
    const style_receipt=await recordPipelineStyleExecution(this.options,{task_id:input.task_id,shot_id:shot.id,plan_digest:style.digest,request_kind:kind,request:actual,artifact:result.artifact,publication:{path:result.path,size:result.size}},signal);
    return {...result,style_receipt};
  };
  const admit=async()=>{
   const current=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal);if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_original_changed");
   for(const [index,selection] of selected.entries()){const copy=await sources.materializeProduced(selection,signal,true);if(!same(copy,copies[index]))throw Error("pipeline_produced_animation_copy_changed");}return current;
  };
  await admit();
  if(workflow&&performWorkflow){
   const refs=projectWorkflowReferences(workflow.reference_inputs,copies.map((copy,index)=>({parameter:index===0?"first_frame":"driving_audio",kind:index===0?"image" as const:"audio" as const,artifact:copy.artifact,resource:copy.generation_resource})),input.task_id);
   const actual=workflowSubmitRequestSchema.parse({...refs,correlation_id:request.correlation_id,task_id:input.task_id,selection:input.selection,parameters:{...parameters,duration_seconds:input.duration_seconds,height:input.height,width:input.width,operation:"video",prompt}});
   return finish(await produceWorkflowOutput({options:this.options,lease:this.lease,scope,frame:input.frame_index,part:0,role:"animation",request:actual,descriptor:workflow,admit,perform:performWorkflow},signal),actual,"workflow");
  }
  if(scope.run.origin?.kind==="creation"){
   const target={frame:input.frame_index,part:0,role:"animation" as const},known=await findCreationProviderPublication(this.options,await admit(),request,target,signal);
   if(known){await admit();return finish({artifact:known.evidence.artifact,path:known.record.path,size:known.record.size,probe:normalizedProbeSchema.parse(known.probe),generation_proof:known.evidence.proof},request,"video");}
   const result=await dispatch(request),current=await admit();if(!current.creationOwner||!current.creation)throw Error("pipeline_produced_creation_result_missing");const record=await this.#record(result,input.task_id,signal,"video");
   const generation_proof=await readCreationProducedProviderResult({parent:current.creationOwner.parent,state:current.creation.state,request,capability:"video",artifact:result.artifact,resources:this.options.resources},signal);
   await publishCreationProviderPublication(this.options,current,{artifact:result.artifact,proof:generation_proof},record,result.probe,target,signal);await admit();return finish({...result,generation_proof},request,"video");
  }
  const owner=pipelineObservedProviderSchema.parse({schema_version:1,id:`observed_${hash([scope.owner.run,scope.owner.request_digest,shot.id,"animation",0])}`,run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},shot_id:shot.id,frame_index:input.frame_index,part_index:0,role:"animation",provider_request:request,provider_request_digest:hash(request),provider_snapshot:this.lease.snapshot,provider_snapshot_digest:hash(this.lease.snapshot),selection:input.selection});
  const reserved=await this.#store.reserveObservedProvider(owner);let terminal;
  if(!reserved.created){terminal=await this.#store.observedProviderTerminal(owner.id);if(!terminal)throw Error("pipeline_produced_original_unknown");if(terminal.owner_digest!==hash(owner)||terminal.artifact.task_id!==input.task_id||terminal.artifact.kind!=="video"||terminal.provider_output_digest!==hash(terminal.provider_output))throw Error("pipeline_produced_terminal_mismatch");await verifiedCompositionBytes(this.options.artifacts,terminal.artifact,terminal.record,signal);await admit();}
  else{await admit();const result=await dispatch(request);await admit();const record=await this.#record(result,input.task_id,signal,"video");terminal=pipelineObservedProviderTerminalSchema.parse({schema_version:1,id:owner.id,owner_digest:hash(owner),artifact:result.artifact,record,probe:normalizedProbeSchema.parse(result.probe),provider_output:historyJsonValueSchema.parse(result),provider_output_digest:hash(result)});await admit();terminal=await this.#store.publishObservedProvider(terminal);}
  return finish({artifact:terminal.artifact,path:terminal.record.path,size:terminal.record.size,probe:normalizedProbeSchema.parse(terminal.probe),generation_proof:{kind:"provider-observation" as const,id:owner.id,terminal_digest:hash(terminal)}},request,"video");
 }
 async tail(input:AssetBasedTailFrameRequest,execute:Parameters<typeof executeNativeInput>[0]["execute"],signal:AbortSignal){
  const scope=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal),original=assetBasedInputSchema.parse(scope.owner.request.input),shot=scope.plan.document.shots[input.frame_index],sources=new DesktopPipelineSourceOwner(this.options);
  const scenes=z.array(z.object({asset:z.object({kind:z.enum(["image","video"]),resource:z.unknown()}).passthrough()}).passthrough()).parse(scope.checkpoint.context.scenes),scene=scenes[input.frame_index];
  if(!scene||!shot||input.output.id!==`art_${input.frame_index.toString(36).padStart(24,"0")}tl`||input.output.kind!=="image"||input.output.task_id!==input.task_id||input.video.kind!=="video"||input.video.task_id!==input.task_id)throw Error("pipeline_produced_tail_target_mismatch");
  const strategy=(index:number)=>{const scene=scenes[index];return scene&&resolveAssetShotStrategy(scene.asset as Parameters<typeof resolveAssetShotStrategy>[0],original.authoring?.shots?.[index],original.animation);},currentStrategy=strategy(input.frame_index),next=strategy(input.frame_index+1);
  if(currentStrategy?.kind!=="animate"&&!(next?.kind==="animate"&&next.reference==="previous_tail"))throw Error("pipeline_produced_tail_strategy_mismatch");
  let proof=input.video_proof;
  if(input.video_source_receipt){if(proof)throw Error("pipeline_produced_tail_source_ambiguous");const source=await sources.verifyReceipt(input.video_source_receipt,signal);proof={kind:"source-publication",owner_id:source.id,owner_digest:hash(source),receipt:input.video_source_receipt};}
  if(!proof)throw Error("pipeline_produced_tail_source_required");const evidence={artifact:input.video,proof};
  const admit=async()=>{
   const current=await readProducedInputAuthority(this.options,input.task_id,this.lease.snapshot,signal);if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_original_changed");
   if(proof.kind==="provider-observation"){
    const owner=await this.#store.observedProvider(proof.id),terminal=await this.#store.observedProviderTerminal(proof.id);
    if(currentStrategy?.kind!=="animate"||!owner||!terminal||terminal.owner_digest!==hash(owner)||hash(terminal)!==proof.terminal_digest||!same(terminal.artifact,input.video)||!same(owner.run,scope.owner.run)||!same(owner.request,scope.owner.request)||!same(owner.checkpoint,scope.checkpoint)||!same(owner.plan,scope.plan)||!same(owner.provider_snapshot,this.lease.snapshot)||owner.storyboard_owner.id!==scope.owner.id||owner.storyboard_owner.digest!==hash(scope.owner)||owner.role!=="animation"||owner.frame_index!==input.frame_index||owner.part_index!==0)throw Error("pipeline_produced_tail_provider_mismatch");await verifiedCompositionBytes(this.options.artifacts,input.video,terminal.record,signal);
   }else if(proof.kind==="workflow-collection"){
    if(currentStrategy?.kind!=="animate")throw Error("pipeline_produced_tail_workflow_strategy_mismatch");
    await readWorkflowCollectionOutput(this.options,current,evidence,{frame:input.frame_index,part:0,role:"animation"},signal);
   }else if(proof.kind==="provider-result"){
    if(currentStrategy?.kind!=="animate"||!current.creationOwner||!current.creation)throw Error("pipeline_produced_tail_provider_owner_missing");
    const exact=await readCreationProducedProviderResult({parent:current.creationOwner.parent,state:current.creation.state,request:proof.request,capability:"video",artifact:input.video,resources:this.options.resources},signal),request=z.object({correlation_id:z.string()}).passthrough().parse(proof.request);
    await readCreationProviderPublication(this.options,current,{artifact:input.video,proof},{frame:input.frame_index,part:0,role:"animation"},signal);
    if(!same(exact,proof)||request.correlation_id!==`correlation_${input.frame_index.toString(36).padStart(24,"0")}av`)throw Error("pipeline_produced_tail_provider_request_mismatch");
   }else if(proof.kind==="source-publication"){
    const source=await sources.verifyReceipt(proof.receipt,signal);
    if(currentStrategy?.kind!=="native_video"||source.id!==proof.owner_id||hash(source)!==proof.owner_digest||!same(source.intended.artifact,input.video)||!same(source.run,scope.owner.run)||source.request_digest!==scope.owner.request_digest||source.selection.kind!=="task-resource"||!same(source.selection.ref,scene.asset.resource))throw Error("pipeline_produced_tail_original_source_mismatch");
   }else throw Error("pipeline_produced_tail_source_invalid");
  };
  await admit();const job=planExtractFrame({video:input.video,output:input.output});
  const owner=pipelineNativeSourceSchema.parse({schema_version:1,id:`native_${hash([scope.owner.run,scope.owner.request_digest,shot.id,"previous_tail"])}`,run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},shot_id:shot.id,frame_index:input.frame_index,role:"previous_tail",job,job_digest:hash(job),correlation_id:`correlation_${createHash("sha256").update(`${job.kind}:${input.task_id}:${job.output.id}`).digest("hex").slice(0,26)}`,inputs:[evidence]});
  const result=await executeNativeInput({owner,store:this.#store,artifacts:this.options.artifacts,assertCurrent:admit,execute},signal),terminal=await this.#store.nativeTerminal(owner.id);if(!terminal)throw Error("pipeline_produced_native_terminal_missing");return {...result,generation_proof:{kind:"native-terminal" as const,id:owner.id,terminal_digest:hash(terminal)}};
 }
 async native(input:{frame_index:number;job:Extract<MediaJob,{kind:"concatAudio"}>;inputs:readonly PipelineProducedInputEvidence[]},execute:Parameters<typeof executeNativeInput>[0]["execute"],signal:AbortSignal){
  const task_id=input.job.output.task_id,scope=await readProducedInputAuthority(this.options,task_id,this.lease.snapshot,signal),shot=scope.plan.document.shots[input.frame_index];
  if(!shot||input.job.kind!=="concatAudio"||input.job.output.id!==`art_${input.frame_index.toString(36).padStart(24,"0")}ac`||input.job.output.kind!=="audio"||input.inputs.length!==input.job.inputs.length)throw Error("pipeline_produced_native_target_mismatch");
  const parts=shot.narration?.parts??z.array(z.object({narrations:z.array(z.string())}).passthrough()).parse(scope.checkpoint.context.scenes)[input.frame_index]?.narrations;
  if(!parts||parts.length!==input.inputs.length)throw Error("pipeline_produced_native_parts_mismatch");
  const admit=async()=>{
   const current=await readProducedInputAuthority(this.options,task_id,this.lease.snapshot,signal);
   if(!same(current.owner,scope.owner)||!same(current.plan,scope.plan)||!same(current.checkpoint,scope.checkpoint))throw Error("pipeline_produced_original_changed");
   for(const [part_index,evidence] of input.inputs.entries()){
    if(!same(evidence.artifact,input.job.inputs[part_index]?.artifact))throw Error("pipeline_produced_native_input_mismatch");
    const proof=evidence.proof;let request:unknown;
    if(proof.kind==="provider-observation"){
     const owner=await this.#store.observedProvider(proof.id),terminal=await this.#store.observedProviderTerminal(proof.id);
     if(!owner||!terminal||terminal.owner_digest!==hash(owner)||hash(terminal)!==proof.terminal_digest||!same(terminal.artifact,evidence.artifact)||!same(owner.run,scope.owner.run)||!same(owner.request,scope.owner.request)||!same(owner.checkpoint,scope.checkpoint)||!same(owner.plan,scope.plan)||!same(owner.provider_snapshot,this.lease.snapshot)||owner.storyboard_owner.id!==scope.owner.id||owner.storyboard_owner.digest!==hash(scope.owner)||owner.role!=="speech"||owner.frame_index!==input.frame_index||owner.part_index!==part_index)throw Error("pipeline_produced_native_speech_mismatch");
     await verifiedCompositionBytes(this.options.artifacts,terminal.artifact,terminal.record,signal);request=owner.provider_request;
    }else if(proof.kind==="workflow-collection"){
     const saved=await readWorkflowCollectionOutput(this.options,current,evidence,{frame:input.frame_index,part:part_index,role:"speech"},signal);request=saved.owner.provider_request;
    }else if(proof.kind==="provider-result"){
     if(!current.creationOwner||!current.creation)throw Error("pipeline_produced_creation_result_missing");
     const exact=await readCreationProducedProviderResult({parent:current.creationOwner.parent,state:current.creation.state,request:proof.request,capability:"speech",artifact:evidence.artifact,resources:this.options.resources},signal);
     if(!same(exact,proof))throw Error("pipeline_produced_native_speech_mismatch");
     await readCreationProviderPublication(this.options,current,evidence,{frame:input.frame_index,part:part_index,role:"speech"},signal);request=proof.request;
    }else throw Error("pipeline_produced_native_speech_required");
    const selected=z.object({selection:capabilitySelectionSchema}).passthrough().parse(request);
    await this.#speech(current,{task_id,frame_index:input.frame_index,part_index,request:selected as SpeechSynthesisRequest&{selection:CapabilitySelection}},signal);
   }
  };
  await admit();
  const owner=pipelineNativeSourceSchema.parse({schema_version:1,id:`native_${hash([scope.owner.run,scope.owner.request_digest,shot.id,"narration_concat"])}`,run:scope.owner.run,request:scope.owner.request,request_digest:scope.owner.request_digest,checkpoint:scope.checkpoint,checkpoint_digest:hash(scope.checkpoint),plan:scope.plan,plan_digest:hash(scope.plan),storyboard_owner:{id:scope.owner.id,digest:hash(scope.owner)},shot_id:shot.id,frame_index:input.frame_index,role:"narration_concat",job:input.job,job_digest:hash(input.job),correlation_id:`correlation_${createHash("sha256").update(`${input.job.kind}:${task_id}:${input.job.output.id}`).digest("hex").slice(0,26)}`,inputs:input.inputs});
  const result=await executeNativeInput({owner,store:this.#store,artifacts:this.options.artifacts,assertCurrent:admit,execute},signal),terminal=await this.#store.nativeTerminal(owner.id);
  if(!terminal)throw Error("pipeline_produced_native_terminal_missing");
  return {...result,generation_proof:{kind:"native-terminal" as const,id:owner.id,terminal_digest:hash(terminal)}};
 }
 async #speech(scope:Scope,input:{task_id:string;frame_index:number;part_index:number;request:(SpeechSynthesisRequest&{selection:CapabilitySelection})|WorkflowSubmitRequest},signal:AbortSignal){
  const target=await verifyPipelineSpeechRequest({task_id:input.task_id,pipeline_id:"asset-based",original:scope.owner.document,plan:scope.plan,checkpoint:scope.checkpoint,request:input.request,configuration:this.lease.speechConfiguration?.(input.request.selection),workflow_reference_inputs:input.request.selection.workflow_id?this.lease.workflowReferenceInputs?.(input.request.selection):undefined,verifySource:(proof,currentSignal)=>new DesktopPipelineSourceOwner(this.options).verifyGenerationSource(proof,{task_id:input.task_id,pipeline_id:"asset-based",request_digest:scope.owner.request_digest},currentSignal)},signal);
  if(target.frame_index!==input.frame_index||target.part_index!==input.part_index)throw Error("pipeline_produced_speech_target_mismatch");
 }
 async #record(result:Published,taskId:string,signal:AbortSignal,kind:"audio"|"video"="audio"){
  const artifact=artifactRefSchema.parse(result.artifact);if(artifact.task_id!==taskId||artifact.kind!==kind)throw Error("pipeline_produced_artifact_mismatch");
  const records=(await this.options.artifacts.list(taskId)).map(value=>artifactRecordSchema.parse(value)).filter(record=>record.path===result.path&&record.task_id===taskId&&record.kind===artifact.kind&&record.sha256===artifact.digest&&record.size===result.size);
  if(records.length!==1)throw Error("pipeline_produced_record_mismatch");const record=records[0]!;await verifiedCompositionBytes(this.options.artifacts,artifact,record,signal);return record;
 }
}
