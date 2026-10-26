import {expect,it} from "vitest";
import * as application from "../src/creation/index.js";
import {creationFixture} from "./creation-fixture.js";
import {creationShotRecipeSchema,type VideoCreationDocumentV2} from "@onepix/domain";
const derive=(document:VideoCreationDocumentV2,target:unknown,change:unknown)=>{const fn=(application as unknown as {deriveCreationRepairDocument:(document:VideoCreationDocumentV2,target:unknown,change:unknown)=>VideoCreationDocumentV2}).deriveCreationRepairDocument;expect(fn).toBeTypeOf("function");return fn(document,target,change);};
it("changes only the exact admitted caption and preserves unrelated media/audio and locks",()=>{
 const document=creationFixture();document.shots[0]!.caption="Example caption";const before=structuredClone(document),next=derive(document,{kind:"cue",id:"caption:shot_1"},{schema_version:1,kind:"text",text:"晨光照亮山间"});
 expect(next.shots[0]!.caption).toBe("晨光照亮山间");expect(next.shots.slice(1)).toEqual(before.shots.slice(1));expect(next.artifacts).toEqual(before.artifacts);expect(next.timeline).toEqual(before.timeline);expect(next.audio_tracks).toEqual(before.audio_tracks);expect(document).toEqual(before);expect(next.revision).toBe(document.revision+1);
 document.shots[0]!.locked.caption=true;expect(()=>derive(document,{kind:"cue",id:"caption:shot_1"},{schema_version:1,kind:"text",text:"change"})).toThrow(/locked/iu);
});
it("refuses unrelated targets, arbitrary new candidates and unlocked-by-remedy transformations",()=>{
 const document=creationFixture();expect(()=>derive(document,{kind:"track",id:"shot_1"},{schema_version:1,kind:"text",text:"change"})).toThrow();
 expect(()=>derive(document,{kind:"shot",id:"shot_1"},{schema_version:1,kind:"source-selection",artifact:{id:"invented",revision:0}})).toThrow();
 expect(()=>derive(document,{kind:"cue",id:"caption:shot_1"},{schema_version:1,kind:"text",text:"change",unlock:true})).toThrow();
});
it("projects title text, cue timing and trim through exact stable target identities",()=>{
 const document=creationFixture();expect(()=>derive(document,{kind:"cue",id:"title:shot_1"},{schema_version:1,kind:"text",text:"晨光"})).toThrow("repair_title_target_missing");
 document.shots[0]!.recipe=creationShotRecipeSchema.parse({schema_version:1,policy:"caption-recipe-v1",bundle:{id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"a".repeat(64)},parameters:{title:"Visible title"},title:"Visible title",layout:{id:"fixture",description:"Explicit title",layers:["media","title"],regions:{media:{x:0,y:0,width:1,height:1},title:{x:0.1,y:0.1,width:0.8,height:0.2}}},overrides:{}});
 const title=derive(document,{kind:"cue",id:"title:shot_1"},{schema_version:1,kind:"text",text:"晨光"});expect(title.brief.title).toBe(document.brief.title);expect(title.shots[0]!.recipe?.title).toBe("晨光");expect(title.shots[0]!.recipe?.parameters.title).toBe("晨光");
 document.shots[0]!.caption="字幕";const timed=derive(document,{kind:"cue",id:"caption:shot_1"},{schema_version:1,kind:"timing",start_frame:1,duration_frames:20});expect(timed.shots[0]!.caption_timing).toEqual({start_frame:1,duration_frames:20});
 const trimmed=derive(document,{kind:"clip",id:"clip_3"},{schema_version:1,kind:"trim",source_in_frame:1});expect(trimmed.timeline.clips[2]!.source_in_frame).toBe(1);expect(trimmed.timeline.clips[2]!.duration_frames).toBe(document.timeline.clips[2]!.duration_frames);
});
it("selects only an existing candidate and adjusts only one unlocked audio gain",()=>{
 const document=creationFixture(),selected=derive(document,{kind:"shot",id:"shot_1"},{schema_version:1,kind:"source-selection",artifact:{id:"image_b",revision:0}});expect(selected.shots[0]!.selected_visual).toEqual({id:"image_b",revision:0});expect(selected.shots.slice(1)).toEqual(document.shots.slice(1));
 const artifact={...document.artifacts[0]!,id:"audio",kind:"audio" as const,content:{...document.artifacts[0]!.content as Exclude<VideoCreationDocumentV2["artifacts"][number]["content"],string>,kind:"audio" as const}};document.artifacts.push(artifact);
 document.audio_tracks=[{id:"music",role:"music",locked:false,clips:[{id:"music_clip",artifact:{id:"audio",revision:0},start_frame:0,duration_frames:600,source_in_frame:0,gain:1}]},{id:"locked",role:"source",locked:true,clips:[{id:"locked_clip",artifact:{id:"audio",revision:0},start_frame:0,duration_frames:600,source_in_frame:0,gain:1}]}];
 const mixed=derive(document,{kind:"track",id:"music"},{schema_version:1,kind:"mix",clip_id:"music_clip",gain:0.5});expect(mixed.audio_tracks[0]!.clips[0]!.gain).toBe(0.5);expect(mixed.audio_tracks[1]).toEqual(document.audio_tracks[1]);expect(()=>derive(document,{kind:"track",id:"locked"},{schema_version:1,kind:"mix",clip_id:"locked_clip",gain:0})).toThrow(/locked/iu);
});
