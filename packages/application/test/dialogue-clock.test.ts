import {expect,it} from "vitest";
import {deriveDialogueClock} from "../src/creation/dialogue-clock.js";
import {samplesToFramesCeil} from "@onepix/domain";
import {clockInput,binding} from "./dialogue-fixture.js";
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
