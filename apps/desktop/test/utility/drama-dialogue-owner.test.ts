import {dramaMediaHostFixture} from "./drama-media-host-fixture.js";
import {expect,it} from "vitest";
import {artifactRefSchema,dialogueAudioBindingSchema,productionCapabilitySchema,resourceRefSchema} from "@onepix/domain";
import {shortDramaPipelineInputSchema,type DialogueProductionInputV1} from "@onepix/application";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {encodeDialogueWav} from "@onepix/media/node";
import {NativeProductionFiles,productionArtifactRef,productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import {NativeDramaDialogueOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/dialogue-owner.js";
import {resolveNativeDramaCapabilities} from "../../../../packages/node-engine/src/internal/utility/short-drama/capabilities.js";
const signal=new AbortController().signal;
const setup=dramaMediaHostFixture;
it.each(["native","hybrid","unsupported"])("uses original sound without duplicate speech (%s)",async mode=>{
 const f=await setup(),admission=f.f.f.f.admission;
 if("kind"in admission.request)throw Error("pipeline");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input);
 Object.assign(input.video,{audio_mode:mode==="hybrid"?"hybrid":"native",dialogue_route:"voiceover",route_id:"first-frame"});
 for(const [i,shot] of input.shots.entries())Object.assign(shot,{duration_frames:i===2?126:90,duration_policy:"explicit",
  ...(mode==="hybrid"?{audio_mode:i===2?"voice_driven":"native"}:{})});
 if(mode==="native")for(const role of input.characters)delete role.voice;
 admission.request.input=JSON.parse(JSON.stringify(input));
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 Object.assign(f.options.lease,{directVideo:()=>({native_audio:mode!=="unsupported",default_generate_audio:true})});
 if(mode==="unsupported"){
  await expect(f.owner.produce(admission,signal)).rejects.toThrow(/drama_native_audio_unavailable/);
  expect(f.requests).toHaveLength(0);return;
 }
 const result=await f.owner.produce(admission,signal);
 expect(result.bindings.map(b=>b.utterance_id)).toEqual(mode==="hybrid"?["line_B"]:[]);
 expect(f.requests).toHaveLength(mode==="hybrid"?1:0);
 expect(result.clock.shots[1]).toMatchObject({native_audio:true,utterance_ids:["line_A"]});
});

it.each(["verified", "no-authority", "wrong-measurement"] as const)("uses only the admitted paid speech cue during episode recovery (%s)",async mode=>{
 const f=await setup(),admission=f.f.f.f.admission;
 if("kind" in admission.request)throw Error("pipeline");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input);
 if(input.screenplay.kind!=="inline")throw Error("script");
 const screenplay=input.screenplay.value,lines=screenplay.scenes[0]!.utterances;
 lines.unshift({...lines[0]!,utterance_id:"line_retained"});
 input.shots[0]!.dialogue_cues=[{utterance_id:"line_retained",delivery:"off_screen"}];
 Object.assign(input.shots[2]!,{duration_policy:"explicit",duration_frames:126});
 input.video.dialogue_route="voiceover";
 input.video.route_id="first-frame";
 const original_task_id=`task_${"o".repeat(26)}`;
 const dialogue_recovery={schema_version:1,original_task_id,decisions:[
  {utterance_id:"line_retained",kind:"reuse"},{utterance_id:"line_A",kind:"synthesize"},
  {utterance_id:"line_B",kind:"subtitle_only"}],padding:[]};
 const request=shortDramaPipelineInputSchema.parse({...input,dialogue_recovery});
 admission.request.input=JSON.parse(JSON.stringify(request));
 admission.series_parent={task_id:original_task_id,operation_id:"recovery_root",identity_digest:"a".repeat(64),
  plan:await f.options.resources.putJson(original_task_id,{root:"approved fixture"},signal),node_id:"episode_fixture"};
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 const files=new NativeProductionFiles({...f.options,task_id:admission.task_id,admit:async()=>{}});
 const events:string[]=[];
 const dialogueRecovery={
  assertCurrent:async()=>{events.push("approved");},
  reuse:async(_admission:typeof admission,value:DialogueProductionInputV1)=>{
   events.push(value.utterance.utterance_id);
   const canonical_audio=(await files.putArtifact(encodeDialogueWav(new Int16Array(48000),48000),"audio","wav",signal)).artifact;
   const generation_receipt=await files.putJson({kind:"drama-speech-reuse",original_task_id},signal);
   return dialogueAudioBindingSchema.parse({schema_version:1,utterance_id:value.utterance.utterance_id,
    utterance_digest:productionDigest(value.utterance),character_binding_digest:productionDigest(value.character),
    voice:value.character.voice,canonical_audio,generation_receipt,
    measurement:{sample_rate:48000,channels:1,samples:mode==="wrong-measurement"?48001:48000}});
  },
  verify:async()=>{events.push("verified");},
 };
 const owner=new NativeDramaDialogueOwner({...f.options,...(mode==="no-authority"?{}:{dialogueRecovery})});
 if(mode!=="verified"){
  await expect(owner.produce(admission,signal)).rejects.toThrow(mode==="no-authority"?"drama_dialogue_recovery_authority":"drama_dialogue_reuse_binding");
  expect(f.requests).toEqual([]);
  return;
 }
 const plan=resolveNativeDramaCapabilities(request,f.options.lease,screenplay);
 expect(plan.nodes.filter(row=>row.requirement.purpose==="speech").map(row=>row.requirement.id)).toEqual(["speech_line_A"]);
 const result=await owner.produce(admission,signal);
 expect(events).toEqual(["approved","line_retained","verified"]);
 expect(f.requests).toEqual([expect.objectContaining({text:"你终于来了。",voice:"A"})]);
 expect(result.bindings.map(row=>[row.utterance_id,row.measurement.samples])).toEqual([["line_retained",48000],["line_A",115200]]);
 expect(result.clock.shots[2]).toMatchObject({subtitle_only_utterance_id:"line_B",duration_frames:126,driving_samples:0});
 expect(result.clock.placements.map(row=>row.utterance_id)).toEqual(["line_retained","line_A"]);
});

