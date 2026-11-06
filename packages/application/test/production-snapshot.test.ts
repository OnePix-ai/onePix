import {expect,it} from "vitest";
import {artifactRefSchema,productionReferenceProjectionSchema} from "@onepix/domain";
import {sealProductionSnapshot} from "../src/creation/production-snapshot.js";
import {diffProductionDependencies} from "../src/creation/production-dependencies.js";
import {validateProductionContinuityProjection} from "../src/creation/continuity-generation.js";
import {snapshotFixture,refreshProductionReferences,json,digest} from "./production-snapshot-fixture.js";
it("freezes_three_real_storyboards_and_exact_consumed_refs",async()=>{
 const input=await snapshotFixture(),snapshot=await sealProductionSnapshot(input);expect(snapshot.storyboards.map(row=>row.shot_id)).toEqual(["S1","S2","S3"]);expect(snapshot.references).toHaveLength(3);expect(snapshot.clock).toEqual(input.clock.reference);expect(snapshot.dialogue.map(row=>row.voice.voice_id)).toEqual(["A","B"]);expect(snapshot.dependencies.some(row=>row.consumer==="storyboard_S1"&&row.source_kind==="view")).toBe(true);
});

it("freezes explicit co-visible voiceover while preserving dialogue identity and exact modes",async()=>{
 const input=await snapshotFixture(),both=input.performances[0]!;
 for(const row of input.performances.slice(1)){row.visible_instance_ids=structuredClone(both.visible_instance_ids);row.views=structuredClone(both.views);row.start_states=structuredClone(both.start_states);row.end_states=structuredClone(both.end_states);}
 for(const node of input.capability_plan.value.nodes)node.requirement.reference_count=3;
 input.capability_plan.reference=json(input.capability_plan.value);await refreshProductionReferences(input);
 await expect(sealProductionSnapshot(input)).resolves.toMatchObject({schema_version:2});
 const snapshot=await sealProductionSnapshot({...input,dialogue_mode:"voiceover"});
 expect(snapshot).toMatchObject({dialogue_mode:"voiceover",dialogue:input.dialogue});
 expect(snapshot.performances.every(row=>row.visible_instance_ids.length===2)).toBe(true);
 const wrong=structuredClone(input);wrong.dialogue[0]!.character_binding_digest="f".repeat(64);
 await expect(sealProductionSnapshot({...wrong,dialogue_mode:"voiceover"})).rejects.toThrow("production_snapshot_dialogue_placement");
});
it.each(["placeholder","speaker","position","axis","held-item","clock","source-digest"])("blocks %s contradictions before any video dispatch",async mode=>{
 const input=await snapshotFixture();if(mode==="placeholder")Object.assign(input.document.artifacts[0]!,{placeholder:{schema_version:1,kind:"storyboard",phase_id:"ordinary_preview"}});
 if(mode==="speaker")input.performances[1]!.speaker_targets=[{slot:"left",instance_id:"person_B"}];
 if(mode==="position")input.performances[1]!.start_states[0]!.position.x=9;
 if(mode==="axis")input.performances[1]!.axis_id="opposite_axis";
 if(mode==="held-item")input.performances[1]!.start_states[0]!.held_instance_ids=["imaginary_cup"];
 if(mode==="clock")input.document.shots[1]!.duration_frames=89;
 if(mode==="source-digest")input.screenplay.reference.digest="b".repeat(64);
 await expect(sealProductionSnapshot(input)).rejects.toThrow();
});
it("only invalidates actual consumed fields, preserving appearance when voice or unused views change",async()=>{
 const input=await snapshotFixture(),before=await sealProductionSnapshot(input),after=structuredClone(before);after.characters[1]!.voice!.revision++;
 expect(diffProductionDependencies(before,after).affected_nodes).toEqual([]);
 const voice=after.dependencies.find(row=>row.consumer==="video_S3"&&row.source_kind==="voice")!;voice.digest="c".repeat(64);const impact=diffProductionDependencies(before,after);expect(impact.affected_nodes).toContain("video_S3");expect(impact.affected_nodes).toContain("composition");expect(impact.affected_nodes.some(id=>id.startsWith("asset_"))).toBe(false);
 const caption=structuredClone(before);caption.dependencies.find(row=>row.consumer==="composition"&&row.source_kind==="caption")!.digest="d".repeat(64);expect(diffProductionDependencies(before,caption).affected_nodes).toEqual(["composition"]);
});

