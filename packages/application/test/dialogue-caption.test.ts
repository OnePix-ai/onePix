import {expect,it} from 'vitest';
import {captionFramesForShot} from '../src/creation/dialogue-caption.js';
import {deriveDialogueClock} from '../src/creation/dialogue-clock.js';
import {productionFixture} from './production-snapshot-fixture.js';

it.each(['explicit','locked'])('renders the sole subtitle-only cue over its %s shot without audio placement',duration_policy=>{
 const f=productionFixture(),shot={shot_id:'subtitle',duration_policy,duration_frames:216,
  utterance_ids:['line_A'],subtitle_only_utterance_id:'line_A'};
 const input={schema_version:1,output:{...f.clock.value.output,fps:{numerator:24,denominator:1}},
  lead_frames:9,tail_frames:9,shots:[shot],dialogue:[]};
 const clock=deriveDialogueClock(input);
 expect(clock.placements).toEqual([]);
 expect(clock.shots[0]).toMatchObject({duration_frames:216,driving_samples:0,leading_samples:0});
 expect(captionFramesForShot(clock.shots[0]!,clock.placements)).toEqual([{utterance_id:'line_A',start_frame:0,duration_frames:216}]);
 for(const changed of [{...shot,duration_policy:'auto'},{...shot,subtitle_only_utterance_id:'line_B'},
  {...shot,utterance_ids:['line_A','line_B']}])expect(()=>deriveDialogueClock({...input,shots:[changed]})).toThrow('dialogue_clock_subtitle_only_scope');
 expect(()=>deriveDialogueClock({...input,dialogue:[f.dialogue[0]]})).toThrow('dialogue_clock_subtitle_only_scope');
});
it('uses disjoint local frames at fractional fps and a nonzero absolute shot start without changing audio',()=>{
 const f=productionFixture(),dialogue=f.dialogue;dialogue[0]!.measurement.samples=2401;dialogue[1]!.measurement.samples=1601;
 const clock=deriveDialogueClock({schema_version:1,output:{...f.clock.value.output,fps:{numerator:30000,denominator:1001}},lead_frames:0,tail_frames:0,shots:[{shot_id:'silent',duration_policy:'explicit',duration_frames:61,utterance_ids:[]},{shot_id:'words',duration_policy:'auto',utterance_ids:dialogue.map(row=>row.utterance_id)}],dialogue});
 const before=structuredClone(clock),shot=clock.shots[1]!,placements=clock.placements;
 expect(captionFramesForShot(shot,placements)).toEqual([{utterance_id:'line_A',start_frame:0,duration_frames:1},{utterance_id:'line_B',start_frame:1,duration_frames:2}]);expect(clock).toEqual(before);
 expect(()=>captionFramesForShot(shot,[placements[1]!,placements[0]!])).toThrow();
 expect(()=>captionFramesForShot(shot,[{...placements[0]!,offset_frames:shot.duration_frames},placements[1]!])).toThrow();
 expect(()=>captionFramesForShot(shot,[{...placements[0]!,duration_frames:1}, {...placements[1]!,start_frame:shot.start_frame,offset_frames:0}])).toThrow();
});