it("synthesizes two original voices and measures the exact canonical dialogue clock without rewriting text",async()=>{
 const f=await setup(),first=await f.owner.produce(f.f.f.f.admission,signal);expect(first.bindings.map(row=>row.voice.voice_id)).toEqual(["A","B"]);expect(first.bindings.map(row=>row.measurement.samples)).toEqual([115200,172800]);expect(first.clock.shots.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(first.clock.output.duration_frames).toBe(276);expect(f.requests).toEqual([expect.objectContaining({text:"你终于来了。",voice:"A"}),expect.objectContaining({text:"我一直在这里。",voice:"B"})]);expect(await new NativeDramaDialogueOwner(f.options).produce(f.f.f.f.admission,signal)).toEqual(first);expect(f.requests).toHaveLength(2);
});

it("refuses an export rate that exceeds capacity after automatic dialogue grows the episode",async()=>{
 const f=await setup(),admission=f.f.f.f.admission;
 if("kind"in admission.request||admission.document.work_kind!=="video")throw Error("Expected video pipeline");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input);
 admission.document.delivery_fps={numerator:120,denominator:1};
 input.work={...input.work,digest:productionDigest(admission.document)};
 const silentShot=input.shots[0]!;
 for(const shot of input.shots.slice(1)){
  shot.duration_policy="auto";
  delete shot.duration_frames;
 }
 input.shots.unshift(...Array.from({length:43},(_,index)=>({...silentShot,duration_frames:100,shot_id:`intro_${index}`})));
 admission.request.input=JSON.parse(JSON.stringify(input));
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 await expect(f.owner.produce(admission,signal)).rejects.toThrow("drama_delivery_clock_capacity");
 expect(f.requests).toHaveLength(2);
});

