import { describe, expect, it } from "vitest";
import * as media from "../src/index.js";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { applyCreationEdit, templateBundleRefSchema } from "@onepix/domain";

function input() {
  const document = creationFixture();
  document.brief.title = "";
  document.brief.output.width = 160; document.brief.output.height = 90;
  document.brief.output.duration_frames = 60;
  document.shots.forEach(shot => { shot.duration_frames = 20; });
  document.timeline.clips.forEach((clip, i) => { clip.start_frame = i * 20; clip.duration_frames = 20; });
  const task_id = "task_01k00000000000000000000000";
  const sources = document.artifacts.map((artifact, i) => ({
    original: { id: artifact.id, revision: artifact.revision, digest: artifact.digest },
    artifact: { schema_version: 1, id: `art_${String(i).padStart(26, "0")}`, task_id, kind: artifact.kind, digest: artifact.digest },
    evidence: i < 2 ? { kind: "image", width: 160, height: 90, orientation: 1, pixel_digest: "a".repeat(64) } : {
      kind: "video", width: 160, height: 90,
      time_base: { numerator: 1, denominator: 30 },
      frames: Array.from({ length: 30 }, (_, n) => ({ pts: String(n), duration: "1" })),
    },
  }));
  return { document, sources, output: { schema_version: 1, id: `art_${"z".repeat(26)}`, kind: "video", task_id } };
}