it("retains two instances of the same appearance in a valid sealed scene",async()=>{
 const input=await snapshotFixture();input.instances[1]={...input.instances[0]!,instance_id:"person_B"};for(const performance of input.performances)for(const view of performance.views)if(view.instance_id==="person_B")view.view_id="A_front";await refreshProductionReferences(input);
 const snapshot=await sealProductionSnapshot(input);expect(snapshot.instances).toHaveLength(2);expect(snapshot.instances[0]!.definition).toEqual(snapshot.instances[1]!.definition);
});
it("camera edits affect actual storyboards and their videos while preserving retained asset preparation inputs",async()=>{
 const input=await snapshotFixture();input.consumptions.push({consumer:"asset_A_front",consumer_kind:"asset-view",source_kind:"style",source_id:"asset_art",digest:"a".repeat(64),fields:["art.medium"]} as never);const before=await sealProductionSnapshot(input);
 Object.assign(input.style.value,{camera:{schema_version:1,framing:"close-up",angle:"eye-level",focal_intent:"",motion:"push-in",strength:0.5,pacing:"slow",transition:"cut",applies_to:["image","video"],policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}});input.style.reference=json(input.style.value);await refreshProductionReferences(input);const after=await sealProductionSnapshot(input),impact=diffProductionDependencies(before,after);
 expect(impact.affected_nodes).toContain("storyboard_S1");expect(impact.affected_nodes).toContain("video_S1");expect(impact.affected_nodes).toContain("composition");expect(impact.affected_nodes).not.toContain("asset_A_front");
});
it("rejects a second editable continuity projection that differs from actual asset inputs",async()=>{
 const input=await snapshotFixture();input.document.continuity={schema_version:1,visual_pins:[{id:"unrelated_pin",kind:"reference",artifact:{id:"board_0",revision:0},locked:false}],voice_pins:[]};input.document.shots[0]!.continuity={visuals:[{pin_id:"unrelated_pin",role:"reference_image"}]};
 await expect(sealProductionSnapshot(input)).rejects.toThrow("production_continuity_projection_mismatch");
});

it("seals a verified winter appearance and permits the separate shared scene reference", async () => {
 const input = await snapshotFixture(), shot = input.document.shots[0]!, role = input.characters[0]!;
 const projection = productionReferenceProjectionSchema.parse(input.references[0]!.value);
 const binding = projection.bindings.find(row => row.instance_id === role.instance_id)!;
 const derived = projection.inputs[binding.input_index]!.artifact;
 const original = artifactRefSchema.parse({ ...derived, id: `art_${"e".repeat(26)}`, digest: "e".repeat(64) });
 input.document.artifacts.push({ id: "original_appearance", revision: 0, kind: "image", content: original, digest: original.digest, dependencies: [] });
 input.document.continuity = { schema_version: 1, visual_pins: [{ id: role.role_id, kind: "character", artifact: { id: "original_appearance", revision: 0 }, locked: true }], voice_pins: [] };
 shot.continuity = { visuals: [{ pin_id: role.role_id, role: "reference_image" }] };
 await expect(sealProductionSnapshot(input, [{ original, derived }])).resolves.toMatchObject({ references: expect.any(Array) });
 await expect(sealProductionSnapshot(input, [{ original, derived: projection.inputs.find(row => row.index !== binding.input_index)!.artifact }])).rejects.toThrow("production_continuity_projection_mismatch");
});

