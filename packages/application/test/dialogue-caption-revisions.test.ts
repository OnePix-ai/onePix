import {expect,it} from 'vitest';
import {applyCreationEdit,creationQualityTargetSchema} from '@onepix/domain';
import {buildDramaStoryboardDocument} from '../src/creation/drama-document.js';
import {shortDramaPipelineInputSchema} from '../src/creation/production-input.js';
import {deriveDialogueClock} from '../src/creation/dialogue-clock.js';
import {deriveProductionDocument} from '../src/creation/production-document.js';
import {restoreAutomaticDialogueCaption} from '../src/creation/dialogue-caption.js';
import {synchronizeWordingCaptions} from '../src/creation/screenplay-wording.js';
import {qualityRepairInput} from '../src/creation/quality-inputs.js';
import {deriveCreationRepairDocument} from '../src/creation/repair-document.js';
import {productionFixture,digest} from './production-snapshot-fixture.js';
import {productionAuthoringFixture} from './production-authoring-fixture.js';
async function fixture(){
 const f=productionFixture(),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),original=structuredClone(f.document);original.shots=[];original.timeline.clips=[];original.artifacts=[];original.audio_tracks=[];
 const third={...f.screenplay.value.scenes[0]!.utterances[0]!,utterance_id:'line_A2'};f.screenplay.value.scenes[0]!.utterances.push(third);f.dialogue.push({...structuredClone(f.dialogue[0]!),utterance_id:third.utterance_id,utterance_digest:digest(third)});
 const cues=f.screenplay.value.scenes[0]!.utterances.map(row=>({utterance_id:row.utterance_id,delivery:'on_screen' as const}));
 f.performances[1]={...structuredClone(f.performances[0]!),shot_id:'S2',dialogue_cues:cues,speaker_targets:[{slot:'left',instance_id:'person_A'},{slot:'right',instance_id:'person_B'}]};f.performances[2]!.dialogue_cues=[];f.performances[2]!.speaker_targets=[];
 input.shots[1]={...structuredClone(input.shots[0]!),shot_id:'S2',dialogue_cues:cues,speaker_targets:f.performances[1].speaker_targets,duration_policy:'auto'};delete input.shots[1].duration_frames;input.shots[2]!.dialogue_cues=[];input.shots[2]!.speaker_targets=[];
 input.screenplay={kind:'inline',value:f.screenplay.value};input.work={id:original.id,revision:original.revision,digest:digest(original)};
 const clock=deriveDialogueClock({schema_version:1,output:input.output,lead_frames:input.lead_frames,tail_frames:input.tail_frames,shots:input.shots.map(row=>({shot_id:row.shot_id,duration_policy:row.duration_policy,duration_frames:row.duration_frames,utterance_ids:row.dialogue_cues.map(cue=>cue.utterance_id)})),dialogue:f.dialogue}),document=await buildDramaStoryboardDocument({...f,original,input,clock});
 return{...f,input,original,clock,document};
}
it('authors all A/B/A captions and recomputes downstream automatic timing while independently retaining middle custom text',async()=>{
 const f=await fixture(),shot=f.document.shots[1]!;expect(shot.dialogue_captions!.cues.map(row=>row.utterance_id)).toEqual(['line_A','line_B','line_A2']);expect(shot.dialogue_captions!.cues[0]!.text).toBe(shot.dialogue_captions!.cues[2]!.text);
 const custom=applyCreationEdit(f.document,{type:'set_dialogue_caption',expected_revision:f.document.revision,shot_id:'S2',utterance_id:'line_B',text:'Custom B'});custom.audio_tracks.forEach(track=>track.locked=false);f.input.work={id:custom.id,revision:custom.revision,digest:digest(custom)};
 const oldStart=shot.dialogue_captions!.cues[2]!.start_frame;f.dialogue[1]!.measurement.samples+=16000;const clock=deriveDialogueClock({schema_version:1,output:f.input.output,lead_frames:f.input.lead_frames,tail_frames:f.input.tail_frames,shots:f.input.shots.map(row=>({shot_id:row.shot_id,duration_policy:row.duration_policy,duration_frames:row.duration_frames,utterance_ids:row.dialogue_cues.map(cue=>cue.utterance_id)})),dialogue:f.dialogue});
 const rebuilt=await buildDramaStoryboardDocument({...f,original:custom,clock});expect(rebuilt.shots[1]!.dialogue_captions!.cues[1]).toMatchObject({text:'Custom B',text_source:'custom',timing_source:'clock'});expect(rebuilt.shots[1]!.dialogue_captions!.cues[2]!.start_frame).toBeGreaterThan(oldStart);
});
it('preserves explicit custom provenance even with canonical matching text, custom timing independently, and rejects locked conflicts',async()=>{
 const f=await fixture(),before=applyCreationEdit(f.document,{type:'set_dialogue_caption',expected_revision:f.document.revision,shot_id:'S2',utterance_id:'line_B',text:f.document.shots[1]!.dialogue_captions!.cues[1]!.text});
 const cue=before.shots[1]!.dialogue_captions!.cues[0]!;cue.timing_source='custom';cue.duration_frames--;
 const generated=structuredClone(f.document);generated.shots[1]!.dialogue_captions!.cues[1]!.text='new canonical';generated.shots[1]!.dialogue_captions!.cues[0]!.text='new automatic A';
 const result=deriveProductionDocument(before,generated,'caption_rebuild');expect(result.shots[1]!.dialogue_captions!.cues[1]!.text).toBe(before.shots[1]!.dialogue_captions!.cues[1]!.text);expect(result.shots[1]!.dialogue_captions!.cues[0]).toMatchObject({text:'new automatic A',timing_source:'custom',duration_frames:cue.duration_frames});
 before.shots[1]!.locked.caption=true;expect(()=>deriveProductionDocument(before,generated,'caption_locked')).toThrow('locked');
 const ordinary=structuredClone(f.original);ordinary.shots=[{id:'S2',intent:'ordinary',duration_frames:300,candidates:[],caption:'Keep ordinary custom',locked:{visual:false,duration:false,caption:false}}];expect(()=>deriveProductionDocument(ordinary,generated,'caption_migration')).toThrow('migration_conflict');
});
it('preserves locked caption absence and exact continuity pins through silent storyboard projection', async () => {
 const f=await fixture(),original=structuredClone(f.original),ref=f.storyboards[0]!.media;
 const pin={id:'cast_ref',kind:'character' as const,artifact:{id:'original_ref',revision:0},locked:true};
 const visual={pin_id:pin.id,role:'reference_image' as const};
 original.artifacts.push({...pin.artifact,kind:'image',content:ref,digest:ref.digest,dependencies:[]});
 original.continuity={schema_version:1,visual_pins:[pin],voice_pins:[],requirements:[
  {id:'cast',kind:'character',shot_ids:['S1','S2'],invariants:'Use the exact cast reference.',visual_inputs:[visual]},
 ]};
 original.shots=f.document.shots.slice(0,2).map((shot,index)=>({id:shot.id,intent:shot.intent,duration_frames:shot.duration_frames,
  candidates:[],continuity:{visuals:[visual]},locked:{visual:false,duration:true,caption:index===0}}));
 f.input.work={id:original.id,revision:original.revision,digest:digest(original)};
 const storyboard=await buildDramaStoryboardDocument({...f,original});
 expect(storyboard.continuity).toEqual(original.continuity);
 expect(storyboard.shots.slice(0,2).map(shot=>shot.continuity)).toEqual(original.shots.map(shot=>shot.continuity));
 expect(storyboard.shots[0]!.locked.caption).toBe(true);
 expect(storyboard.shots[0]!.caption).toBeUndefined();
 expect(storyboard.shots[0]!.dialogue_captions?.cues).toEqual([]);
 expect(storyboard.artifacts).toContainEqual(original.artifacts[0]);
});
it('restores only requested automatic fields from measured canonical owner inputs, refusing forged clock or client automatic flags',async()=>{
 const f=await fixture(),custom=applyCreationEdit(f.document,{type:'set_dialogue_caption',expected_revision:f.document.revision,shot_id:'S2',utterance_id:'line_B',text:'custom',timing:{start_frame:82,duration_frames:100}}),intent={shot_id:'S2',utterance_id:'line_B',expected_revision:custom.revision,fields:['text'] as ('text'|'timing')[]},authority={screenplay:f.screenplay.value,characters:f.characters,mode:'native' as const,clock:f.clock,dialogue:f.dialogue};
 const text=await restoreAutomaticDialogueCaption(custom,intent,authority);expect(text.shots[1]!.dialogue_captions!.cues[1]).toMatchObject({text:f.screenplay.value.scenes[0]!.utterances[1]!.text,text_source:'screenplay',timing_source:'custom',start_frame:82,duration_frames:100});
 const both=await restoreAutomaticDialogueCaption(custom,{...intent,fields:['text','timing']},authority);expect(both.shots[1]!.dialogue_captions).toEqual(f.document.shots[1]!.dialogue_captions);
 const clock=structuredClone(f.clock);clock.placements[1]!.offset_frames++;await expect(restoreAutomaticDialogueCaption(custom,intent,{...authority,clock})).rejects.toThrow();await expect(restoreAutomaticDialogueCaption(custom,{...intent,text:'forged'} as never,authority)).rejects.toThrow();
 expect(()=>applyCreationEdit(custom,{type:'set_dialogue_caption',expected_revision:custom.revision,shot_id:'S2',utterance_id:'line_B',text:'forged',text_source:'screenplay'} as never)).toThrow();
});
it('synchronizes only matching automatic cues and detects locked canonical text changes before synthesis',async()=>{
 const f=await fixture(),old=f.screenplay.value,next=structuredClone(old);next.scenes[0]!.utterances[1]!.text='updated B';const shot=f.document.shots[1]!,cues=shot.dialogue_captions!.cues;
 expect(synchronizeWordingCaptions(f.document,old,next)[1]!.dialogue_captions!.cues[1]!.text).toBe('updated B');expect(synchronizeWordingCaptions(f.document,old,next)[1]!.dialogue_captions!.cues[2]).toEqual(cues[2]);
 shot.locked.caption=true;expect(()=>synchronizeWordingCaptions(f.document,old,next)).toThrow('locked');cues[1]!.text_source='custom';expect(synchronizeWordingCaptions(f.document,old,next)[1]!.dialogue_captions!.cues[1]!.text).toBe(cues[1]!.text);
});
it('repairs exact dialogue cue identities with text and timing independent, including a 128-character utterance id',async()=>{
 const f=await fixture(),target={kind:'cue' as const,id:'dialogue:line_B'},cue=f.document.shots[1]!.dialogue_captions!.cues[1]!;
 expect(qualityRepairInput(f.document,'placeholder-copy',target)).toEqual({category:'placeholder-copy',target,text:cue.text});expect(qualityRepairInput(f.document,'text-bounds',target)).toMatchObject({text:cue.text,timing:{start_frame:cue.start_frame,duration_frames:cue.duration_frames}});
 const repaired=deriveCreationRepairDocument(f.document,target,{schema_version:1,kind:'text',text:'repair B'});expect(repaired.shots[1]!.dialogue_captions!.cues[1]).toMatchObject({text:'repair B',text_source:'custom',timing_source:'clock'});expect(repaired.shots[1]!.dialogue_captions!.cues[2]).toEqual(f.document.shots[1]!.dialogue_captions!.cues[2]);
 const timed=deriveCreationRepairDocument(repaired,target,{schema_version:1,kind:'timing',start_frame:cue.start_frame+1,duration_frames:cue.duration_frames-1});expect(timed.shots[1]!.dialogue_captions!.cues[1]).toMatchObject({text:'repair B',timing_source:'custom'});timed.shots[1]!.locked.caption=true;expect(()=>deriveCreationRepairDocument(timed,target,{schema_version:1,kind:'text',text:'forbidden'})).toThrow();expect(creationQualityTargetSchema.parse({kind:'cue',id:`dialogue:${'a'.repeat(128)}`})).toBeTruthy();
 const long=structuredClone(f.document),id='a'.repeat(128),longTarget={kind:'cue' as const,id:`dialogue:${id}`};long.shots[1]!.performance!.dialogue_cues[1]!.utterance_id=id;long.shots[1]!.dialogue_captions!.cues[1]!.utterance_id=id;expect(qualityRepairInput(long,'placeholder-copy',longTarget)).toMatchObject({text:cue.text});expect(deriveCreationRepairDocument(long,longTarget,{schema_version:1,kind:'text',text:'long cue repaired'}).shots[1]!.dialogue_captions!.cues[1]!.text).toBe('long cue repaired');
});
it.each(['text','timing'] as const)('rejects replacing a whole unlocked shot with %s customization even when its utterances and canonical audio are unchanged',async field=>{
 const f=await fixture(),shot=f.document.shots[1]!,middle=shot.dialogue_captions!.cues[1]!,before=applyCreationEdit(f.document,{type:'set_dialogue_caption',expected_revision:f.document.revision,shot_id:shot.id,utterance_id:middle.utterance_id,...(field==='text'?{text:middle.text}:{timing:{start_frame:middle.start_frame+1,duration_frames:middle.duration_frames-1}})}),generated=structuredClone(f.document);
 expect(before.shots[1]!.locked).toEqual({visual:false,duration:false,caption:false});
 generated.shots[1]!.id='replacement_S2';generated.shots[1]!.performance!.shot_id='replacement_S2';for(const clip of generated.timeline.clips)if(clip.shot_id==='S2')clip.shot_id='replacement_S2';
 expect(generated.audio_tracks).toEqual(before.audio_tracks);expect(generated.shots[1]!.performance!.dialogue_cues).toEqual(before.shots[1]!.performance!.dialogue_cues);
 const original=structuredClone(before),candidate=structuredClone(generated);
 expect(()=>deriveProductionDocument(before,generated,'caption_replaced_shot')).toThrow('production_document_caption_rescope_conflict');expect(before).toEqual(original);expect(generated).toEqual(candidate);
});
it.each(['ordinary authored caption',''])('rejects removing an unlocked ordinary shot with an explicitly authored caption %j',async caption=>{
 const f=await fixture(),before=structuredClone(f.document),ordinary=before.shots[1]!;delete ordinary.performance;delete ordinary.dialogue_captions;ordinary.caption=caption;
 const generated=structuredClone(f.document);generated.shots[1]!.id='replacement_S2';generated.shots[1]!.performance!.shot_id='replacement_S2';for(const clip of generated.timeline.clips)if(clip.shot_id==='S2')clip.shot_id='replacement_S2';
 expect(ordinary.locked).toEqual({visual:false,duration:false,caption:false});expect(generated.audio_tracks).toEqual(before.audio_tracks);
 expect(()=>deriveProductionDocument(before,generated,'ordinary_caption_removed_shot')).toThrow('production_document_caption_rescope_conflict');expect(ordinary.caption).toBe(caption);
});