describe("composition planning", () => {
  it("requires the exact measured, timed character introduction alongside a shot", () => {
    const raw = input();
    const shot = raw.document.shots[0]!;
    const overlay = { id: "intro-lin", kind: "character", role_id: "lin", name: "林雨", identity: "向导", placement: "right", start_frame: 2, duration_frames: 12 };
    Object.assign(shot, { overlays: [overlay] });
    const style = { kind: "style", id: "drama", revision: 1, scope: { kind: "global" }, digest: "3".repeat(64) } as const;
    raw.document.resource_bindings.push({ ref: style });
    const raster = { kind: "raster", id: "character_intro", revision: 0, start_frame: 2, duration_frames: 12, coordinate_space: "scene",
      artifact: { schema_version: 1, id: `art_${"r".repeat(26)}`, task_id: raw.output.task_id, kind: "image", digest: "4".repeat(64) },
      text: { measurement_ref: { schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: raw.output.task_id, digest: "5".repeat(64) }, measurement: {
        schema_version: 2, id: "measured-intro-lin", revision: 0, renderer_id: "renderer", renderer_version: "1",
        work: { id: raw.document.id, revision: raw.document.revision }, shot_id: shot.id, role: "character", overlay_id: overlay.id,
        content: "林雨\n向导", style, font_digests: ["6".repeat(64)], width: 160, height: 90,
        bounds: [{ x: 130, y: 18, width: 12, height: 30 }], safe_area: { x: 108, y: 8, width: 48, height: 57 }, raster_digest: "4".repeat(64),
      } },
    };
    const scenes = raw.document.shots.map(value => ({ shot_id: value.id, background: "#000000", media: { rect: { x: 0, y: 0, width: 160, height: 90 }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }, ...(value.id === shot.id ? [raster] : [])] }));
    expect(media.planComposition({ ...raw, scenes }).scenes[0]?.layers[1]).toMatchObject({ id: "character_intro", start_frame: 2, duration_frames: 12 });
    raster.text.measurement.overlay_id = "another-cue";
    expect(() => media.planComposition({ ...raw, scenes })).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
    raster.text.measurement.overlay_id = overlay.id;
    raster.start_frame++;
    expect(() => media.planComposition({ ...raw, scenes })).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
    scenes[0]!.layers.pop();
    expect(() => media.planComposition({ ...raw, scenes })).toThrow(expect.objectContaining({ code: "TEXT_EVIDENCE" }));
  });

  it("compiles an immutable exact-frame silent job without changing source identities", () => {
    const raw = input(); const before = structuredClone(raw);
    const job = media.planComposition(raw);
    expect(job.kind).toBe("composition");
    expect(job.output_spec).toMatchObject({ width: 160, height: 90, duration_frames: 60, fps: { numerator: 30, denominator: 1 } });
    expect(job.audio).toEqual([]);
    expect(job.clips.map(clip => [clip.id, clip.start_frame, clip.duration_frames])).toEqual([["clip_1", 0, 20], ["clip_2", 20, 20], ["clip_3", 40, 20]]);
    expect(job.sources[2]!.original).toEqual(raw.sources[2]!.original);
    expect(Object.isFrozen(job.clips[0])).toBe(true);
    expect(raw).toEqual(before);
  });

  it("rejects a local trim gap and names the surrounding clips", () => {
    const raw = input(); raw.document.timeline.clips[0]!.duration_frames = 19; raw.document.shots[0]!.duration_frames = 19;
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "GAP", affected_ids: ["clip_1", "clip_2"] }));
  });

  it("requires real incoming video handles for an odd transition", () => {
    const raw = input(); raw.document.timeline.transitions = [{ id: "fade", kind: "crossfade", left_clip_id: "clip_2", right_clip_id: "clip_3", duration_frames: 5 }];
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "SOURCE_RANGE", affected_ids: ["clip_3"] }));
    raw.document.timeline.clips[2]!.source_in_frame = 2;
    const job = media.planComposition(raw);
    expect(job.clips[2]).toMatchObject({ before_frames: 2, after_frames: 0, source_in_frame: 2 });
    expect(job.transitions[0]).toMatchObject({ start_frame: 38, end_frame: 43 });
  });

  it("rejects capacity overflow without shortening the requested clock", () => {
    const raw = input();
    raw.document.timeline.clips = raw.document.timeline.clips.slice(0, 1);
    raw.document.shots = raw.document.shots.slice(0, 1);
    raw.document.shots[0]!.duration_frames = 18001;
    raw.document.timeline.clips[0]!.duration_frames = 18001;
    raw.document.brief.output.duration_frames = 18001;
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "LIMIT" }));
    expect(raw.document.brief.output.duration_frames).toBe(18001);
  });

  it("enforces the frame limit on the delivered cadence", () => {
    const raw = input();
    const document = { ...raw.document, delivery_fps: { numerator: 120, denominator: 1 } };
    document.timeline.clips = document.timeline.clips.slice(0, 1);
    document.shots = document.shots.slice(0, 1);
    document.shots[0]!.duration_frames = 4500;
    document.timeline.clips[0]!.duration_frames = 4500;
    document.brief.output.duration_frames = 4500;
    expect(media.planComposition({ ...raw, document }).output_spec.duration_frames).toBe(4500);
    document.shots[0]!.duration_frames++;
    document.timeline.clips[0]!.duration_frames++;
    document.brief.output.duration_frames++;
    expect(() => media.planComposition({ ...raw, document })).toThrow(expect.objectContaining({ code: "LIMIT", message: expect.stringContaining("Delivery frame rate") }));
  });

  it("bounds envelope compilation before building filter expressions", () => {
    const raw = input(); raw.document.brief.output.duration_frames = 128;
    raw.document.audio_tracks = [{ id: "dense_audio", role: "source", locked: false, clips: [{ id: "dense_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 128, source_in_frame: 0, gain: 1, gain_envelope: Array.from({ length: 65 }, (_, frame) => ({ frame, gain: 1 })) }] }];
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "LIMIT", affected_ids: ["dense_clip"] }));
  });

  it("rejects a selected video identity backed by image evidence", () => {
    const raw = input(); raw.sources[2]!.evidence = { kind: "image", width: 160, height: 90, orientation: 1, pixel_digest: "a".repeat(64) };
    expect(() => media.planComposition(raw)).toThrow(expect.objectContaining({ code: "SOURCE_TIMING", affected_ids: ["clip_3", "local_video"] }));
  });
});

function wholeNarrationInput(): media.CompositionPlanInput {
 const original=media.planComposition(input());
 const raw: media.CompositionPlanInput={document:structuredClone(original.document),sources:structuredClone(original.sources),output:{...original.output}},digest="d".repeat(64);
 const artifact={schema_version:1 as const,id:`art_${"n".repeat(26)}`,task_id:raw.output.task_id,kind:"audio" as const,digest};
 raw.document.artifacts.push({id:"narration_source",revision:0,kind:"audio",digest,content:artifact,dependencies:[]});
 raw.sources.push({original:{id:"narration_source",revision:0,digest},artifact,evidence:{kind:"audio",audio:{samples:84000,sample_rate:48000,channels:2}}});
 raw.document.audio_tracks=[{id:"voice",role:"narration",locked:true,clips:[{id:"whole_voice",artifact:{id:"narration_source",revision:0},start_frame:0,duration_frames:53,source_in_frame:0,gain:1,narration_binding:{schema_version:1,shot_id:raw.document.shots[0]!.id,parts:["Original voice."]}}]}];
 return raw;
}
it.each([{fps:{numerator:30,denominator:1},start:0},{fps:{numerator:30000,denominator:1001},start:3}])("consumes every whole narration sample and pads only its terminal partial frame: %j",({fps,start})=>{
 const raw=wholeNarrationInput();raw.document.brief.output.fps=fps;raw.document.audio_tracks[0]!.clips[0]!.start_frame=start;
 const job=media.planComposition(raw),audio=job.audio[0]!;
 expect(audio.source_samples).toBe(84000);expect(audio.source_start_sample).toBe(0);
 expect(audio.terminal_adjustment_samples).toBeGreaterThanOrEqual(0);
 expect(audio.terminal_adjustment_samples).toBeLessThanOrEqual(Math.ceil(48000*fps.denominator/fps.numerator));
 expect(audio.duration_samples).toBe(84000+audio.terminal_adjustment_samples);
});
it("keeps strict finite source rejection outside an exact whole bound narration clip",()=>{
 for(const change of ["role","binding","source_in","duration"]){
  const raw=wholeNarrationInput(),track=raw.document.audio_tracks[0]!,clip=track.clips[0]!;
  if(change==="role"){track.role="music";Reflect.deleteProperty(clip,"narration_binding");}
  if(change==="binding")Reflect.deleteProperty(clip,"narration_binding");
  if(change==="source_in")clip.source_in_frame=1;
  if(change==="duration")clip.duration_frames=54;
  expect(()=>media.planComposition(raw)).toThrow();
 }
});

