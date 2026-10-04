import {it,expect} from "vitest";
import * as retained from "../../src/utility/composition/retained-audio-sources.js";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
const signal=new AbortController().signal;
function fixture(){
 const document=creationFixture();const content={schema_version:1,id:"art_audio",task_id:"task_original",kind:"audio",digest:"a".repeat(64)};
 document.artifacts.push({id:"background",revision:0,kind:"audio",digest:content.digest,content,dependencies:[]} as never);
 document.audio_tracks=[{id:"locked_background",role:"music",locked:true,clips:[{id:"clip_bg",artifact:{id:"background",revision:0},start_frame:0,duration_frames:120,source_in_frame:0,gain:0.15}]}];
 return document;
}
it("copies an original retained audio target and keeps exact track/clip/role without changing work",async()=>{
 const document=fixture(),before=structuredClone(document),calls:unknown[]=[];
 const result=await retained.prepareRetainedAudioSources(document,before,[],async source=>{calls.push(source);return {artifact:{...(document.artifacts.at(-1)! as Extract<typeof document.artifacts[number],{kind:"audio"}>).content,task_id:"task_generation"},record:{path:"assets/copied.wav"},evidence:{kind:"audio"},materializations:[{id:"res_proof"}]} as never;},signal);
 expect(calls).toEqual([{kind:"creation-work",original:{id:"background",revision:0},target:{role:"audio",track_id:"locked_background",clip_id:"clip_bg",audio_role:"music"}}]);
 expect(result).toHaveLength(1);expect(result[0]!.original).toEqual({id:"background",revision:0,digest:"a".repeat(64)});expect(document).toEqual(before);
 expect(await retained.prepareRetainedAudioSources(document,before,result,async()=>{throw Error("duplicate copy");},signal)).toEqual(result);
});
it("rejects same logical binding with wrong bytes and original target changes before copying",async()=>{
 const document=fixture();let calls=0;const copy=async()=>{calls++;throw Error("copy");};
 await expect(retained.prepareRetainedAudioSources(document,document,[{original:{id:"background",revision:0,digest:"b".repeat(64)}}] as never,copy,signal)).rejects.toThrow(/conflict/);
 const original=fixture();original.audio_tracks[0]!.clips[0]!.id="foreign";
 await expect(retained.prepareRetainedAudioSources(document,original,[],copy,signal)).rejects.toThrow(/original_target/);expect(calls).toBe(0);
});
it("reuses only exact original retained audio mappings in final work, never arbitrary missing visual sources",()=>{
 const document=fixture(),source={original:{id:"background",revision:0,digest:"a".repeat(64)},materializations:[{id:"res_proof"}]};
 const owner={document,sources:[source]};
 expect(retained.retainedAudioSource(document,document.artifacts.at(-1)!,owner as never)).toEqual(source);
 const changed=fixture();changed.audio_tracks[0]!.role="effect";
 expect(()=>retained.retainedAudioSource(changed,changed.artifacts.at(-1)!,owner as never)).toThrow(/target/);
 expect(retained.retainedAudioSource(document,document.artifacts[0]!,owner as never)).toBeUndefined();
});
it("deduplicates existing input BGM/effect mappings without replacing their exact bytes",async()=>{
 const document=fixture();document.audio_tracks.push({...structuredClone(document.audio_tracks[0]!),id:"effect",role:"effect",clips:[{...document.audio_tracks[0]!.clips[0]!,id:"effect_clip"}]});
 const source={original:{id:"background",revision:0,digest:"a".repeat(64)},artifact:{digest:"a".repeat(64)}};
 expect(await retained.prepareRetainedAudioSources(document,document,[source] as never,async()=>{throw Error("duplicate effect");},signal)).toEqual([source]);
});
