import {dialogueAudioBindingSchema,characterBindingSchema} from "@onepix/domain";
import {artifact,resource,taskId} from "./asset-preparation-fixture.js";
export {taskId};
export const fps={numerator:30,denominator:1};
export const voice=(id:string)=>({revision:0,selection:{provider_id:"speech",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"speech"},voice_id:id,speed:1});
export const character=(id:string)=>characterBindingSchema.parse({schema_version:1,role_id:id,revision:0,instance_id:`person_${id}`,voice:voice(id)});
export const line=(id:string)=>({utterance_id:`line_${id}`,role_id:id,text:id==="A"?"你终于来了。":"我一直在这里。",emotion:"calm",locked:true});
export const binding=(id:string,samples=id==="A"?115200:172800)=>dialogueAudioBindingSchema.parse({schema_version:1,utterance_id:`line_${id}`,utterance_digest:"a".repeat(64),character_binding_digest:"b".repeat(64),voice:voice(id),canonical_audio:{...artifact(`audio_${id}`),kind:"audio"},measurement:{sample_rate:48000,samples,channels:1},generation_receipt:resource({generation:id})});
export const clockInput=()=>({schema_version:1,output:{schema_version:1,duration_tolerance_frames:0,width:1080,height:1920,fps,duration_frames:276},lead_frames:9,tail_frames:9,shots:[{shot_id:"S1",duration_frames:60,duration_policy:"explicit",utterance_ids:[]},{shot_id:"S2",duration_policy:"auto",utterance_ids:["line_A"]},{shot_id:"S3",duration_policy:"auto",utterance_ids:["line_B"]}],dialogue:[binding("A"),binding("B")]});
