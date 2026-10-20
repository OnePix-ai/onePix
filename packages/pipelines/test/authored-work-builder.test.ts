import { expect, it } from "vitest";
import { artifactRefSchema, videoCreationDocumentSchema, resourceRefSchema } from "@onepix/domain";
import { buildAuthoredWork, type AuthoredWorkFacts } from "../src/authored-work-builder.js";
import { resolvePipelineAuthoringPlan } from "../src/authoring-plan.js";
const art=(id:string,kind:"image"|"video"|"audio")=>artifactRefSchema.parse({schema_version:1,id:`art_${id.repeat(26)}`,kind,task_id:"task_builder",digest:id.repeat(64)});
const image=art("a","image"),speech=art("b","audio"),video=art("c","video"),effect=art("d","audio");
const source=resourceRefSchema.parse({schema_version:1,task_id:"task_builder",id:`res_${"e".repeat(26)}`,digest:effect.digest});
const probe={format:{duration:1,format_name:"wav"},streams:[{codec_type:"audio" as const,codec_name:"pcm_s16le",sample_rate:48000,channels:1}]};
function facts():AuthoredWorkFacts {
 const voice={artifact:speech,probe}, visual={artifact:video,inputs:[image,speech]};
 return {taskId:"task_builder",title:"Independent title",objective:"Source graph",plan:resolvePipelineAuthoringPlan({count:1,fps:30,title:"Independent title",authoring:{schema_version:1,narration:true,visual_kind:"video",shots:[{id:"shot",visual_kind:"video",duration_frames:60,source_audio:{gain:0.5,locked:true}}]}}),frames:[{index:0,narration:"A",visual,speech:voice,graphicCaption:false}],sources:[{artifact:image},voice,visual],bgm:{mode:"none",music:null,volume:0},inventory:[]};
}
it("preserves exact producer dependencies and measured narration independently from visual duration",()=>{
 const work=buildAuthoredWork(facts()),visual=work.artifacts.find(item=>item.kind==="video")!,voice=work.artifacts.find(item=>item.kind==="audio")!;
 expect(work.timeline.clips[0]?.duration_frames).toBe(60);expect(work.audio_tracks[0]?.clips[0]?.duration_frames).toBe(30);
 expect(visual.dependencies).toContainEqual({id:voice.id,revision:0});
 const replacement={...voice,revision:1,digest:"f".repeat(64),content:{...speech,digest:"f".repeat(64)}};
 const revised=videoCreationDocumentSchema.parse({...work,revision:1,artifacts:[...work.artifacts,replacement],audio_tracks:work.audio_tracks.map(track=>track.role==="narration"?{...track,clips:track.clips.map(clip=>({...clip,artifact:{id:voice.id,revision:1}}))}:track)});
 expect(revised.artifacts.find(item=>item.kind==="video")?.dependencies).toContainEqual({id:voice.id,revision:0});
 expect(revised.artifacts.find(item=>item.kind==="video")?.dependencies).not.toContainEqual({id:voice.id,revision:1});
});
it("assembles independently locked effect clips with exact source trims and gain",()=>{
 const input=facts(),effect_tracks=[{id:"hits",locked:true,clips:[{id:"hit",source,start_frame:12,duration_frames:10,source_in_frame:3,gain:0.4}]}];
 const work=buildAuthoredWork({...input,authoring:{schema_version:1,narration:true,visual_kind:"video",effect_tracks},inventory:[{operation:"effect",artifact:effect,probe,source_receipt:source,effect_source:source}] as AuthoredWorkFacts["inventory"]});
 expect(work.audio_tracks.find(track=>track.role==="effect")).toMatchObject({id:"hits",locked:true,clips:[{id:"hit",start_frame:12,duration_frames:10,source_in_frame:3,gain:0.4}]});
 expect(work.audio_tracks.map(track=>track.role)).toEqual(["narration","source","effect"]);
});
it("binds generated narration to its stable shot and actual ordered parts",()=>{
 const input=facts();Object.assign(input.frames[0]!,{narration:"First. Second.",narration_parts:["First.","Second."]});
 const work=buildAuthoredWork(input);
 expect(work.audio_tracks[0]!.clips[0]).toMatchObject({narration_binding:{schema_version:1,shot_id:"shot",parts:["First.","Second."]}});
 for(const [field,value] of [["shot_id","foreign"],["parts",[]]] as const){const invalid=structuredClone(work);Object.assign((invalid.audio_tracks[0]!.clips[0] as unknown as {narration_binding:object}).narration_binding,{[field]:value});expect(videoCreationDocumentSchema.safeParse(invalid).success).toBe(false);}
 const wrongRole=structuredClone(work);wrongRole.audio_tracks[0]!.role="music";expect(videoCreationDocumentSchema.safeParse(wrongRole).success).toBe(false);
});

function automaticAssetFacts(): AuthoredWorkFacts {
 const voice={artifact:speech,probe:{...probe,format:{...probe.format,duration:1.75}}};
 return {...facts(),title:"",plan:resolvePipelineAuthoringPlan({count:2,fps:30,title:"",authoring:{schema_version:1,narration:true,visual_kind:"image",shots:[{id:"still",visual_kind:"image",duration_frames:420},{id:"native",visual_kind:"video",duration_frames:30}]}}),
  frames:[{index:0,narration:"First.",visual:{artifact:image},speech:voice,graphicCaption:false},{index:1,narration:"Second.",visual:{artifact:video},speech:voice,graphicCaption:false}],sources:[{artifact:image},{artifact:video},voice],
  ...{narration_fit:{kind:"automatic-asset-clock" as const,protected_tracks:[]}},
 };
}
it("fits new narration across automatic Asset shots without shortening speech or changing the visual clock",()=>{
 const input=automaticAssetFacts(),before=structuredClone(input),work=buildAuthoredWork(input);
 expect(work.timeline.clips.map(clip=>[clip.start_frame,clip.duration_frames])).toEqual([[0,420],[420,30]]);
 expect(work.audio_tracks[0]!.clips.map(clip=>[clip.start_frame,clip.duration_frames])).toEqual([[0,53],[397,53]]);
 expect(work.audio_tracks[0]!.clips[1]!.narration_binding).toEqual({schema_version:1,shot_id:"native",parts:["Second."]});
 expect(work.artifacts.filter(artifact=>artifact.kind==="audio")).toHaveLength(1);
 expect(work.artifacts.find(artifact=>artifact.kind==="audio")!.content).toEqual(speech);
 expect(input).toEqual(before);
});
it("keeps the original overflow rejection when automatic Asset narration fitting is not admitted",()=>{
 const input=automaticAssetFacts();Reflect.deleteProperty(input,"narration_fit");
 expect(()=>buildAuthoredWork(input)).toThrow("Narration exceeds authored output");
});
it("rejects fitted narration that would overlap earlier generated or protected narration",()=>{
 const earlier=automaticAssetFacts();Object.assign(earlier.frames[0]!,{speech:{artifact:effect,probe:{...probe,format:{...probe.format,duration:14}}}});
 expect(()=>buildAuthoredWork(earlier)).toThrow();
 const protectedInput=automaticAssetFacts();Object.assign(protectedInput,{narration_fit:{kind:"automatic-asset-clock",protected_tracks:[{id:"retained",role:"narration",locked:true,clips:[{id:"retained_clip",artifact:{id:"retained_voice",revision:0},start_frame:400,duration_frames:50,source_in_frame:0,gain:1}]}]}});
 expect(()=>buildAuthoredWork(protectedInput)).toThrow();
});