it("seals native prepared continuity without requiring a second editable copy of canonical references",async()=>{
 const input=await snapshotFixture();input.document.continuity={schema_version:1,requirements:[{id:"cast_A",kind:"character",shot_ids:["S1","S2"],invariants:"Preserve the prepared appearance of A",visual_inputs:[],preparation:{pipeline:"short-drama",subject_ids:["A"]}}],visual_pins:[],voice_pins:[]};
 const snapshot=await sealProductionSnapshot(input);expect(snapshot.characters).toEqual(input.characters);expect(snapshot.references).toEqual(input.references.map(row=>({shot_id:productionReferenceProjectionSchema.parse(row.value).shot_id,projection:row.reference})));expect(snapshot.dependencies.some(row=>row.consumer==="storyboard_S2"&&row.source_kind==="view")).toBe(true);expect(input.document.continuity.visual_pins).toEqual([]);
});

it("checks an explicit voice projection against the canonical speaking character",async()=>{
 const input=await snapshotFixture(),voice=input.characters[0]!.voice!;input.document.continuity={schema_version:1,visual_pins:[],voice_pins:[{id:"voice_A",selection:voice.selection,voice_id:voice.voice_id,speed:voice.speed,locked:true}]};input.document.shots[1]!.continuity={visuals:[],voice_pin_id:"voice_A"};
 await sealProductionSnapshot(input);input.document.continuity.voice_pins[0]!.voice_id="B";await expect(sealProductionSnapshot(input)).rejects.toThrow("production_continuity_projection_mismatch");
});

it.each(["missing-pin","partial-inputs","wrong-role","missing-projection","missing-voice","wrong-speaker"])("rejects an explicit %s continuity projection",async mode=>{
 const input=await snapshotFixture(),shot=input.document.shots[0]!,projection=productionReferenceProjectionSchema.parse(input.references[0]!.value);input.document.continuity={schema_version:1,visual_pins:projection.inputs.map((row,index)=>{const ref={id:`native_reference_${index}`,revision:0};input.document.artifacts.push({...ref,kind:"image",content:row.artifact,digest:row.artifact.digest,dependencies:[]});return{id:`native_pin_${index}`,kind:"reference" as const,artifact:ref,locked:true};}),voice_pins:[]};shot.continuity={visuals:input.document.continuity.visual_pins.map(pin=>({pin_id:pin.id,role:"reference_image" as const}))};
 if(mode==="missing-pin")shot.continuity.visuals[0]!.pin_id="missing";if(mode==="partial-inputs")shot.continuity.visuals.pop();if(mode==="wrong-role")shot.continuity.visuals[0]!.role="first_frame";if(mode==="missing-voice")shot.continuity.voice_pin_id="missing";if(mode==="wrong-speaker"){const voice=input.characters[0]!.voice!;input.document.continuity.voice_pins.push({id:"voice_A",selection:voice.selection,voice_id:voice.voice_id,speed:voice.speed,locked:true});shot.continuity.voice_pin_id="voice_A";}
 expect(()=>validateProductionContinuityProjection(input.document,mode==="missing-projection"?[]:input.references.map(row=>productionReferenceProjectionSchema.parse(row.value)),input.performances,input.characters,input.screenplay.value)).toThrow("production_continuity_projection_mismatch");
});

it("propagates a proposed asset request change through all dependent storyboards and clips before paid repair",async()=>{
 const {productionAssetViewNodeId}=await import("../src/creation/production-references.js"),input=await snapshotFixture(),row=input.packages[0]!,view=row.package.view_set.views[0]!;view.origin={kind:"generation",operation_id:"prepare",call_id:"call_A",request_digest:"e".repeat(64),evidence:json({generated:"A_front"})};row.reference=json(row.package);input.instances[0]!.view_set.digest=digest(row.package.view_set);const node=await productionAssetViewNodeId(row.package.scope,row.package.asset_id,view.angle,view.custom_angle);input.consumptions.push({consumer:node,consumer_kind:"asset-view",source_kind:"style",source_id:"asset_art",digest:"a".repeat(64),fields:["art.medium"]} as never);await refreshProductionReferences(input);
 const before=await sealProductionSnapshot(input),after=structuredClone(before);after.dependencies.find(item=>item.consumer===node)!.digest="b".repeat(64);const impact=diffProductionDependencies(before,after);
 expect(impact.affected_nodes).toEqual(expect.arrayContaining([node,"storyboard_S1","storyboard_S2","video_S1","video_S2","composition"]));expect(impact.paid_media_nodes).toHaveLength(5);expect(impact.affected_nodes).not.toContain("video_S3");
});

