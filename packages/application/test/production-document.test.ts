import { expect,it } from "vitest";
import { z } from "zod";
import * as app from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { applyResolvedStylePlan, buildResolvedStylePlan } from "../src/creation/resolved-style-plan.js";
import { stylePlanInputFixture, stylePlanDigest } from "./style-plan-fixture.js";
it("preserves each original logical alias of identical media on locked sound tracks",()=>{
 const before=creationFixture(),first=before.artifacts.find(row=>row.kind==="video")!,alias={...structuredClone(first),id:"original_media_alias"};before.artifacts.push(alias);
 before.audio_tracks=[{id:"locked_repeated_sound",role:"source",locked:true,clips:[{id:"first_sound",artifact:{id:first.id,revision:first.revision},start_frame:0,duration_frames:30,source_in_frame:0,gain:1},{id:"repeated_sound",artifact:{id:alias.id,revision:alias.revision},start_frame:30,duration_frames:30,source_in_frame:0,gain:1}]}];
 const result=app.deriveProductionDocument(before,structuredClone(before),"preserve_original");expect(result.audio_tracks).toEqual(before.audio_tracks);expect(result.artifacts).toEqual(before.artifacts);
});
it("keeps the authored delivery rate when a producer rebuilds the timeline", () => {
 const original = { ...creationFixture(), delivery_fps: { numerator: 24, denominator: 1 } };
 const generated = creationFixture();
 const result = app.deriveProductionDocument(original, generated, "preserve_delivery_rate");
 expect(result.delivery_fps).toEqual({ numerator: 24, denominator: 1 });
 expect(result.brief.output).toEqual(original.brief.output);
 expect(result.timeline).toEqual(original.timeline);
 expect(result.audio_tracks).toEqual(original.audio_tracks);
});
it("does not adopt a delivery rate supplied by the producer", () => {
 const original = creationFixture();
 const generated = { ...creationFixture(), delivery_fps: { numerator: 24, denominator: 1 } };
 const result = app.deriveProductionDocument(original, generated, "keep_implicit_delivery_rate");
 expect(result.delivery_fps).toBeUndefined();
 expect(result.brief.output).toEqual(original.brief.output);
});
it("preserves the authored mix when production re-emits the same embedded audio source range",()=>{
 const before=creationFixture(),artifact={id:"local_video",revision:0};
 const clip={id:"embedded",artifact,start_frame:400,duration_frames:200,source_in_frame:0,gain:0.65};
 before.audio_tracks=[{id:"source_shot_3",role:"source",locked:false,clips:[{...clip,fade_in_frames:8,gain_envelope:[{frame:0,gain:0.6},{frame:65,gain:0.9}]}]}];
 const generated=structuredClone(before);
 generated.audio_tracks=[{id:"source_shot_3",role:"source",locked:false,clips:[{...clip,gain:1}]}];
 expect(app.deriveProductionDocument(before,generated,"preserve_mix").audio_tracks).toEqual(before.audio_tracks);
});
it("adds only the pinned plan's exact component closure under an unchanged style root",()=>{
 const before=creationFixture(),input=stylePlanInputFixture();input.shots=before.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:false}));
 const plan=buildResolvedStylePlan(input,stylePlanDigest);before.resource_bindings=[{ref:plan.root}];
 const generated=applyResolvedStylePlan(structuredClone(before),plan);
 const result=app.deriveProductionDocument(before,generated,"phase_style",[],undefined,plan);
 expect(result.resource_bindings).toEqual(generated.resource_bindings);
 expect(()=>app.deriveProductionDocument(before,generated,"unproven_style")).toThrow("resource_pin");
});
it("derives one canonical work while retaining old artifacts and unrelated locked audio",()=>{
 const original=creationFixture(),generated=creationFixture();generated.id="pipeline_work";generated.artifacts[0]!.digest="b".repeat(64);if(typeof generated.artifacts[0]!.content==="object")generated.artifacts[0]!.content.digest="b".repeat(64);
 original.audio_tracks=[{id:"locked_source",role:"source",locked:true,clips:[{id:"audio_original",artifact:{id:"local_video",revision:0},start_frame:400,duration_frames:100,source_in_frame:0,gain:0.6}]}];
 const api=app as unknown as {deriveProductionDocument:(before:typeof original,after:typeof original,namespace:string)=>typeof original};
 expect(api.deriveProductionDocument).toBeTypeOf("function");
 const result=api.deriveProductionDocument(original,generated,"phase_original");expect(result.audio_tracks).toEqual(original.audio_tracks);expect(result.id).toBe(original.id);expect(result.revision).toBe(1);expect(result.artifacts).toEqual(expect.arrayContaining(original.artifacts));expect(result.shots[0]!.selected_visual).not.toEqual(original.shots[0]!.selected_visual);expect(result.shots[0]!.candidates).toEqual(expect.arrayContaining(original.shots[0]!.candidates));
 original.shots[0]!.locked.visual=true;
 expect(()=>api.deriveProductionDocument(original,generated,"phase_original")).toThrow();
});
it("preserves exact logical locked sources when the host supplies authenticated original-to-task copy mappings",()=>{
 const original=creationFixture(),generated=creationFixture();original.shots[0]!.locked.visual=true;
 const artifact=generated.artifacts[0]!;if(typeof artifact.content==="string")throw Error("media required");
 artifact.content={...artifact.content,task_id:"task_destination",id:`art_${"z".repeat(26)}`};
 const mapping={generated:{id:artifact.id,revision:artifact.revision},original:original.shots[0]!.selected_visual!};
 const result=app.deriveProductionDocument(original,generated,"phase_copy",[mapping]);
 expect(result.shots[0]!.selected_visual).toEqual(original.shots[0]!.selected_visual);expect(result.artifacts).toEqual(original.artifacts);
 artifact.digest="b".repeat(64);artifact.content.digest=artifact.digest;
 expect(()=>app.deriveProductionDocument(original,generated,"phase_copy",[mapping])).toThrow("copy_mapping");
});

