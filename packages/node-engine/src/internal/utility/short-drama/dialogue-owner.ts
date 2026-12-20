import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,capabilitySelectionSchema,creationDeliveryOutput,dialogueAudioBindingSchema,type DialogueAudioBindingV1,type ResourceRef} from "@onepix/domain";
import {originalUtterances,DialogueProductionService,dialogueProductionInputSchema,shortDramaPipelineInputSchema,deriveShortDramaDialogueClock,dialogueClockSchema,canonicalCreationValue,compositionClockFits,type DialogueProductionInputV1} from "@onepix/application";
import {parseSpeechRequest,type ProviderRegistryLease} from "@onepix/model-ports";
import {inspectDialogueWav,type DialogueDrivingAudioProcessor} from "@onepix/media/node";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {StandardAssetPort} from "@onepix/pipelines";
import type {UtilityGenerationMediaStore} from "../asset-based/generation-media-store.js";
import type {NativeSeriesSourceAuthority} from "../series/source-authority.js";
import {NativeDramaScreenplayOwner,type NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import {NativeProductionStageStore} from "./records.js";
import {NativeProductionFiles,authoredAudioExtension,nativeProductionMediaReadLimit,productionBytesDigest,productionDigest} from "./files.js";
import {resolveNativeDramaCapabilities} from "./capabilities.js";
import type {NativeProductionRequestOwner} from "./request-owner.js";
export interface NativeDramaDialogueRecovery {
 assertCurrent(admission:CreationAdmissionV2,signal:AbortSignal):Promise<void>;
 reuse(admission:CreationAdmissionV2,input:DialogueProductionInputV1,signal:AbortSignal):Promise<DialogueAudioBindingV1>;
 verify(admission:CreationAdmissionV2,binding:DialogueAudioBindingV1,signal:AbortSignal):Promise<void>;
}
export interface NativeDramaDialogueOptions extends NativeDramaScreenplayOptions {
 lease:ProviderRegistryLease;requests:NativeProductionRequestOwner;assets:Pick<StandardAssetPort,"synthesizeSpeech">;
 audio:{canonicalize(input:{task_id:string;correlation_id:string;bytes:Uint8Array;source_digest:string},signal:AbortSignal):ReturnType<DialogueDrivingAudioProcessor["canonicalize"]>};
 generationMedia?:Pick<UtilityGenerationMediaStore,"resolve">;
 seriesVoiceReference?:Pick<NativeSeriesSourceAuthority,"readVoiceReference">;
 dialogueRecovery?:NativeDramaDialogueRecovery;
}
const manifestSchema=z.object({schema_version:z.literal(1),kind:z.literal("drama-dialogue"),bindings:z.array(dialogueAudioBindingSchema).max(1024),clock:dialogueClockSchema}).strict();
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const baseInput=(input:DialogueProductionInputV1)=>dialogueProductionInputSchema.parse({schema_version:1,task_id:input.task_id,operation_id:input.operation_id,work:input.work,utterance:input.utterance,character:input.character});
const voiceMediaTypes={wav:"audio/wav",mp3:"audio/mpeg",m4a:"audio/mp4",ogg:"audio/ogg",flac:"audio/flac"};
/** The original accounted speech port and actual decoded PCM own every binding; no narration fallback or text rewriting. */
export class NativeDramaDialogueOwner {
 private readonly options:NativeDramaDialogueOptions;
 constructor(options:NativeDramaDialogueOptions){this.options=options;}
 async retainVoiceReferences(admission:CreationAdmissionV2,signal:AbortSignal){
  if(!admission.series_parent)return;
  if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_dialogue_original_owner");
  const options=this.options,input=shortDramaPipelineInputSchema.parse(admission.request.input),files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{
   if(!same((await options.authority.resolveProducerOwner(admission.operation_id,signal)).parent,admission))throw Error("drama_dialogue_original_owner");
  }});
  if(input.video.audio_mode==="native")return;
  for(const character of input.characters){
   const reference=character.voice?.reference_audio;
   if(!reference)continue;
   if(!options.seriesVoiceReference)throw Error("drama_voice_reference_owner_missing");
   const {record,bytes}=await options.seriesVoiceReference.readVoiceReference(admission,character.role_id,reference,signal),extension=authoredAudioExtension(record.path);
   if(!extension||!bytes.length||bytes.length>nativeProductionMediaReadLimit)throw Error("drama_voice_reference_format");
   if(productionBytesDigest(bytes)!==reference.digest)throw Error("drama_voice_reference_scope");
   if(!same((await files.putArtifact(bytes,"audio",extension,signal)).artifact,reference))throw Error("drama_voice_reference_scope");
  }
 }
 async produce(admission:CreationAdmissionV2,signal:AbortSignal){
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_dialogue_original_owner");
  const input=shortDramaPipelineInputSchema.parse(admission.request.input),recovery=options.dialogueRecovery;
  if(input.dialogue_recovery){
   if(!admission.series_parent||!recovery)throw Error("drama_dialogue_recovery_authority");
   await recovery.assertCurrent(admission,signal);
  }
  const decisions=new Map(input.dialogue_recovery?.decisions.map(row=>[row.utterance_id,row.kind]));
  const screenplay=await new NativeDramaScreenplayOwner(options).resolve(admission,signal),plan=resolveNativeDramaCapabilities(input,options.lease,screenplay.value),stages=new NativeProductionStageStore({...options,admission});
  const original=async(active:AbortSignal)=>{active.throwIfAborted();const owner=await options.authority.resolveProducerOwner(admission.operation_id,active);if(!same(owner.parent,admission)||options.lease.snapshot.snapshot_id!==admission.provider_snapshot?.id)throw Error("drama_dialogue_original_owner");};
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{if(!same(await options.originalAdmission(admission.task_id),admission))throw Error("drama_dialogue_original_owner");}}),originalIds=originalUtterances(input),lines=screenplay.value.scenes.flatMap(scene=>scene.utterances).filter(row=>!originalIds.has(row.utterance_id)),retained=await stages.read("dialogue",signal);
  const previous=retained===undefined?undefined:manifestSchema.parse(await files.readJson(resourceReference(retained),signal));
  const measure=async(artifact:DialogueAudioBindingV1["canonical_audio"],active:AbortSignal)=>{const {bytes}=await files.readArtifact(artifact,active,16*1024*1024),value=inspectDialogueWav(bytes);if(value.sample_rate!==48000)throw Error("drama_dialogue_canonical_rate");return{sample_rate:48000,samples:value.samples,channels:1};};
  const key=(value:string)=>`speech_${productionDigest(value)}`;
  const verifyBinding=async(binding:DialogueAudioBindingV1,utterance:typeof lines[number],active:AbortSignal)=>{
   const value=z.object({schema_version:z.literal(1),kind:z.literal("drama-speech-generation"),operation_id:z.string(),utterance_id:z.string(),request:z.record(z.string(),z.json()),request_digest:z.string(),source:artifactRefSchema,canonical:artifactRefSchema,measurement:dialogueAudioBindingSchema.shape.measurement,canonicalization:z.record(z.string(),z.json())}).passthrough().parse(await files.readJson(binding.generation_receipt,active));
   const {selection:rawSelection,...rawRequest}=value.request,selection=capabilitySelectionSchema.parse(rawSelection),request=parseSpeechRequest(rawRequest),full={...request,selection},voice=binding.voice;
   if(value.operation_id!==admission.operation_id||value.utterance_id!==utterance.utterance_id||value.request_digest!==productionDigest(full)||!same(full,value.request)||request.task_id!==admission.task_id||request.text!==utterance.text||request.voice!==voice.voice_id||request.speed!==voice.speed||request.format!=="mp3"||request.budget.max_duration_seconds!==120||request.budget.max_text_characters!==utterance.text.length||!same(selection,voice.selection)||!same(value.canonical,binding.canonical_audio)||!same(value.measurement,binding.measurement)||value.source.kind!=="audio"||value.source.task_id!==admission.task_id||Boolean(request.reference_audio)!==Boolean(voice.reference_audio)||request.reference_audio&&(request.reference_audio.task_id!==admission.task_id||request.reference_audio.digest!==voice.reference_audio?.digest))throw Error("drama_speech_original_binding");
   const canonicalization=value.canonicalization;if(canonicalization.source_digest!==value.source.digest||canonicalization.output_digest!==binding.canonical_audio.digest||canonicalization.sample_rate!==binding.measurement.sample_rate||canonicalization.samples!==binding.measurement.samples||canonicalization.channels!==binding.measurement.channels)throw Error("drama_speech_original_binding");
   const originalRequest=await options.requests.originalRequest(admission,{capability:"speech",snapshot:options.lease.snapshot,request:full},active);if(!same(originalRequest,full))throw Error("drama_speech_original_binding");await files.readArtifact(value.source,active,64*1024*1024);if(request.reference_audio)await options.resources.resolve(resourceRefSchema.parse(request.reference_audio),active);
  };
  const service=new DialogueProductionService({digest:productionDigest,assertCurrent:async(value,active)=>{await original(active);const line=lines.find(row=>row.utterance_id===value.utterance.utterance_id),role=input.characters.find(row=>row.role_id===value.character.role_id);if(!same(line,value.utterance)||!same(role,value.character)||!same(value.work,input.work))throw Error("drama_dialogue_original_binding");},
   read:async(value,active)=>{const cached=await stages.read(key(value),active);return cached===undefined?previous?.bindings.find(row=>`dialogue_${productionDigest({schema_version:1,task_id:admission.task_id,operation_id:admission.operation_id,work:input.work,utterance:lines.find(line=>line.utterance_id===row.utterance_id),character:input.characters.find(role=>role.role_id===lines.find(line=>line.utterance_id===row.utterance_id)?.role_id)})}`===value):dialogueAudioBindingSchema.parse(cached);},
   retain:(value,binding)=>stages.retain(key(value),binding,new AbortController().signal),measure,
   synthesize:async(value,active)=>{
    const raw=baseInput(value),voice=value.voice,configuration=options.lease.speechConfiguration?.(voice.selection);if(voice.selection.workflow_id)throw Error("drama_speech_workflow_unavailable");if(configuration&&(voice.speed<configuration.speed.min||voice.speed>configuration.speed.max||voice.reference_audio&&!configuration.reference_audio))throw Error("drama_speech_configuration_unavailable");
    const node=plan.nodes.find(row=>row.requirement.id===`speech_${value.utterance.utterance_id}`);if(!node||node.requirement.voice_id!==voice.voice_id)throw Error("drama_speech_route_changed");
    let referenceAudio:ResourceRef|undefined;
    if(voice.reference_audio){
     const route=node.descriptor.routes.find(row=>row.id===node.route_id),port=route?.inputs.find(row=>row.role==="reference_audio");
     if(!port||!route)throw Error("drama_voice_reference_route_unavailable");
     const limit=Math.min(port.max_bytes,route.max_total_bytes);
     let media:{bytes:Uint8Array;mediaType:string;displayName:string};
     if(admission.series_parent){
      const {record,bytes}=await files.readArtifact(voice.reference_audio,active,limit),extension=authoredAudioExtension(record.path);
      if(!extension)throw Error("drama_voice_reference_format");
      media={bytes,mediaType:voiceMediaTypes[extension],displayName:`voice-${voice.reference_audio.id}.${extension}`};
     }else{
      if(!options.generationMedia)throw Error("drama_voice_reference_owner_missing");
      const source=await options.generationMedia.resolve(voice.reference_audio,active);
      if(source.reference.task_id!==admission.task_id)throw Error("drama_voice_reference_scope");
      media=source;
     }
     if(!port.media_types.includes(media.mediaType)||media.bytes.length>limit)throw Error("drama_voice_reference_format");
     referenceAudio=await options.resources.putDerivedMedia(admission.task_id,media,()=>original(active),active);
    }
    const request={...parseSpeechRequest({task_id:admission.task_id,correlation_id:`correlation_${productionDigest([`dialogue_${productionDigest(raw)}`,"speech"]).slice(0,26)}`,budget:{max_duration_seconds:120,max_text_characters:value.text.length},format:"mp3",speed:voice.speed,text:value.text,voice:voice.voice_id,...(referenceAudio?{reference_audio:referenceAudio}:{})}),selection:voice.selection};
    await options.requests.retain(admission,{kind:"dialogue",node_id:node.requirement.id,input_digest:productionDigest(raw)},{capability:"speech",snapshot:options.lease.snapshot,request},active);
    const source=await options.assets.synthesizeSpeech(request,active),archive=active.aborted?new AbortController().signal:active;await files.retainArtifact(source.artifact,archive);const rawAudio=await files.readArtifact(source.artifact,archive,64*1024*1024),canonical=await options.audio.canonicalize({task_id:admission.task_id,correlation_id:request.correlation_id,bytes:rawAudio.bytes,source_digest:source.artifact.digest},archive),publication=await files.putArtifact(canonical.bytes,"audio","wav",archive),measurement=await measure(publication.artifact,archive);
    if(!same(measurement,canonical.measurement)||canonical.receipt.source_digest!==source.artifact.digest||canonical.receipt.output_digest!==publication.artifact.digest)throw Error("drama_speech_measurement_changed");
    const receipt=await files.putJson({schema_version:1,kind:"drama-speech-generation",execution:await options.requests.execution(admission,request,archive),operation_id:admission.operation_id,utterance_id:value.utterance.utterance_id,request,request_digest:productionDigest(request),source:source.artifact,canonical:publication.artifact,measurement,canonicalization:canonical.receipt,emotion_guidance:{requested:value.emotion_guidance,mechanism:"not-applicable",reason:"The characterized speech request carries canonical text, voice, speed and optional reference audio."},perceptual_assessment:"not-assessed"},archive);return{artifact:publication.artifact,receipt};
   },
  });
  const bindings:DialogueAudioBindingV1[]=[];
  for(const utterance of lines){
   const decision=decisions.get(utterance.utterance_id);
   if(decision==="subtitle_only")continue;
   const character=input.characters.find(row=>row.role_id===utterance.role_id);
   if(!character)throw Error("drama_dialogue_role_missing");
   const value={schema_version:1 as const,task_id:admission.task_id,operation_id:admission.operation_id,work:input.work,utterance,character};
   if(decision==="reuse"){
    if(!recovery)throw Error("drama_dialogue_recovery_authority");
    await original(signal);
    const binding=dialogueAudioBindingSchema.parse(await recovery.reuse(admission,value,signal));
    if(binding.utterance_id!==utterance.utterance_id||binding.utterance_digest!==productionDigest(utterance)||
     binding.character_binding_digest!==productionDigest(character)||!same(binding.voice,character.voice)||
     binding.canonical_audio.task_id!==admission.task_id||binding.generation_receipt.task_id!==admission.task_id||
     !same(binding.measurement,await measure(binding.canonical_audio,signal)))throw Error("drama_dialogue_reuse_binding");
    await recovery.verify(admission,binding,signal);
    bindings.push(binding);
    continue;
   }
   const binding=await service.synthesize(value,signal);
   await verifyBinding(binding,utterance,signal);
   bindings.push(binding);
  }
  const clock=deriveShortDramaDialogueClock(input,bindings);
  if(admission.document.work_kind==="video"&&admission.document.delivery_fps){
   const delivery=creationDeliveryOutput({brief:{output:clock.output},delivery_fps:admission.document.delivery_fps});
   if(!compositionClockFits(delivery.duration_frames,delivery.fps))throw Error("drama_delivery_clock_capacity");
  }
  const manifest=manifestSchema.parse({schema_version:1,kind:"drama-dialogue",bindings,clock});if(previous&&!same(previous,manifest))throw Error("drama_dialogue_retained_manifest_changed");await original(signal);const reference=await files.putJson(manifest,signal);await stages.retain("dialogue",reference,signal);return{reference,bindings,clock};
 }
}
const resourceReference=(value:unknown)=>resourceRefSchema.parse(value);