it("keeps every canonical dialogue sample once and pads only the last fractional frame",()=>{
 const raw=wholeNarrationInput(),track=raw.document.audio_tracks[0]!,clip=track.clips[0]!;track.role="dialogue" as never;Reflect.deleteProperty(clip,"narration_binding");Object.assign(clip,{dialogue_binding:{schema_version:1,utterance_id:"line_A",role_id:"A",binding_digest:"b".repeat(64)}});
 const job=media.planComposition(raw);expect(job.audio).toHaveLength(1);expect(job.audio[0]!.source_samples).toBe(84000);expect(job.audio[0]!.source_start_sample).toBe(0);expect(job.audio[0]!.terminal_adjustment_samples).toBe(800);
});

function captionRecipe(title?:string) {
 return {schema_version:1 as const,policy:"caption-recipe-v1" as const,
  bundle:templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)}),parameters:{...(title===undefined?{}:{title}),text:""},
  ...(title===undefined?{}:{title}),caption:"",
  layout:{id:"video-caption",description:"Verified caption recipe fixture",layers:["media" as const],regions:{media:{x:0,y:0,width:1,height:1}}},overrides:{}};
}
it("keeps a metadata title without demanding a raster when the first shot explicitly suppresses its visible recipe title",()=>{
 const raw=input();raw.document.brief.title="Work metadata title";
 raw.document.shots.forEach(shot=>{shot.recipe=captionRecipe("");shot.locked.caption=true;delete shot.caption;delete shot.caption_timing;});
 const before=structuredClone(raw),job=media.planComposition(raw);
 expect(job.document.brief.title).toBe("Work metadata title");
 expect(job.scenes.every(scene=>scene.layers.every(layer=>layer.kind==="media"))).toBe(true);
 expect(job.document.shots.every(shot=>shot.recipe?.title===""&&shot.caption===undefined&&shot.locked.caption)).toBe(true);
 expect(raw).toEqual(before);
});
it.each(["Visible recipe title"])("still requires measured title evidence when the first recipe title is %j",title=>{
 const raw=input();raw.document.brief.title="Work metadata title";
 raw.document.shots[0]!.recipe=captionRecipe(title);
 expect(()=>media.planComposition(raw)).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
});
it("still requires each later shot's explicit visible recipe title when the first title is suppressed",()=>{
 const raw=input();raw.document.brief.title="Work metadata title";
 raw.document.shots[0]!.recipe=captionRecipe("");raw.document.shots[1]!.recipe=captionRecipe("Visible second-shot title");
 expect(()=>media.planComposition(raw)).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE",affected_ids:[raw.document.shots[1]!.id]}));
});

it("keeps a generated metadata title out of every shot without explicit visible presentation",()=>{
 const raw=input();raw.document.brief.title="Pip与Posy公园拍球";const original=structuredClone(raw);
 const job=media.planComposition(raw);expect(job.document.brief.title).toBe(raw.document.brief.title);expect(job.scenes.every(scene=>scene.layers.every(layer=>layer.kind==="media"))).toBe(true);expect(raw).toEqual(original);
});

it("keeps omitted recipe title metadata-only and replays old title policy only through the host option",()=>{
 const raw=input();raw.document.brief.title="Work metadata title";raw.document.shots[0]!.recipe=captionRecipe();
 expect(media.planComposition(raw).scenes.every(scene=>scene.layers.every(layer=>layer.kind==="media"))).toBe(true);
 expect(()=>media.planComposition(raw,{historicalTitleFallback:true})).toThrow(expect.objectContaining({code:"TEXT_EVIDENCE"}));
});