it("preserves authored caption text and timing independently of canonical narration",()=>{
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.caption="晨光将至";original.shots[0]!.caption_timing={start_frame:4,duration_frames:20};
 generated.shots[0]!.caption="Canonical narration is not the authored caption";
 const result=app.deriveProductionDocument(original,generated,"phase_caption");expect(result.shots[0]!.caption).toBe("晨光将至");expect(result.shots[0]!.caption_timing).toEqual(original.shots[0]!.caption_timing);
 original.shots[0]!.locked.caption=true;expect(app.deriveProductionDocument(original,generated,"phase_caption_locked").shots[0]!.caption).toBe("晨光将至");
 original.shots[0]!.caption="";expect(app.deriveProductionDocument(original,generated,"phase_caption_empty").shots[0]!.caption).toBe("");
});

it.each([
 { name: "locked missing caption", locked: true, caption: undefined, expected: undefined },
 { name: "locked caption text", locked: true, caption: "Keep this caption", expected: "Keep this caption" },
 { name: "locked empty caption", locked: true, caption: "", expected: "" },
 { name: "unlocked missing caption", locked: false, caption: undefined, expected: "Generated storyboard caption" },
])("preserves $name when deriving a generated storyboard", ({ locked, caption, expected }) => {
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.locked.caption=locked;
 if(caption===undefined)delete original.shots[0]!.caption;
 else original.shots[0]!.caption=caption;
 generated.shots[0]!.caption="Generated storyboard caption";
 const before=structuredClone(original),candidate=structuredClone(generated);
 const result=app.deriveProductionDocument(original,generated,"phase_caption_lock");
 expect(result.shots[0]!.caption).toBe(expected);
 expect(result.shots[0]!.locked.caption).toBe(locked);
 expect(original).toEqual(before);expect(generated).toEqual(candidate);
});

it("keeps generated caption timing out of a shot locked without captions", () => {
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.locked.caption=true;
 delete original.shots[0]!.caption;
 delete original.shots[0]!.caption_timing;
 generated.shots[0]!.caption="Generated storyboard caption";
 generated.shots[0]!.caption_timing={start_frame:4,duration_frames:20};
 const result=app.deriveProductionDocument(original,generated,"phase_caption_timing_lock");
 expect(result.shots[0]!.caption).toBeUndefined();
 expect(result.shots[0]!.caption_timing).toBeUndefined();
 expect(result.shots[0]!.locked.caption).toBe(true);
});

