import {expect,it} from "vitest";
import {authoredSceneText,videoCreationDocumentSchema,creationShotRecipeSchema} from "@onepix/domain";
import {shortDramaPipelineInputSchema} from "../src/creation/production-input.js";
import {buildDramaStoryboardDocument} from "../src/creation/drama-document.js";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {sealProductionSnapshot} from "../src/creation/production-snapshot.js";
import {productionFixture,snapshotFixture,digest,json} from "./production-snapshot-fixture.js";
import {productionAuthoringFixture} from "./production-authoring-fixture.js";
function fixture(){const f=productionFixture(),original=structuredClone(f.document);original.shots=[];original.timeline.clips=[];original.artifacts=[];original.audio_tracks=[];const input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());input.work={id:original.id,revision:original.revision,digest:digest(original)};return{...f,original,input};}
function authoredDraft(){const f=fixture();f.original.shots=f.document.shots.map(shot=>{const{selected_visual:_selected,...draft}=structuredClone(shot);return{...draft,candidates:[]};});return f;}

it("projects opening, ending and character copy into measured shot frame ranges independently of captions", async () => {
  const f = fixture();
  f.original.brief.title = "末班车来信";
  f.input.work.digest = digest(f.original);
  const input = shortDramaPipelineInputSchema.parse({
    ...f.input,
    presentation: {
      episode_number: 7,
      opening: { duration_frames: 45 },
      ending: { duration_frames: 36 },
      characters: [{ shot_id: "S2", role_id: "A", identity: "站务员", background: "守着最后一趟车", placement: "left", start_frame: 9, duration_frames: 60 }],
    },
  });
  const document = await buildDramaStoryboardDocument({ ...f, input, clock: f.clock.value });
  expect(authoredSceneText(document.shots[0]!)).toEqual([{
    role: "opening", content: "末班车来信\n第 7 集", start_frame: 0, duration_frames: 45,
    overlay: { id: "opening", kind: "opening", series_title: "末班车来信", episode_number: 7, start_frame: 0, duration_frames: 45 },
  }]);
  expect(authoredSceneText(document.shots[1]!)).toMatchObject([
    { role: "caption", utterance_id: "line_A", content: "你终于来了。", start_frame: 9, duration_frames: 72 },
    { role: "character", content: "A\n站务员\n守着最后一趟车", start_frame: 9, duration_frames: 60, overlay: { kind: "character", role_id: "A", placement: "left" } },
  ]);
  expect(authoredSceneText(document.shots[2]!).find(cue => cue.role === "ending")).toMatchObject({
    content: "末班车来信\n第 7 集", start_frame: 90, duration_frames: 36,
  });
  expect(document.brief.output).toEqual(f.clock.value.output);
});

it("clips an opening to its actual shot and accepts a standalone title without an episode number", async () => {
  const f = fixture();
  const input = shortDramaPipelineInputSchema.parse({
    ...f.input, presentation: { series_title: " 雨夜 ", opening: { duration_frames: 120 } },
  });
  const document = await buildDramaStoryboardDocument({ ...f, input, clock: f.clock.value });
  expect(authoredSceneText(document.shots[0]!)[0]).toMatchObject({
    role: "opening", content: "雨夜", start_frame: 0, duration_frames: 60,
  });
});

it("fits inherited titles and screenplay names into a single display line", async () => {
  const f = fixture();
  f.original.brief.title = ` 长夜\n${"雨".repeat(70)} `;
  f.input.work.digest = digest(f.original);
  const screenplay = structuredClone(f.screenplay);
  screenplay.value.roles[0]!.name = " 林雨\n站务员 ";
  const input = shortDramaPipelineInputSchema.parse({
    ...f.input,
    screenplay: { kind: "inline", value: screenplay.value },
    presentation: {
      opening: { duration_frames: 45 },
      characters: [{ shot_id: "S2", role_id: "A", placement: "left", start_frame: 9, duration_frames: 30 }],
    },
  });
  const document = await buildDramaStoryboardDocument({ ...f, input, screenplay, clock: f.clock.value });
  expect(authoredSceneText(document.shots[0]!)[0]?.content).toBe(`长夜 ${"雨".repeat(60)}…`);
  expect(authoredSceneText(document.shots[1]!).find(cue => cue.role === "character")?.content).toBe("林雨 站务员");
});

