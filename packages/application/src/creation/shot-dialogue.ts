import {
 characterBindingSchema,screenplaySchema,shotDialogueCueSchema,shotSpeakerTargetSchema,dialogueAudioBindingSchema,
 type CharacterBindingV1,type DialogueUtteranceV1,type DialogueAudioBindingV1,type ScreenplayV1,type ShotPerformanceV2,
} from "@onepix/domain";
import {canonicalCreationValue} from "./canonical-value.js";
import {productionValueDigest} from "./production-references.js";
import {deriveDialogueClock,dialogueClockSchema,type DialogueClockV2} from "./dialogue-clock.js";

export interface ResolvedShotDialogue {
 cue:ShotPerformanceV2["dialogue_cues"][number];
 utterance:DialogueUtteranceV1;
 character:CharacterBindingV1;
 target?:ShotPerformanceV2["speaker_targets"][number];
}
export interface MeasuredShotDialogue extends ResolvedShotDialogue {
 placement:DialogueClockV2["placements"][number];
 binding:DialogueAudioBindingV1;
}
const unique=(ids:readonly string[])=>new Set(ids).size===ids.length;
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);

/** Join original canonical objects; authoring cues never duplicate text, voice, or timing. */
export function resolveShotDialogue(
 shot:Pick<ShotPerformanceV2,"shot_id"|"dialogue_cues"|"speaker_targets"|"visible_instance_ids">,
 screenplay:ScreenplayV1,characters:readonly CharacterBindingV1[],mode:"original"|"native"|"postprocess"|"voiceover",
):ResolvedShotDialogue[]{
 screenplaySchema.parse(screenplay);
 for(const character of characters)characterBindingSchema.parse(character);
 for(const cue of shot.dialogue_cues)shotDialogueCueSchema.parse(cue);
 for(const target of shot.speaker_targets)shotSpeakerTargetSchema.parse(target);
 if(!unique(characters.map(character=>character.role_id))||!unique(characters.map(character=>character.instance_id)))throw Error("shot_dialogue_character_identity_conflict");
 if(shot.dialogue_cues.length>64||!unique(shot.dialogue_cues.map(cue=>cue.utterance_id))||!unique(shot.visible_instance_ids))throw Error("shot_dialogue_cue_identity_conflict");
 if(shot.speaker_targets.length>2||!unique(shot.speaker_targets.map(target=>target.slot))||!unique(shot.speaker_targets.map(target=>target.instance_id))||shot.speaker_targets.some(target=>!shot.visible_instance_ids.includes(target.instance_id)||!characters.some(character=>character.instance_id===target.instance_id)))throw Error("shot_dialogue_target_mismatch");
 const lines=screenplay.scenes.flatMap(scene=>scene.utterances);let previous=-1;
 return shot.dialogue_cues.map(cue=>{
  const index=lines.findIndex(line=>line.utterance_id===cue.utterance_id),utterance=lines[index];
  if(!utterance||index<=previous)throw Error("shot_dialogue_utterance_order_or_identity");previous=index;
  const character=characters.find(character=>character.role_id===utterance.role_id);
  if(!character||mode!=="original"&&!character.voice)throw Error("shot_dialogue_voice_missing");
  const target=mode!=="original"&&mode!=="voiceover"&&cue.delivery==="on_screen"?shot.speaker_targets.find(target=>target.instance_id===character.instance_id):undefined;
  if(mode!=="original"&&mode!=="voiceover"&&cue.delivery==="on_screen"&&(!shot.visible_instance_ids.includes(character.instance_id)||!target))throw Error("shot_dialogue_target_missing");
  return {cue,utterance,character,...(target?{target}:{})};
 });
}

/** Authenticate measured placements against the same canonical utterances, cast and audio. */
export async function resolveMeasuredShotDialogue(
 resolved:readonly ResolvedShotDialogue[],shotId:string,clock:DialogueClockV2,bindings:readonly DialogueAudioBindingV1[],
):Promise<MeasuredShotDialogue[]>{
 dialogueClockSchema.parse(clock);
 for(const binding of bindings)dialogueAudioBindingSchema.parse(binding);
 if(!unique(bindings.map(binding=>binding.utterance_id))||!unique(resolved.map(row=>row.cue.utterance_id)))throw Error("shot_dialogue_measured_identity_conflict");
 const shot=clock.shots.find(shot=>shot.shot_id===shotId),placements=clock.placements.filter(placement=>placement.shot_id===shotId);
 const spoken=shot?.native_audio?[]:resolved.filter(row=>row.cue.utterance_id!==shot?.subtitle_only_utterance_id);
 if(!shot||!same(shot.utterance_ids,resolved.map(row=>row.cue.utterance_id))||placements.length!==spoken.length)throw Error("shot_dialogue_measured_shot_mismatch");
 // Reuse the deterministic clock policy to check every absolute/local sample boundary,
 // frame projection, lead/tail interval, order, canonical reference and total length.
 const expected=deriveDialogueClock({schema_version:1,output:clock.output,lead_frames:clock.lead_frames,tail_frames:clock.tail_frames,
  shots:clock.shots.map(shot=>({shot_id:shot.shot_id,duration_policy:"locked",duration_frames:shot.duration_frames,
   utterance_ids:shot.utterance_ids,padding:shot.padding,native_audio:shot.native_audio,subtitle_only_utterance_id:shot.subtitle_only_utterance_id})),dialogue:bindings});
 if(!same(expected,clock))throw Error("shot_dialogue_measured_clock_mismatch");
 return Promise.all(spoken.map(async(row,index)=>{
  const binding=bindings.find(binding=>binding.utterance_id===row.cue.utterance_id),placement=placements[index];
  if(!binding||!placement||placement.utterance_id!==row.cue.utterance_id||row.utterance.utterance_id!==row.cue.utterance_id||row.utterance.role_id!==row.character.role_id||binding.utterance_digest!==await productionValueDigest(row.utterance)||binding.character_binding_digest!==await productionValueDigest(row.character)||!same(binding.voice,row.character.voice)||!same(binding.canonical_audio,placement.canonical_audio)||binding.measurement.sample_rate!==48000||binding.measurement.channels!==1||binding.measurement.samples!==placement.duration_samples)throw Error("shot_dialogue_measured_binding_mismatch");
  return {...row,binding,placement};
 }));
}