it.each([
 { name:"unlocked automatic timing",locked:false,timing:{start_frame:4,duration_frames:20},expected:{start_frame:8,duration_frames:12} },
 { name:"locked authored timing",locked:true,timing:{start_frame:4,duration_frames:20},expected:{start_frame:4,duration_frames:20} },
 { name:"locked missing timing",locked:true,timing:undefined,expected:undefined },
])("preserves $name during automatic caption timing", ({locked,timing,expected}) => {
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.caption="Original caption";
 original.shots[0]!.locked.caption=locked;
 if(timing)original.shots[0]!.caption_timing=timing;
 else delete original.shots[0]!.caption_timing;
 generated.shots[0]!.caption="Generated caption";
 generated.shots[0]!.caption_timing={start_frame:8,duration_frames:12};
 const result=app.deriveProductionDocument(original,generated,"phase_automatic_caption",[],undefined,undefined,[original.shots[0]!.id]);
 expect(result.shots[0]!.caption_timing).toEqual(expected);
 expect(result.shots[0]!.locked.caption).toBe(locked);
});

it("retains original resource pins when preparation adds its global style",()=>{
 const original=creationFixture(),generated=creationFixture();
 original.resource_bindings=[{ref:{kind:"knowledge",id:"original_knowledge",scope:{kind:"global"},revision:2,digest:"a".repeat(64)}}];
 generated.resource_bindings=[{ref:{kind:"style",id:"onepix-neutral",scope:{kind:"global"},revision:1,digest:"b".repeat(64)}}];
 expect(app.deriveProductionDocument(original,generated,"phase_resources").resource_bindings).toEqual([...original.resource_bindings,...generated.resource_bindings]);
 original.resource_bindings.push({...generated.resource_bindings[0]!,ref:{...generated.resource_bindings[0]!.ref,digest:"c".repeat(64)}});
 expect(()=>app.deriveProductionDocument(original,generated,"phase_changed_pin")).toThrow("resource_pin");
});

it("keeps a locked absent caption and timing JSON-persistable through production preparation", () => {
 const original=creationFixture(),generated=creationFixture();
 original.shots[0]!.locked.caption=true;
 delete original.shots[0]!.caption;
 delete original.shots[0]!.caption_timing;
 generated.shots[0]!.caption="Generated narration must not create a caption";
 generated.shots[0]!.caption_timing={start_frame:4,duration_frames:20};
 const result=app.deriveProductionDocument(original,generated,"phase_persistable_caption");
 expect(()=>z.json().parse(result)).not.toThrow();
 expect(Object.hasOwn(result.shots[0]!,"caption")).toBe(false);
 expect(Object.hasOwn(result.shots[0]!,"caption_timing")).toBe(false);
 expect(result.shots[0]!.locked.caption).toBe(true);
});

it("preserves authored clip identities and transition endpoints for a locked visual", () => {
 const original = creationFixture();
 original.shots[0]!.locked.visual = true;
 original.timeline.clips[0]!.id = "opening-on-river";
 original.timeline.clips[1]!.id = "guest-reply";
 original.timeline.transitions = [{id:"river-fade",kind:"crossfade",left_clip_id:"opening-on-river",right_clip_id:"guest-reply",duration_frames:4}];
 const generated = structuredClone(original);
 generated.timeline.clips[0]!.id = "render-0";
 generated.timeline.clips[1]!.id = "render-1";
 generated.timeline.clips[2]!.id = "opening-on-river";
 generated.timeline.transitions![0]!.left_clip_id = "render-0";
 generated.timeline.transitions![0]!.right_clip_id = "render-1";
 const result = app.deriveProductionDocument(original,generated,"phase_copy");
 expect(result.timeline.clips.slice(0,2)).toEqual(original.timeline.clips.slice(0,2));
 expect(new Set(result.timeline.clips.map(clip=>clip.id)).size).toBe(3);
 expect(result.timeline.transitions).toEqual(original.timeline.transitions);
 generated.timeline.transitions![0]!.duration_frames++;
 expect(()=>app.deriveProductionDocument(original,generated,"phase_copy")).toThrow();
});

it("preserves each locked segment and rejects changed source ranges after production renames clips", () => {
 const original = creationFixture();
 original.shots[0]!.locked.visual = true;
 const opening=original.timeline.clips[0]!;
 opening.duration_frames=100;
 original.timeline.clips.splice(1,0,{...opening,id:"opening-b",start_frame:100,source_in_frame:100});
 const generated = structuredClone(original);
 generated.timeline.clips[0]!.id="part-a";
 generated.timeline.clips[1]!.id="part-b";
 const result=app.deriveProductionDocument(original,generated,"phase_split");
 expect(result.timeline).toEqual(original.timeline);
 generated.timeline.clips[1]!.source_in_frame++;
 expect(()=>app.deriveProductionDocument(original,generated,"phase_split")).toThrow();
});
