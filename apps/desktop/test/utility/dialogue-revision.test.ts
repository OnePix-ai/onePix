import {shortDramaPipelineInputSchema} from "@onepix/application";
import {expect,it} from "vitest";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {deriveVoiceRevisionNodes,NativeVoiceRevisions} from "../../../../packages/node-engine/src/internal/utility/short-drama/voice-revision.js";

function fixture(){
 const input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());if(input.screenplay.kind!=="inline")throw Error("inline fixture");const screenplay=structuredClone(input.screenplay.value);
 screenplay.scenes[0]!.utterances=[{...screenplay.scenes[0]!.utterances[0]!,utterance_id:"A1"},{...screenplay.scenes[0]!.utterances[1]!,utterance_id:"B2"},{...screenplay.scenes[0]!.utterances[0]!,utterance_id:"A3"}];
 input.screenplay={kind:"inline",value:screenplay};
 input.shots=[{...input.shots[0]!,shot_id:"shared",visible_instance_ids:["person_A","person_B"],dialogue_cues:screenplay.scenes[0]!.utterances.map(row=>({utterance_id:row.utterance_id,delivery:"on_screen" as const})),speaker_targets:[{slot:"left" as const,instance_id:"person_A"},{slot:"right" as const,instance_id:"person_B"}]}];
 return{input,screenplay};
}
it("joins every A/B/A cue to its original canonical role for voice and wording impact",()=>{
 const {input,screenplay}=fixture(),next=structuredClone(input);next.characters[0]!.voice!.speed=1.1;
 expect(deriveVoiceRevisionNodes(input,next,screenplay)).toEqual(["speech_A1","speech_A3","video_shared"]);
 expect(deriveVoiceRevisionNodes(input,input,screenplay,["B2"])).toEqual(["speech_B2","video_shared"]);
 expect(()=>deriveVoiceRevisionNodes(input,input,screenplay,["foreign"])).toThrow("production_revision_utterance_identity");
});
it("keeps same-role offscreen and narration TTS consumers in impact without inventing visible targets",()=>{
 const {input,screenplay}=fixture();input.shots[0]!.dialogue_cues[0]!.delivery="off_screen";input.shots[0]!.dialogue_cues[2]!.delivery="narration";
 const next=structuredClone(input);next.characters[0]!.voice!.speed=1.1;
 expect(deriveVoiceRevisionNodes(input,next,screenplay)).toEqual(["speech_A1","speech_A3","video_shared"]);
});
it("uses the second cue's canonical speech selection and the actual per-shot silent video selection for the original paid policy",()=>{
 const {input,screenplay}=fixture();input.characters[1]!.voice!.selection.model_id="speech_B";
 input.video.silent={selection:{...input.video.selection,model_id:"silent_model"},route_id:"silent"};
 input.video.dialogue_route="voiceover";
 input.production_phase={...input.production_phase,regeneration:[{target:{kind:"utterance",id:"B2"},selection:input.characters[1]!.voice!.selection},{target:{kind:"shot",id:"shared"},selection:input.video.silent.selection}]} as never;
 const root={source:{kind:"approved_plan"},request:{pipeline_id:"short-drama",input}},next={request:{pipeline_id:"short-drama",input}},owner=new NativeVoiceRevisions({} as never) as unknown as {paid(root:unknown,nodes:string[],next:unknown,screenplay:unknown):number};
 expect(owner.paid(root,["speech_B2","video_shared"],next,screenplay)).toBe(1);
 input.production_phase.regeneration[0]!.selection=input.characters[0]!.voice!.selection;
 expect(owner.paid(root,["speech_B2","video_shared"],next,screenplay)).toBe(0);
});
it("reuses B canonical speech bytes while rebuilding both whole-shot tracks from the revised measured clock",async()=>{
 const {deriveDialogueClock,productionValueDigest}=await import("@onepix/application"),{DialogueDrivingAudioProcessor,encodeDialogueWav,inspectDialogueWav}=await import("../../../../packages/media/src/node/dialogue-driving-audio.js"),{binding}=await import("../../../../packages/application/test/dialogue-fixture.js"),{byteDigest}=await import("../../../../packages/application/test/production-snapshot-fixture.js"),{input,screenplay}=fixture(),signal=new AbortController().signal;
 const processor=new DialogueDrivingAudioProcessor({utilityRoot:"/private/tmp",resolveRuntime:async()=>{throw Error("Whole-shot PCM assembly needs no provider or FFmpeg");}}),make=async(revised:boolean)=>Promise.all(screenplay.scenes[0]!.utterances.map(async line=>{
  const actor=structuredClone(input.characters.find(row=>row.role_id===line.role_id)!);if(revised&&line.role_id==="A")actor.voice!.speed=1.1;
  const samples=revised&&line.role_id==="A"?6400:3200,bytes=encodeDialogueWav(new Int16Array(samples).fill(line.role_id==="A"?900:1800),48000),audio=binding(line.role_id,samples);audio.utterance_id=line.utterance_id;audio.canonical_audio.digest=byteDigest(bytes);audio.character_binding_digest=await productionValueDigest(actor);audio.utterance_digest=await productionValueDigest(line);audio.voice=actor.voice!;return{actor,binding:audio,bytes};
 })),before=await make(false),after=await make(true),clock=(rows:typeof before)=>deriveDialogueClock({schema_version:1,output:input.output,lead_frames:9,tail_frames:9,shots:[{shot_id:"shared",duration_policy:"auto",utterance_ids:screenplay.scenes[0]!.utterances.map(row=>row.utterance_id)}],dialogue:rows.map(row=>row.binding)}),oldClock=clock(before),newClock=clock(after),tracks=async(rows:typeof before,current:typeof oldClock)=>Promise.all(input.characters.map(actor=>processor.preparePerformance({schema_version:2,shot_id:"shared",character:rows.find(row=>row.actor.role_id===actor.role_id)!.actor,start_frame:0,duration_frames:current.shots[0]!.duration_frames,fps:current.output.fps,correlation_id:`correlation_${"r".repeat(26)}`,cues:rows.filter(row=>row.actor.role_id===actor.role_id).map(row=>({binding:row.binding,bytes:row.bytes,offset_samples:current.placements.find(placement=>placement.utterance_id===row.binding.utterance_id)!.offset_samples}))},signal))),oldTracks=await tracks(before,oldClock),newTracks=await tracks(after,newClock);
 expect(after[1]!.bytes).toEqual(before[1]!.bytes);expect(after[1]!.binding).toEqual(before[1]!.binding);
 expect(newClock.placements[1]!.offset_samples).toBeGreaterThan(oldClock.placements[1]!.offset_samples);
 for(const index of [0,1]){expect(newTracks[index]!.receipt.output_digest).not.toBe(oldTracks[index]!.receipt.output_digest);expect(newTracks[index]!.receipt.output_samples).toBe(newClock.shots[0]!.driving_samples);}
 const b=inspectDialogueWav(newTracks[1]!.bytes),position=newClock.placements[1]!.offset_samples;expect(b.pcm.slice(position,position+3200).every(sample=>sample===1800)).toBe(true);expect(b.pcm.slice(0,position).every(sample=>sample===0)).toBe(true);
});
it("keeps original dialogue and visual locks ahead of any repair reservation",async()=>{
 const {dramaProductionHostFixture}=await import("./drama-production-host-fixture.js"),{creationAdmissionIdentity,creationAdmissionAuthorization}=await import("@onepix/agent-contracts"),{productionDigest}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/files.js"),{json}=await import("../../../../packages/application/test/production-snapshot-fixture.js"),f=await dramaProductionHostFixture(),source=structuredClone(f.f.f.admission),input=shortDramaPipelineInputSchema.parse(f.input),signal=new AbortController().signal;
 if(source.document.work_kind!=="video"||input.screenplay.kind!=="inline")throw Error("fixture");const screenplay=input.screenplay.value;
 input.production_phase.regeneration=[{target:{kind:"utterance",id:"line_B"},selection:input.characters[1]!.voice!.selection},{target:{kind:"shot",id:"S3"},selection:input.video.selection}];source.source={kind:"approved_plan",plan_revision:0,bundle:{} as never,approval_id:"original_approval",approved_at:"2026-11-05T00:00:00Z"};source.budget={...source.budget,cost_policy:{kind:"unknown_allowed"}};source.document.audio_tracks=[{id:"dialogue_A",role:"dialogue",locked:true,clips:[]}];source.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};source.input_digest=productionDigest(source.request);source.identity_digest=productionDigest(creationAdmissionIdentity(source));
 const state=structuredClone(f.f.f.state);state.operations[0]!.status="succeeded";state.operations[0]!.authorization=creationAdmissionAuthorization(source);state.parent_allowance=creationAdmissionAuthorization(source).parent_allowance;
 const admission=structuredClone(source),reference={...json(screenplay),task_id:source.task_id},snapshot={...json({original:"snapshot"}),task_id:source.task_id};admission.task_id=`task_${"n".repeat(26)}`;admission.operation_id="locked_revision";if(admission.document.work_kind!=="video")throw Error("fixture");admission.document.production={schema_version:1,recipe:{id:"short-drama",version:"1.0.0"},snapshot};input.screenplay={kind:"retained",reference};input.characters[1]!.voice!.speed=1.1;admission.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};
 const owner=new NativeVoiceRevisions({...f.options,root:"/private/tmp/unused-lock-test",entry:()=>({originalAdmission:async()=>source,sessions:{get:async()=>state},dependencies:{tasks:{loadRun:async()=>({status:"completed"})}}}) as never,composition:()=>({sourceAuthority:{resolveProducerOwner:async()=>({parent:source})}}),evidence:{readProduction:async()=>({admission:source,output:{snapshot},inputs:{document:source.document,screenplay:{reference,value:screenplay}}})},series:{}} as never);
 await expect(owner.prepare(admission,signal)).rejects.toThrow("production_revision_dialogue_unlock_required");admission.document.audio_tracks[0]!.locked=false;admission.document.shots[2]!.locked.visual=true;
 await expect(owner.prepare(admission,signal)).rejects.toThrow("production_revision_visual_unlock_required");expect(state.production_repair_usage).toBeUndefined();expect(state.production_revision_attempts).toBeUndefined();
});