it("freezes per-shot style inputs instead of silently replacing a selected shot camera with the task default",async()=>{
 const {compileProductionReferences}=await import("../src/creation/production-references.js"),input=await snapshotFixture(),value={...input.style.value,camera:{schema_version:1 as const,framing:"close-up",angle:"low",focal_intent:"shallow",motion:"push-in",strength:0.8,pacing:"slow",transition:"cut",applies_to:["image" as const,"video" as const],policy:{importance:"preferred" as const,mechanisms:["prompt-guidance" as const]}}},shot_styles=[{shot_id:"S2",reference:json(value),value}],performance=input.performances[1]!,projection=await compileProductionReferences({schema_version:1,task_id:input.task_id,performance,layout:input.layouts[0],instances:input.instances,characters:input.characters,packages:input.packages,capability:input.capability_plan.value.nodes[1],style:value});input.references[1]={reference:json(projection),value:projection};const snapshot=await sealProductionSnapshot({...input,shot_styles});expect(snapshot).toHaveProperty("shot_styles",[{shot_id:"S2",reference:shot_styles[0]!.reference}]);expect(snapshot.dependencies.find(row=>row.consumer==="storyboard_S2"&&row.source_kind==="style")?.digest).toBe(digest(projection.style_consumed));await expect(sealProductionSnapshot({...input,shot_styles:[{...shot_styles[0],reference:input.style.reference}]})).rejects.toThrow("production_snapshot_resource_changed");
});

it("invalidates only actual video consumers when camera guidance applies to video without changing formal storyboards",async()=>{
 const input=await snapshotFixture(),before=await sealProductionSnapshot(input);Object.assign(input.style.value,{camera:{schema_version:1,framing:"close-up",angle:"eye-level",focal_intent:"",motion:"push-in",strength:0.5,pacing:"slow",transition:"cut",applies_to:["video"],policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}});input.style.reference=json(input.style.value);await refreshProductionReferences(input);const after=await sealProductionSnapshot(input),impact=diffProductionDependencies(before,after);expect(impact.affected_nodes).toEqual(["composition","video_S1","video_S2","video_S3"]);expect(impact.paid_media_nodes).toEqual(["video_S1","video_S2","video_S3"]);
});

it.each(["missing","duplicated","shifted","wrong-binding"])("rejects %s canonical dialogue placement in the actual frozen work",async mode=>{
 const input=await snapshotFixture();input.document.audio_tracks=[];input.document.artifacts=input.document.artifacts.filter(row=>row.kind!=="audio");for(const placement of input.clock.value.placements){const binding=input.dialogue.find(row=>row.utterance_id===placement.utterance_id)!,line=input.screenplay.value.scenes.flatMap(scene=>scene.utterances).find(row=>row.utterance_id===placement.utterance_id)!,ref={id:`speech_${line.utterance_id}`,revision:0};input.document.artifacts.push({...ref,kind:"audio",content:binding.canonical_audio,digest:binding.canonical_audio.digest,dependencies:[]});input.document.audio_tracks.push({id:`dialogue_${line.role_id}`,role:"dialogue",locked:true,clips:[{id:`clip_${line.utterance_id}`,artifact:ref,start_frame:placement.start_frame,duration_frames:placement.duration_frames,source_in_frame:0,gain:1,dialogue_binding:{schema_version:1,utterance_id:line.utterance_id,role_id:line.role_id,binding_digest:digest(binding)}}]});}
 if(mode==="missing")input.document.audio_tracks=[];if(mode==="duplicated"){const copy=structuredClone(input.document.audio_tracks[0]!);copy.id="duplicate";copy.clips[0]!.id="duplicate_clip";input.document.audio_tracks.push(copy);}if(mode==="shifted")input.document.audio_tracks[0]!.clips[0]!.start_frame++;if(mode==="wrong-binding")input.document.audio_tracks[0]!.clips[0]!.dialogue_binding!.role_id="B";await expect(sealProductionSnapshot(input)).rejects.toThrow("production_snapshot_dialogue_placement");
});