it("sends the exact child-owned reference sample only through a speech route that accepts it",async()=>{
 const f=await setup(),admission=f.f.f.f.admission;
 if("kind"in admission.request)throw Error("Expected pipeline admission");
 const input=shortDramaPipelineInputSchema.parse(admission.request.input),originalTask=`task_${"r".repeat(26)}`;
 const bytes=new Uint8Array(encodeDialogueWav(new Int16Array(48_000).fill(650),48_000));
 const record=await f.options.artifacts.put({task_id:originalTask,path:"capture/voice.wav",kind:"audio",bytes});
 const artifact=productionArtifactRef(admission.task_id,"audio",record.sha256);
 input.characters[0]!.voice!.reference_audio=artifact;
 admission.request.input=JSON.parse(JSON.stringify(input));
 admission.series_parent={task_id:originalTask,operation_id:"series_root",identity_digest:"a".repeat(64),plan:await f.options.resources.putJson(originalTask,{root:"fixture"},signal),node_id:"episode_A"};
 admission.input_digest=productionDigest(admission.request);
 admission.identity_digest=productionDigest(creationAdmissionIdentity(admission));
 await expect(f.owner.produce(admission,signal)).rejects.toThrow("drama_voice_reference_route_unavailable");
 expect(f.requests).toHaveLength(0);
 const {lease}=f.options,owner=new NativeDramaDialogueOwner({...f.options,lease:{...lease,productionCapabilities:(selection,kind)=>{
  const descriptor=lease.productionCapabilities?.(selection,kind);
  if(kind!=="speech"||!descriptor)return descriptor;
  return productionCapabilitySchema.parse({...descriptor,routes:descriptor.routes.map(route=>({...route,inputs:[{role:"reference_audio",min:0,max:1,media_types:["audio/wav"],max_bytes:2_000_000,streaming:false}]}))});
 }},seriesVoiceReference:{readVoiceReference:async(original,role,reference)=>{
  expect(original).toEqual(admission);expect(role).toBe("A");expect(reference).toEqual(artifact);return {record,bytes};
 }}});
 await owner.retainVoiceReferences(admission,signal);
 const result=await owner.produce(admission,signal);
 expect(result.bindings[0]!.voice.reference_audio).toEqual(artifact);
 expect(f.requests).toHaveLength(2);
 const sent=resourceRefSchema.parse((f.requests[0] as {reference_audio?:unknown}).reference_audio);
 expect(sent).toMatchObject({task_id:admission.task_id,digest:record.sha256});
 expect((await f.options.resources.resolve(sent,signal)).bytes).toEqual(bytes);
});
it("rejects indistinguishable voices before synthesis and verifies actual canonical WAV bytes on replay",async()=>{
 const missing=await setup();if("kind"in missing.f.f.f.admission.request)throw Error("pipeline");const input=JSON.parse(JSON.stringify(missing.f.f.f.admission.request.input));input.characters[1].voice={...input.characters[0].voice};missing.f.f.f.admission.request.input=input;missing.f.f.f.admission.input_digest=productionDigest(missing.f.f.f.admission.request);missing.f.f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(missing.f.f.f.admission));await expect(missing.owner.produce(missing.f.f.f.admission,signal)).rejects.toThrow("dialogue_voice_identity_conflict");expect(missing.requests).toHaveLength(0);
 const f=await setup(),result=await f.owner.produce(f.f.f.f.admission,signal),record=f.options.manifest.resolve(result.bindings[0]!.canonical_audio)!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(f.owner.produce(f.f.f.f.admission,signal)).rejects.toThrow();expect(f.requests).toHaveLength(2);
});
it("does not accept cached audio labelled as A when its original generation request used B",async()=>{
 const f=await setup(),{NativeProductionStageStore}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/records.js"),{dialogueAudioBindingSchema}=await import("@onepix/domain"),{parseSpeechRequest}=await import("@onepix/model-ports");
 const admission=f.f.f.f.admission,line=f.f.input.screenplay.kind==="inline"?f.f.input.screenplay.value.scenes[0]!.utterances[0]!:undefined,character=f.f.input.characters[0]!;if(!line)throw Error("line");const bytes=encodeDialogueWav(new Int16Array(48000),48000),record=await f.options.artifacts.put({task_id:admission.task_id,path:"fixture/labelled-a.wav",kind:"audio",bytes}),artifact=artifactRefSchema.parse({schema_version:1,task_id:admission.task_id,id:`art_${"s".repeat(26)}`,kind:"audio",digest:record.sha256});f.options.manifest.bind(artifact,record);
 const request={...parseSpeechRequest({task_id:admission.task_id,correlation_id:`correlation_${"s".repeat(26)}`,budget:{max_duration_seconds:120,max_text_characters:line.text.length},format:"mp3",speed:1,text:line.text,voice:"B"}),selection:character.voice!.selection},measurement={sample_rate:48000,samples:48000,channels:1},receipt=await f.options.resources.putJson(admission.task_id,{schema_version:1,kind:"drama-speech-generation",operation_id:admission.operation_id,utterance_id:line.utterance_id,request,request_digest:productionDigest(request),source:artifact,canonical:artifact,measurement,canonicalization:{source_digest:artifact.digest,output_digest:artifact.digest}},signal),binding=dialogueAudioBindingSchema.parse({schema_version:1,utterance_id:line.utterance_id,utterance_digest:productionDigest(line),character_binding_digest:productionDigest(character),voice:character.voice,canonical_audio:artifact,generation_receipt:receipt,measurement}),raw={schema_version:1,task_id:admission.task_id,operation_id:admission.operation_id,work:f.f.input.work,utterance:line,character};
 await new NativeProductionStageStore({...f.options,admission}).retain(`speech_${productionDigest(`dialogue_${productionDigest(raw)}`)}`,binding,signal);await expect(f.owner.produce(admission,signal)).rejects.toThrow("drama_speech_original_binding");expect(f.requests).toHaveLength(0);
});
