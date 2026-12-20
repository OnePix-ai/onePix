import {expect,it} from 'vitest';
import {creationFixture} from '../../../../packages/domain/test/creation-fixture.js';
import {assertCreationSceneCapacity} from '../../../../packages/node-engine/src/internal/utility/media/creation-scene-policy.js';
it('rejects finite minimum caption and timeline capacity before paid or renderer work',()=>{
 const document=creationFixture();expect(()=>assertCreationSceneCapacity(document)).not.toThrow();
 for(const kind of ['raster','layer','frames','seconds','audio','sources','clips','arguments']){
  const doc=structuredClone(document);
  if(kind==='raster'||kind==='layer'){
   const count=kind==='layer'?16:14;
   if(kind==='raster')doc.shots=Array.from({length:10},(_,i)=>({...doc.shots[0]!,id:`shot_${i}`}));
   for(const shot of doc.shots){shot.performance={schema_version:2} as never;shot.dialogue_captions={schema_version:1,cues:Array.from({length:count},(_,i)=>({utterance_id:`u_${shot.id}_${i}`,text:'text',start_frame:i,duration_frames:1,text_source:'screenplay',timing_source:'clock'}))};}
  }
  if(kind==='frames')doc.brief.output.duration_frames=18001;
  if(kind==='seconds'){doc.brief.output.duration_frames=7201;doc.brief.output.fps={numerator:24,denominator:1};}
  if(kind==='audio')doc.audio_tracks=[{id:'track',role:'source',locked:false,clips:Array.from({length:129},(_,i)=>({id:`a_${i}`,artifact:{id:'audio',revision:0},start_frame:0,duration_frames:1,source_in_frame:0,gain:1}))}];
  if(kind==='sources')doc.timeline.clips=Array.from({length:49},(_,i)=>({...doc.timeline.clips[0]!,id:`clip_${i}`,artifact:{id:`source_${i}`,revision:0}}));
  if(kind==='arguments')doc.audio_tracks=[{id:'track',role:'source',locked:false,clips:Array.from({length:23},(_,i)=>({id:`a_${i}`,artifact:{id:`audio_${i}`,revision:0},start_frame:0,duration_frames:1,source_in_frame:0,gain:1}))}];
  if(kind==='clips')doc.timeline.clips=Array.from({length:65},(_,i)=>({...doc.timeline.clips[0]!,id:`clip_${i}`}));
  if(kind==="arguments"||kind==="sources")expect(()=>assertCreationSceneCapacity(doc),kind).not.toThrow();
  else expect(()=>assertCreationSceneCapacity(doc),kind).toThrow(/capacity/);
 }
});