it("seals V2 and freezes every cue's canonical role voice rather than a first speaker",async()=>{
 const input=await snapshotFixture(),snapshot=await sealProductionSnapshot(input);expect(snapshot.schema_version).toBe(2);
 expect(snapshot.dependencies.filter(row=>row.consumer==="speech_line_B"&&row.source_kind==="voice").map(row=>row.source_id)).toEqual(["B"]);
 expect(snapshot.dependencies.find(row=>row.consumer==="video_S3"&&row.source_kind==="clock")?.digest).toBe(digest({schema_version:input.clock.value.schema_version,policy_version:input.clock.value.policy_version,fps:input.clock.value.output.fps,lead_frames:input.clock.value.lead_frames,tail_frames:input.clock.value.tail_frames,shot:input.clock.value.shots[2],placements:input.clock.value.placements.filter(row=>row.shot_id==="S3")}));
});
it("rejects a second canonical audio binding relabeled after its editable clip was updated",async()=>{
 const input=await snapshotFixture(),binding=input.dialogue[1]!;binding.utterance_digest="d".repeat(64);for(const track of input.document.audio_tracks)for(const clip of track.clips)if(clip.dialogue_binding?.utterance_id===binding.utterance_id)clip.dialogue_binding.binding_digest=digest(binding);
 await expect(sealProductionSnapshot(input)).rejects.toThrow("shot_dialogue_measured_binding_mismatch");
});
it("rejects ambiguous single voice pins for a shot with two canonical speaking roles",async()=>{
 const input=await snapshotFixture(),performance=input.performances[0]!,voice=input.characters[0]!.voice!;performance.dialogue_cues=[{utterance_id:"line_A",delivery:"on_screen"},{utterance_id:"line_B",delivery:"on_screen"}];performance.speaker_targets=[{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}];
 input.document.continuity={schema_version:1,visual_pins:[],voice_pins:[{id:"only_A",selection:voice.selection,voice_id:voice.voice_id,speed:voice.speed,locked:true}]};input.document.shots[0]!.continuity={visuals:[],voice_pin_id:"only_A"};
 const {validateProductionContinuityProjection}=await import("../src/creation/continuity-generation.js");
 expect(()=>validateProductionContinuityProjection(input.document,[],input.performances,input.characters,input.screenplay.value)).toThrow("production_continuity_voice_pin_ambiguous");
});

