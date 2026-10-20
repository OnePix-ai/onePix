import {expect,it} from "vitest";
import {creationSourceAffectedShots} from "../src/creation/source-link.js";
import {videoCreationDocumentSchema,type ArtifactRef} from "@onepix/domain";
it("maps an exact audio source only to current overlapping timeline shots",()=>{
 const audio={schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_audio",kind:"audio",digest:"a".repeat(64)} as ArtifactRef;
 const visual={...audio,id:`art_${"b".repeat(26)}`,kind:"image" as const};
 const document=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"work",revision:0,brief:{title:"",objective:"",language:"en",output:{schema_version:1,width:160,height:90,fps:{numerator:30,denominator:1},duration_frames:180,duration_tolerance_frames:0}},resource_bindings:[],artifacts:[{id:"audio",revision:0,kind:"audio",digest:audio.digest,dependencies:[],content:audio},{id:"visual",revision:0,kind:"image",digest:visual.digest,dependencies:[],content:visual}],shots:[0,1,2].map(i=>({id:`shot_${i}`,intent:"",duration_frames:60,candidates:[{id:"visual",revision:0}],selected_visual:{id:"visual",revision:0},locked:{visual:false,duration:false,caption:false}})),timeline:{clips:[0,1,2].map(i=>({id:`clip_${i}`,shot_id:`shot_${i}`,artifact:{id:"visual",revision:0},start_frame:i*60,duration_frames:60,source_in_frame:0}))},audio_tracks:[{id:"voice",role:"narration",locked:true,clips:[{id:"speech",artifact:{id:"audio",revision:0},start_frame:30,duration_frames:90,source_in_frame:0,gain:1,fade_in_frames:0,fade_out_frames:0}]}]});
 expect(creationSourceAffectedShots(document,audio)).toEqual(["shot_0","shot_1"]);
 expect(creationSourceAffectedShots(document,{...audio,task_id:"another_task"})).toEqual([]);
 expect(creationSourceAffectedShots(document,{...audio,digest:"b".repeat(64)})).toEqual([]);
});