it("rejects an introduction attached to a shot that does not show the named character", () => {
  const f = fixture();
  const result = shortDramaPipelineInputSchema.safeParse({
    ...f.input,
    presentation: { characters: [{ shot_id: "S2", role_id: "B", placement: "right", start_frame: 0, duration_frames: 24 }] },
  });
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error.issues[0]).toMatchObject({ path: ["presentation", "characters", 0, "role_id"] });
});

it("rejects a character cue that extends beyond the measured auto-duration shot", async () => {
  const f = fixture();
  const input = shortDramaPipelineInputSchema.parse({
    ...f.input,
    presentation: { characters: [{ shot_id: "S2", role_id: "A", placement: "right", start_frame: 70, duration_frames: 30 }] },
  });
  await expect(buildDramaStoryboardDocument({ ...f, input, clock: f.clock.value })).rejects.toThrow("drama_character_overlay_timing");
});

it("retains edited and removed overlays when a completed drama reuses the original presentation request", async () => {
  const f = authoredDraft();
  f.original.production = { schema_version: 1, recipe: { id: "short-drama", version: "1.0.0" }, snapshot: json("completed") };
  f.original.shots[0]!.overlays = [{ id: "opening", kind: "opening", series_title: "雨夜修订版", start_frame: 0, duration_frames: 30 }];
  f.input.work.digest = digest(f.original);
  const input = shortDramaPipelineInputSchema.parse({
    ...f.input, presentation: { series_title: "原剧名", opening: { duration_frames: 45 }, ending: { duration_frames: 36 } },
  });
  const document = await buildDramaStoryboardDocument({ ...f, input, clock: f.clock.value });
  expect(authoredSceneText(document.shots[0]!)[0]).toMatchObject({ role: "opening", content: "雨夜修订版", duration_frames: 30 });
  expect(document.shots[2]!.overlays).toBeUndefined();
});

it("rejects episode title overlays occupying the same frames", async () => {
  const f = fixture();
  const document = await buildDramaStoryboardDocument({ ...f, clock: f.clock.value });
  const episode = { series_title: "雨夜", episode_number: 2, duration_frames: 35 };
  document.shots[0]!.overlays = [
    { id: "opening", kind: "opening", ...episode, start_frame: 0 },
    { id: "ending", kind: "ending", ...episode, start_frame: 25 },
  ];
  expect(videoCreationDocumentSchema.safeParse(document).success).toBe(false);
});