it("seals A/B/A with the same role on and off screen and authenticates the second cue after clip edits",async()=>{
 const {deriveDialogueClock}=await import("../src/creation/dialogue-clock.js"),input=await snapshotFixture(),first=input.screenplay.value.scenes[0]!.utterances[0]!,third={...first,utterance_id:"line_A_again"};input.screenplay.value.scenes[0]!.utterances.push(third);input.screenplay.reference=json(input.screenplay.value);
 input.dialogue.push({...structuredClone(input.dialogue[0]!),utterance_id:third.utterance_id,utterance_digest:digest(third)});
 const main=input.performances[1]!;for(const field of ["visible_instance_ids","views","start_states","end_states"] as const)(main[field] as unknown)=structuredClone(input.performances[0]![field]);main.dialogue_cues=[{utterance_id:"line_A",delivery:"on_screen"},{utterance_id:"line_B",delivery:"on_screen"},{utterance_id:third.utterance_id,delivery:"off_screen"}];main.speaker_targets=[{slot:"left",instance_id:"person_A"},{slot:"right",instance_id:"person_B"}];input.performances[2]!.dialogue_cues=[];input.performances[2]!.speaker_targets=[];
 const clock=deriveDialogueClock({schema_version:1,output:input.clock.value.output,lead_frames:9,tail_frames:9,shots:input.performances.map((performance,index)=>({shot_id:performance.shot_id,duration_policy:"explicit",duration_frames:index===1?300:60,utterance_ids:performance.dialogue_cues.map(cue=>cue.utterance_id)})),dialogue:input.dialogue});input.clock={reference:json(clock),value:clock};input.document.brief.output=clock.output;
 for(const [index,shot]of input.document.shots.entries()){shot.duration_frames=clock.shots[index]!.duration_frames;Object.assign(input.document.timeline.clips[index]!,{start_frame:clock.shots[index]!.start_frame,duration_frames:shot.duration_frames});}
 input.document.audio_tracks=[];for(const placement of clock.placements){const binding=input.dialogue.find(row=>row.utterance_id===placement.utterance_id)!,line=input.screenplay.value.scenes[0]!.utterances.find(row=>row.utterance_id===placement.utterance_id)!,ref={id:`canonical_${placement.utterance_id}`,revision:0};if(!input.document.artifacts.some(row=>row.id===ref.id))input.document.artifacts.push({...ref,kind:"audio",content:binding.canonical_audio,digest:binding.canonical_audio.digest,dependencies:[]});input.document.audio_tracks.push({id:`dialogue_${line.utterance_id}`,role:"dialogue",locked:true,clips:[{id:`audio_${line.utterance_id}`,artifact:ref,start_frame:placement.start_frame,duration_frames:placement.duration_frames,source_in_frame:0,gain:1,sample_timing:{sample_rate:48000,start_sample:placement.start_sample,duration_samples:placement.duration_samples,source_in_sample:0},dialogue_binding:{schema_version:1,utterance_id:line.utterance_id,role_id:line.role_id,binding_digest:digest(binding)}}]});}
 input.capability_plan.value.nodes[1]!.requirement.reference_count=3;input.capability_plan.reference=json(input.capability_plan.value);await refreshProductionReferences(input);
 const snapshot=await sealProductionSnapshot(input);expect(snapshot.dependencies.filter(row=>row.consumer.startsWith("speech_")&&row.source_kind==="voice").map(row=>[row.consumer,row.source_id])).toEqual([["speech_line_A","A"],["speech_line_B","B"],["speech_line_A_again","A"]]);expect(snapshot.dependencies.filter(row=>row.consumer==="video_S2"&&row.source_kind==="utterance")).toHaveLength(3);
 const wrong=structuredClone(input);wrong.dialogue[1]!.voice.voice_id="A";for(const track of wrong.document.audio_tracks)for(const clip of track.clips)if(clip.dialogue_binding?.utterance_id==="line_B")clip.dialogue_binding.binding_digest=digest(wrong.dialogue[1]);await expect(sealProductionSnapshot(wrong)).rejects.toThrow("shot_dialogue_measured_binding_mismatch");
});

it("invalidates only the final shot when its final canonical audio changes at the same sample length",async()=>{
 const input=await snapshotFixture(),before=await sealProductionSnapshot(input),binding=input.dialogue.find(row=>row.utterance_id==="line_B")!,old=binding.canonical_audio;binding.canonical_audio={...old,digest:"e".repeat(64)};binding.generation_receipt=json({generation:"replacement-line-B"});
 for(const placement of input.clock.value.placements)if(placement.utterance_id===binding.utterance_id)placement.canonical_audio=binding.canonical_audio;input.clock.reference=json(input.clock.value);
 for(const artifact of input.document.artifacts)if(artifact.kind==="audio"&&artifact.content.id===old.id){artifact.content=binding.canonical_audio;artifact.digest=binding.canonical_audio.digest;}for(const track of input.document.audio_tracks)for(const clip of track.clips)if(clip.dialogue_binding?.utterance_id===binding.utterance_id)clip.dialogue_binding.binding_digest=digest(binding);
 const after=await sealProductionSnapshot(input),impact=diffProductionDependencies(before,after);expect(after.clock).not.toEqual(before.clock);expect(impact.affected_nodes).toEqual(["composition","video_S3"]);expect(impact.paid_media_nodes).toEqual(["video_S3"]);for(const shot of ["S1","S2"])expect(after.dependencies.find(row=>row.consumer===`video_${shot}`&&row.source_kind==="clock")).toEqual(before.dependencies.find(row=>row.consumer===`video_${shot}`&&row.source_kind==="clock"));
});
