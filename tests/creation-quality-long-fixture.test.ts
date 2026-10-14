import {it,expect} from "vitest";
import {artifactRefSchema,templateBundleRefSchema} from "@onepix/domain";
import {creationFixture} from "../packages/application/test/creation-fixture.js";
import {longCreationWork,longFeedback} from "./visual/fixtures/creation-quality-long-fixture.js";
it("validates the one long original with retained nondefault voice and precise supported/optional reference roles",()=>{
 const refs=["image","image","audio","image"].map((kind,index)=>artifactRefSchema.parse({schema_version:1,id:`art_${String(index).repeat(26)}`,task_id:"task_sources",kind,digest:"a".repeat(64)}));
 const selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"default"},pinned={...selection,model_id:"original-voice"},bundle=templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)});
 const {document,input}=longCreationWork({...creationFixture(),resource_bindings:[]},refs,{text:selection,image:selection,video:selection,speech:selection,voice:pinned,bundle});
 expect(document.shots[1]!.continuity!.visuals).toEqual([{pin_id:"character",role:"reference_image"},{pin_id:"scene",role:"first_frame"},{pin_id:"scene_end",role:"last_frame"}]);
 expect(input.authoring!.output).toMatchObject({width:1080,height:1920,duration_frames:1800,fps:{numerator:30,denominator:1}});
 expect(input.authoring!.shots!.map(row=>row.visual_kind)).toEqual(["image","video"]);
 expect(document.continuity!.voice_pins[0]).toMatchObject({selection:pinned,voice_id:"quality-retained",speed:1.15,locked:true,reference_audio:{id:"source_audio",revision:0}});
 const feedback=longFeedback(document,0),second=longFeedback(feedback,1);expect(feedback.shots[1]!.narration!.parts).toEqual([]);expect(feedback.shots[0]!.narration!.parts).toEqual(["晨光照亮山间，我们沿着光前行。"]);expect(second.audio_tracks).toEqual(document.audio_tracks);expect(second.continuity).toEqual(document.continuity);expect(second.shots[1]!.caption).toBe("示例字幕");
 expect(()=>longFeedback(second,2)).toThrow();
});