it("seals the original subtitle and spoken cue in the storyboard and composition inputs",async()=>{
 const f=fixture(),input={...f.input,dialogue_recovery:{schema_version:1,original_task_id:`task_${"r".repeat(26)}`,
  decisions:[{utterance_id:"line_A",kind:"reuse"},{utterance_id:"line_B",kind:"subtitle_only"}],padding:[]}};
 Object.assign(input.shots[2]!,{duration_policy:"explicit",duration_frames:126});
 const dialogue=[f.dialogue[0]!],clock=deriveDialogueClock({schema_version:1,output:f.input.output,lead_frames:9,tail_frames:9,
  shots:f.clock.value.shots.map(shot=>({shot_id:shot.shot_id,duration_frames:shot.duration_frames,
   utterance_ids:shot.utterance_ids,duration_policy:"explicit",...(shot.shot_id==="S3"?{subtitle_only_utterance_id:"line_B"}:{})})),dialogue});
 const document=await buildDramaStoryboardDocument({...f,input:shortDramaPipelineInputSchema.parse(input),dialogue,clock});
 expect(document.shots[2]!.dialogue_captions?.cues).toEqual([{utterance_id:"line_B",text:"我一直在这里。",text_source:"screenplay",
  timing_source:"clock",start_frame:0,duration_frames:126}]);
 expect(document.audio_tracks.flatMap(track=>track.clips.map(clip=>clip.dialogue_binding?.utterance_id))).toEqual(["line_A"]);
 const frozen=await sealProductionSnapshot({...await snapshotFixture(),document,dialogue,clock:{value:clock,reference:json(clock)}});
 expect(frozen.dialogue).toEqual(dialogue);
 expect(frozen.dependencies.some(dependency=>dependency.consumer==="speech_line_B")).toBe(false);
});
it.each([
 {caption:"闪身步！",source_duration:126,timing:{start_frame:40,duration_frames:55},expected:{start_frame:40,duration_frames:55}},
 {caption:"Authored text remains distinct from canonical dialogue",source_duration:100,timing:undefined,expected:{start_frame:0,duration_frames:100}},
 {caption:"",source_duration:126,timing:undefined,expected:{start_frame:0,duration_frames:126}},
])("projects a single-owner ordinary draft caption $caption into exclusive custom dialogue captions",async({caption,source_duration,timing,expected})=>{
 const f=authoredDraft(),shot=f.original.shots[2]!;shot.caption=caption;shot.duration_frames=source_duration;if(timing)shot.caption_timing=timing;f.input.work.digest=digest(f.original);
 const before=structuredClone(f.original),document=await buildDramaStoryboardDocument({...f,clock:f.clock.value});
 expect(videoCreationDocumentSchema.safeParse(document).success).toBe(true);expect(f.original).toEqual(before);expect(document.revision).toBe(before.revision+1);
 expect(document.shots[2]!.dialogue_captions?.cues).toEqual([{utterance_id:"line_B",text:caption,text_source:"custom",timing_source:"custom",...expected}]);
 expect(document.shots[2]).not.toHaveProperty("caption");expect(document.shots[2]).not.toHaveProperty("caption_timing");expect(document.shots[2]!.locked).toEqual(shot.locked);
});
it.each(["no dialogue owner","caption lock","independent recipe caption"])("rejects ordinary draft caption projection with %s",async reason=>{
 const f=authoredDraft(),shot=f.original.shots[reason==="no dialogue owner"?0:2]!;shot.caption="Keep authored words";
 if(reason==="caption lock")shot.locked.caption=true;
 if(reason==="independent recipe caption")shot.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)},parameters:{},caption:"Independent subtitle",layout:{id:"fixture",description:"Explicit caption",layers:["media","caption"],regions:{media:{x:0,y:0,width:1,height:1},caption:{x:0.1,y:0.7,width:0.8,height:0.2}}},overrides:{}});
 f.input.work.digest=digest(f.original);const before=structuredClone(f.original);await expect(buildDramaStoryboardDocument({...f,clock:f.clock.value})).rejects.toThrow("production_document_dialogue_caption_migration_conflict");expect(f.original).toEqual(before);
});
it.each([undefined,{start_frame:100,duration_frames:70}])("refuses to shorten an authored caption window beyond the measured shot: %j",async timing=>{
 const f=authoredDraft(),shot=f.original.shots[2]!;shot.caption="Keep the exact authored window";shot.duration_frames=200;if(timing)shot.caption_timing=timing;
 f.input.work.digest=digest(f.original);const before=structuredClone(f.original);await expect(buildDramaStoryboardDocument({...f,clock:f.clock.value})).rejects.toThrow("Dialogue captions must match ordered cues within the shot");expect(f.original).toEqual(before);
});
it.each(["required","optional"] as const)("uses real still storyboards as a provisional projection without changing original %s video motion",async motion=>{
 const f=fixture();f.original.shots=f.input.shots.map((shot,index)=>({id:shot.shot_id,intent:shot.action,duration_frames:f.clock.value.shots[index]!.duration_frames,candidates:[],visual_requirement:{motion,description:`Actual native motion for ${shot.shot_id}`},locked:{visual:false,duration:false,caption:false}}));f.input.work.digest=digest(f.original);const before=structuredClone(f.original);
 const document=await buildDramaStoryboardDocument({...f,clock:f.clock.value});expect(f.original).toEqual(before);for(const shot of document.shots){expect(shot.visual_motion?.kind).toBe("still");expect(shot.visual_requirement).toEqual(motion==="required"?undefined:before.shots.find(row=>row.id===shot.id)?.visual_requirement);expect(document.artifacts.find(row=>row.id===shot.selected_visual?.id)).not.toHaveProperty("placeholder");}
});
it("authors exact dialogue placements once, real board selections and the measured shared frame clock",async()=>{
 const f=fixture(),document=await buildDramaStoryboardDocument({...f,performances:f.performances,clock:f.clock.value});expect(document.id).toBe(f.original.id);expect(document.revision).toBe(f.original.revision+1);expect(document.brief.output.duration_frames).toBe(276);expect(document.shots.map(row=>row.duration_frames)).toEqual([60,90,126]);expect(document.shots.map(row=>row.dialogue_captions?.cues.map(cue=>cue.text))).toEqual([[],["你终于来了。"],["我一直在这里。"]]);expect(document.audio_tracks.map(row=>row.role)).toEqual(["dialogue","dialogue"]);expect(document.audio_tracks.flatMap(row=>row.clips).map(row=>row.start_frame)).toEqual([69,159]);expect(document.audio_tracks.flatMap(row=>row.clips).map(row=>row.dialogue_binding?.utterance_id)).toEqual(["line_A","line_B"]);expect(document.audio_tracks.flatMap(row=>row.clips)).toHaveLength(2);expect(document.shots.every(row=>row.visual_motion?.kind==="still")).toBe(true);
});
it("preserves immutable history and rejects a changed original work or locked visual",async()=>{
 const f=fixture();f.original.artifacts.push(f.document.artifacts[0]!);f.input.work.digest=digest(f.original);const document=await buildDramaStoryboardDocument({...f,clock:f.clock.value});expect(document.artifacts).toContainEqual(f.original.artifacts[0]);f.input.work.digest="f".repeat(64);await expect(buildDramaStoryboardDocument({...f,clock:f.clock.value})).rejects.toThrow("drama_document_original_work");
 const locked=fixture();locked.original=structuredClone(locked.document);locked.original.shots[0]!.locked.visual=true;locked.input.work.digest=digest(locked.original);locked.storyboards[0]!.media={...locked.storyboards[0]!.media,digest:"f".repeat(64)};await expect(buildDramaStoryboardDocument({...locked,clock:locked.clock.value})).rejects.toThrow();
});
it('retimes automatic dialogue captions after an authorized voice change',async()=>{
 const {deriveDialogueClock}=await import('../src/creation/dialogue-clock.js'),f=fixture();f.original=await buildDramaStoryboardDocument({...f,clock:f.clock.value});f.original.audio_tracks.forEach(track=>{track.locked=false;});f.input.work={id:f.original.id,revision:f.original.revision,digest:digest(f.original)};const dialogue=structuredClone(f.dialogue);dialogue[1]!.measurement.samples=160001;dialogue[1]!.canonical_audio={...dialogue[1]!.canonical_audio,digest:'e'.repeat(64)};dialogue[1]!.voice.speed=1.1;f.input.characters[1]!.voice!.speed=1.1;dialogue[1]!.character_binding_digest=digest(f.input.characters[1]);const clock=deriveDialogueClock({schema_version:1,output:f.input.output,lead_frames:f.input.lead_frames,tail_frames:f.input.tail_frames,shots:f.input.shots.map(row=>({shot_id:row.shot_id,duration_policy:row.duration_policy,duration_frames:row.duration_frames,utterance_ids:row.dialogue_cues.map(cue=>cue.utterance_id)})),dialogue}),result=await buildDramaStoryboardDocument({...f,dialogue,clock});expect(result.shots[2]!.dialogue_captions!.cues[0]!.text).toBe(f.original.shots[2]!.dialogue_captions!.cues[0]!.text);expect(result.shots[2]!.dialogue_captions!.cues[0]).toMatchObject({start_frame:9,duration_frames:101});
});
