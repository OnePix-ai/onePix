import {expect,it} from "vitest";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {samplesToFramesCeil} from "@onepix/domain";
import {clockInput,binding} from "./dialogue-fixture.js";

it("fits the original 398686 samples into shot two with only its approved 8-frame padding",()=>{
 const input=clockInput();
 input.output={...input.output,fps:{numerator:24,denominator:1},duration_frames:1080};
 input.dialogue=[binding("A",398686),binding("B",115200)];
 const originalShots=Array.from({length:5},(_,index)=>({shot_id:`S${index+1}`,duration_policy:"explicit",duration_frames:216,
  utterance_ids:index===1?["line_A"]:index===3?["line_B"]:[]}));
 expect(()=>deriveDialogueClock({...input,shots:originalShots})).toThrow("dialogue_clock_duration_conflict");
 const shots=originalShots.map((shot,index)=>index===1?{...shot,padding:{lead_frames:8,tail_frames:8}}:shot);
 const clock=deriveDialogueClock({...input,shots});
 expect(clock.output.duration_frames).toBe(1080);
 expect(clock.shots.map(shot=>shot.duration_frames)).toEqual([216,216,216,216,216]);
 expect(clock.shots[1]).toMatchObject({padding:{lead_frames:8,tail_frames:8},leading_samples:16000,driving_samples:432000});
 expect(clock.shots[3]).not.toHaveProperty("padding");
 expect(clock.placements.map(line=>[line.offset_samples,line.duration_samples])).toEqual([[16000,398686],[18000,115200]]);
});
it("places_canonical_and_driving_speech_at_same_offset",()=>{
 const clock=deriveDialogueClock(clockInput());expect(clock.shots.map(shot=>shot.duration_frames)).toEqual([60,90,126]);expect(clock.output.duration_frames).toBe(276);
 expect(clock.placements.map(line=>line.start_frame)).toEqual([69,159]);expect(clock.placements.map(line=>line.duration_frames)).toEqual([72,108]);
 expect(clock.shots.slice(1).map(shot=>shot.driving_samples)).toEqual([144000,201600]);expect(clock.shots.slice(1).map(shot=>shot.leading_samples)).toEqual([14400,14400]);
 expect(clock.placements.map(line=>line.utterance_id)).toEqual(["line_A","line_B"]);expect(clock.placements.every(line=>line.source_in_frame===0)).toBe(true);
});
it("uses exact rational sample clocks and rejects noninteger or unsafe measurements",()=>{
 expect(samplesToFramesCeil(48000,48000,{numerator:30000,denominator:1001})).toBe(30);expect(samplesToFramesCeil(24001,24000,{numerator:30,denominator:1})).toBe(31);
 for(const samples of [NaN,Infinity,-1,0,1.5,Number.MAX_SAFE_INTEGER+1])expect(()=>samplesToFramesCeil(samples,48000,{numerator:30,denominator:1})).toThrow();
 const input=clockInput();input.output.fps={numerator:30000,denominator:1001};const clock=deriveDialogueClock(input);expect(clock.output.duration_frames).toBe(276);expect(clock.shots[1]!.leading_samples).toBe(14415);
});
it.each(["explicit","locked"])("returns an insufficient %s duration conflict instead of truncating dialogue",policy=>{
 const input=clockInput();Object.assign(input.shots[1]!,{duration_policy:policy,duration_frames:89});expect(()=>deriveDialogueClock(input)).toThrow("dialogue_clock_duration_conflict");
});
it("refuses duplicate, missing, foreign-task or unused canonical utterances",()=>{
 const input=clockInput();input.shots[2]!.utterance_ids=["line_A"];expect(()=>deriveDialogueClock(input)).toThrow("dialogue_clock_utterance");
 const extra=clockInput();extra.dialogue.push(binding("C"));expect(()=>deriveDialogueClock(extra)).toThrow("dialogue_clock_utterance");
 const foreign=clockInput();foreign.dialogue[1]!.canonical_audio.task_id=`task_${"b".repeat(26)}` as never;expect(()=>deriveDialogueClock(foreign)).toThrow("dialogue_clock_scope");
});

it("aligns local driving offsets to the final global sample boundary at fractional fps",()=>{
 const input=clockInput();input.output.fps={numerator:30000,denominator:1001};input.shots[0]!.duration_frames=61;const clock=deriveDialogueClock(input);
 expect(clock.shots[1]!.leading_samples).toBe(Math.ceil(70*48000*1001/30000)-Math.ceil(61*48000*1001/30000));expect(clock.shots[1]!.leading_samples).toBe(14414);
});

it("compiles A/B/A on one continuous sample clock without rounding each utterance to frames",()=>{
 const input=clockInput();input.dialogue=[binding("A1",1601),binding("B",1601),binding("A2",1601)];
 input.shots=[{shot_id:"S1",duration_policy:"auto",utterance_ids:["line_A1","line_B","line_A2"]}];
 const clock=deriveDialogueClock(input);
 expect(clock.shots[0]!.duration_frames).toBe(22);
 expect(clock.placements.map(line=>line.start_sample)).toEqual([14400,16001,17602]);
 expect(clock.placements.map(line=>line.duration_samples)).toEqual([1601,1601,1601]);
 expect(clock.placements.map(line=>line.offset_samples)).toEqual([14400,16001,17602]);
});
it("retains sample-contiguous multilingual dialogue across fractional frame boundaries",()=>{
 const input=clockInput();input.output.fps={numerator:30000,denominator:1001};
 input.dialogue=[binding("A",48001),binding("B",48001)];
 input.shots=[{shot_id:"S1",duration_frames:61,duration_policy:"explicit",utterance_ids:[]},{shot_id:"S2",duration_policy:"auto",utterance_ids:["line_A","line_B"]}];
 const clock=deriveDialogueClock(input),a=clock.placements[0]!,b=clock.placements[1]!;
 expect(a.start_sample).toBe(Math.ceil(70*48000*1001/30000));
 expect(b.start_sample).toBe(a.start_sample+48001);
 expect(b.offset_samples).toBe(a.offset_samples+48001);
});
it("rejects noncanonical audio instead of silently rescaling its authoritative samples",()=>{
 const input=clockInput();input.dialogue[0]!.measurement.sample_rate=24000;
 expect(()=>deriveDialogueClock(input)).toThrow("dialogue_clock_canonical_audio_required");
});

it.each([1,7,61])("uses discrete exclusive sample boundaries at fractional fps after frame %i",start=>{
 const input=clockInput();input.output.fps={numerator:30000,denominator:1001};input.lead_frames=0;input.tail_frames=0;
 const begin=Math.ceil(start*48000*1001/30000),end=Math.ceil((start+5)*48000*1001/30000);
 input.dialogue=[binding("A",end-begin)];input.shots=[{shot_id:"S1",duration_frames:start,duration_policy:"explicit",utterance_ids:[]},{shot_id:"S2",duration_policy:"auto",utterance_ids:["line_A"]}];
 const clock=deriveDialogueClock(input);
 expect(clock.shots[1]!.duration_frames).toBe(5);expect(clock.placements[0]).toMatchObject({start_frame:start,duration_frames:5,start_sample:begin,duration_samples:end-begin});
});