it("uses exact dialogue sample placement without adding frame-rounded silence",()=>{
 const raw=wholeNarrationInput(),track=raw.document.audio_tracks[0]!,clip=track.clips[0]!;
 track.role="dialogue";Reflect.deleteProperty(clip,"narration_binding");
 Object.assign(clip,{start_frame:1,duration_frames:53,dialogue_binding:{schema_version:1,utterance_id:"line_A",role_id:"A",binding_digest:"b".repeat(64)},sample_timing:{sample_rate:48000,start_sample:1601,duration_samples:84000,source_in_sample:0}});
 const job=media.planComposition(raw);
 expect(job.audio[0]).toMatchObject({start_sample:1601,duration_samples:84000,source_start_sample:0,source_samples:84000,terminal_adjustment_samples:0});
});
it("rejects exact sample timing that disagrees with its visible frame coverage or finite source",()=>{
 for(const change of ['start','duration','source']){
  const raw=wholeNarrationInput(),clip=raw.document.audio_tracks[0]!.clips[0]!;
  const timing={sample_rate:48000,start_sample:0,duration_samples:84000,source_in_sample:0};
  if(change==='start')timing.start_sample=2000;
  if(change==='duration')timing.duration_samples=90000;
  if(change==='source')timing.source_in_sample=1;
  Object.assign(clip,{sample_timing:timing});expect(()=>media.planComposition(raw)).toThrow();
 }
});

it("accepts exact canonical audio ending at a rounded fractional frame boundary",()=>{
 const raw=wholeNarrationInput(),track=raw.document.audio_tracks[0]!,clip=track.clips[0]!;raw.document.brief.output.fps={numerator:30000,denominator:1001};track.role="dialogue";delete clip.narration_binding;
 Object.assign(clip,{start_frame:1,duration_frames:5,dialogue_binding:{schema_version:1,utterance_id:"A",role_id:"A",binding_digest:"b".repeat(64)},sample_timing:{sample_rate:48000,start_sample:1602,duration_samples:8008,source_in_sample:0}});
 const source=raw.sources.at(-1)!;if(source.evidence.kind!=="audio")throw Error("Expected audio");source.evidence.audio.samples=8008;
 expect(media.planComposition(raw).audio[0]).toMatchObject({start_sample:1602,duration_samples:8008});
});

it("allows a thumbnail of the last authored frame of a long master, through both host and kernel", async () => {
  const {compositionThumbnailPolicySchema} = await import("@onepix/application");
  const raw = input();
  const policy = {output:{...raw.output,kind:"image"},frame:5579,width:160,height:90,fit:"contain"};
  expect(compositionThumbnailPolicySchema.safeParse(policy).success).toBe(true);
  const job={...policy,kind:"compositionThumbnail",operation:"extract_verified_frame",parent_frames:5580,
    video:{...raw.output,id:`art_${"v".repeat(26)}`,digest:"a".repeat(64)}};
  expect(media.mediaJobSchema.safeParse(job).success).toBe(true);
  expect(media.mediaJobSchema.safeParse({...job,frame:5580}).success).toBe(false);
});

it("places a source audio cut on the exact sample clock and still checks both handles", () => {
  const raw=input();
  Object.assign(raw.sources[2]!.evidence,{audio:{samples:40_000,sample_rate:48_000,channels:2}});
  raw.document.audio_tracks=[{id:"sync",role:"source",locked:false,clips:[
    {id:"a",artifact:{id:"local_video",revision:0},start_frame:20,source_in_frame:0,duration_frames:20,gain:1},
    {id:"b",artifact:{id:"local_video",revision:0},start_frame:40,source_in_frame:5,duration_frames:20,gain:1},
  ]}];
  const plan=(delta_frames:number)=>media.planComposition({...raw,document:applyCreationEdit(raw.document,{
    type:"roll_audio_cut",expected_revision:0,track_id:"sync",left_clip_id:"a",right_clip_id:"b",delta_frames,
  })});
  expect(plan(-4).audio).toMatchObject([
    {start_sample:32_000,duration_samples:25_600,source_start_sample:0},
    {start_sample:57_600,duration_samples:38_400,source_start_sample:1_600},
  ]);
  expect(plan(5).clips).toEqual(media.planComposition(raw).clips);
  expect(()=>plan(6)).toThrow(expect.objectContaining({code:"SOURCE_RANGE",affected_ids:["a"]}));
});
