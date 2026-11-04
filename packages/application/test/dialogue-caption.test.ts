import {expect,it} from 'vitest';
import {captionFramesForShot} from '../src/creation/dialogue-caption.js';
import {deriveDialogueClock} from '../src/creation/dialogue-clock.js';
import {productionFixture} from './production-snapshot-fixture.js';
it('uses disjoint local frames at fractional fps and a nonzero absolute shot start without changing audio',()=>{
 const f=productionFixture(),dialogue=f.dialogue;dialogue[0]!.measurement.samples=2401;dialogue[1]!.measurement.samples=1601;
 const clock=deriveDialogueClock({schema_version:1,output:{...f.clock.value.output,fps:{numerator:30000,denominator:1001}},lead_frames:0,tail_frames:0,shots:[{shot_id:'silent',duration_policy:'explicit',duration_frames:61,utterance_ids:[]},{shot_id:'words',duration_policy:'auto',utterance_ids:dialogue.map(row=>row.utterance_id)}],dialogue});
 const before=structuredClone(clock),shot=clock.shots[1]!,placements=clock.placements;
 expect(captionFramesForShot(shot,placements)).toEqual([{utterance_id:'line_A',start_frame:0,duration_frames:1},{utterance_id:'line_B',start_frame:1,duration_frames:2}]);expect(clock).toEqual(before);
 expect(()=>captionFramesForShot(shot,[placements[1]!,placements[0]!])).toThrow();
 expect(()=>captionFramesForShot(shot,[{...placements[0]!,offset_frames:shot.duration_frames},placements[1]!])).toThrow();
 expect(()=>captionFramesForShot(shot,[{...placements[0]!,duration_frames:1}, {...placements[1]!,start_frame:shot.start_frame,offset_frames:0}])).toThrow();
});
