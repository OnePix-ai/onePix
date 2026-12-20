import {expect,it} from "vitest";
import {episodeCutPreviews,planEpisodeComposition,deriveDialogueClock,previewShotSplit} from "../src/index.js";
const fps={numerator:24,denominator:1};
it("previews edits without truncating any of nine cues or changing a locked shot",()=>{
 const shot={shot_id:"03-04",duration_frames:384,duration_policy:"explicit" as const,dialogue_cues:Array.from({length:9},(_,i)=>({utterance_id:"line"+i}))};
 const split=previewShotSplit(shot,fps,15)!;
 expect(split).toMatchObject({locked:false,max_frames:360,shot_id:"03-04"});
 expect(split.parts.flatMap(p=>p.utterance_ids)).toEqual(shot.dialogue_cues.map(c=>c.utterance_id));
 expect(split.parts.map(p=>p.duration_frames)).toEqual([192,192]);
 expect(previewShotSplit({...shot,duration_policy:"locked"},fps,15)).toMatchObject({locked:true});
 expect(previewShotSplit({...shot,duration_frames:360},fps,15)).toBeUndefined();
});
it("exposes the same two-second review ranges against each current cut, bounded by the master",()=>{
 const ranges=episodeCutPreviews({fps,clips:[{shot_id:"A",start_frame:0,duration_frames:24},{shot_id:"B",start_frame:24,duration_frames:96},{shot_id:"C",start_frame:120,duration_frames:12}]});
 expect(ranges).toEqual([{from:"A",to:"B",frame:24,start_seconds:0,end_seconds:3},{from:"B",to:"C",frame:120,start_seconds:3,end_seconds:5.5}]);
});
const clips=(frames:number[])=>frames.map((duration_frames,i)=>({id:"shot_"+i,duration_frames,source_id:"v"+i,planes:[] as string[]}));
it("separates single-pass clock limits from a bounded episode",()=>{
 for(const [lengths,passes] of [[[2880,2880],1],[[2880,2881],2],[[2040,2040,2040],2]] as const){
  const result=planEpisodeComposition({clips:clips([...lengths]),fps,audio_sources:[]});
  expect(result.video.length).toBe(passes);
  expect(result.video.at(-1)?.end_frame).toBe(lengths.reduce((a,b)=>a+b,0));
 }
 expect(()=>planEpisodeComposition({clips:clips([3600,3600,1]),fps,audio_sources:[]})).toThrow(/capacity/);
});
it("budgets 17 visuals and 72 voices without charging repeated clips twice",()=>{
 const rows=clips([...Array<number>(16).fill(320),467]);
 const audio=Array.from({length:72},(_,i)=>"u"+i);
 audio.forEach((id,i)=>rows[i%17]!.planes.push(id));
 const report=planEpisodeComposition({clips:rows,fps,audio_sources:[...audio,audio[0]!]});
 expect(report).toMatchObject({sources:89,frames:5587,audio_inputs:72,planes:72});
 expect(report.reasons).toEqual(expect.arrayContaining(["sources","audio_inputs","planes"]));
 expect(report.premix.map(batch=>batch.length)).toEqual([22,22,22,6]);
 expect(report.video.length).toBeGreaterThan(1);
 for(const part of report.video) expect(part.planes).toBeLessThanOrEqual(64);
});
it("measures shot starts after frame 3600 in the global episode clock",()=>{
 const clock=deriveDialogueClock({schema_version:1,output:{schema_version:1,fps,width:1280,height:720,duration_frames:6120,duration_tolerance_frames:0},lead_frames:0,tail_frames:0,
  shots:clips([2040,2040,2040]).map(c=>({shot_id:c.id,duration_policy:"locked",duration_frames:c.duration_frames,utterance_ids:[]})),dialogue:[]});
 expect(clock.shots[2]?.start_frame).toBe(4080);
});
