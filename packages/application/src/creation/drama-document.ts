import {z} from "zod";
import {videoCreationDocumentSchema,screenplaySchema,shotPerformanceSchema,dialogueAudioBindingSchema,productionSnapshotSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import {shortDramaPipelineInputSchema,validateShortDramaScreenplay} from "./production-input.js";
import {dialogueClockSchema,deriveDialogueClock} from "./dialogue-clock.js";
import {canonicalCreationValue} from "./canonical-value.js";
import {productionValueDigest} from "./production-references.js";
import {deriveProductionDocument} from "./production-document.js";
const schema=z.object({original:videoCreationDocumentSchema,input:shortDramaPipelineInputSchema,screenplay:z.object({value:screenplaySchema}).passthrough(),clock:dialogueClockSchema,performances:z.array(shotPerformanceSchema),dialogue:z.array(dialogueAudioBindingSchema),storyboards:productionSnapshotSchema.shape.storyboards}).strict();
type Input=z.input<typeof schema>;
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** One authored video and one measured clock. Native hosts independently authenticate every retained media reference. */
export async function buildDramaStoryboardDocument(raw:Input):Promise<VideoCreationDocumentV2>{
 const {original,input,screenplay,clock,performances,dialogue,storyboards}=schema.parse({original:raw.original,input:raw.input,screenplay:raw.screenplay,clock:raw.clock,performances:raw.performances,dialogue:raw.dialogue,storyboards:raw.storyboards});
 if(input.work.id!==original.id||input.work.revision!==original.revision||input.work.digest!==await productionValueDigest(original))throw Error("drama_document_original_work");validateShortDramaScreenplay(input,screenplay.value);
 const measured=deriveDialogueClock({schema_version:1,output:input.output,lead_frames:input.lead_frames,tail_frames:input.tail_frames,shots:input.shots.map(row=>({shot_id:row.shot_id,duration_policy:row.duration_policy,...(row.duration_frames===undefined?{}:{duration_frames:row.duration_frames}),utterance_ids:row.utterance_ids})),dialogue});
 if(!same(measured,clock)||performances.length!==input.shots.length||storyboards.length!==input.shots.length||performances.some((row,index)=>row.shot_id!==input.shots[index]?.shot_id||!same(row.utterance_ids,input.shots[index]?.utterance_ids)))throw Error("drama_document_original_clock");
 const artifacts:VideoCreationDocumentV2["artifacts"]=[],shots:VideoCreationDocumentV2["shots"]=[],clips:VideoCreationDocumentV2["timeline"]["clips"]=[],audio:VideoCreationDocumentV2["audio_tracks"]=[],lines=screenplay.value.scenes.flatMap(scene=>scene.utterances);
 for(const [index,performance]of performances.entries()){
  const board=storyboards[index]!,timing=clock.shots[index]!;if(board.shot_id!==performance.shot_id)throw Error("drama_document_original_storyboard");const logical={id:`board_${index}`,revision:0};
  artifacts.push({...logical,kind:"image",content:board.media,digest:board.media.digest,dependencies:[]});
  const line=performance.utterance_ids[0]?lines.find(row=>row.utterance_id===performance.utterance_ids[0]):undefined,placement=line?clock.placements.find(row=>row.utterance_id===line.utterance_id):undefined;
  shots.push({id:performance.shot_id,intent:performance.action,performance,duration_frames:timing.duration_frames,candidates:[logical],selected_visual:logical,visual_motion:{kind:"still"},locked:{visual:false,duration:input.shots[index]!.duration_policy==="locked",caption:false},...(line?{caption:line.text,caption_timing:{start_frame:placement!.offset_frames,duration_frames:placement!.duration_frames}}:{})});
  clips.push({id:`clip_${index}`,shot_id:performance.shot_id,artifact:logical,start_frame:timing.start_frame,duration_frames:timing.duration_frames,source_in_frame:0});
 }
 for(const placement of clock.placements){
  const binding=dialogue.find(row=>row.utterance_id===placement.utterance_id)!,line=lines.find(row=>row.utterance_id===placement.utterance_id)!,character=input.characters.find(row=>row.role_id===line.role_id);if(!character||binding.utterance_digest!==await productionValueDigest(line)||binding.character_binding_digest!==await productionValueDigest(character)||!same(binding.voice,character.voice)||!same(placement.canonical_audio,binding.canonical_audio))throw Error("drama_document_dialogue_binding");
  const logical={id:`speech_${placement.utterance_id}`,revision:0};artifacts.push({...logical,kind:"audio",content:binding.canonical_audio,digest:binding.canonical_audio.digest,dependencies:[]});let track=audio.find(row=>row.id===`dialogue_${line.role_id}`);if(!track){track={id:`dialogue_${line.role_id}`,role:"dialogue",locked:true,clips:[]};audio.push(track);}track.clips.push({id:`dialogue_${line.utterance_id}`,artifact:logical,start_frame:placement.start_frame,duration_frames:placement.duration_frames,source_in_frame:0,gain:1,sample_timing:{sample_rate:48000,start_sample:placement.start_sample,duration_samples:placement.duration_samples,source_in_sample:0},dialogue_binding:{schema_version:1,utterance_id:line.utterance_id,role_id:line.role_id,binding_digest:await productionValueDigest(binding)}});
 }
 const generated=videoCreationDocumentSchema.parse({...original,revision:0,artifacts,shots,timeline:{clips},audio_tracks:audio,brief:{...original.brief,output:clock.output}});
 const automaticCaptionTiming=performances.filter(performance=>{const line=lines.find(row=>row.utterance_id===performance.utterance_ids[0]),shot=original.shots.find(row=>row.id===performance.shot_id),clip=line&&original.audio_tracks.flatMap(track=>track.clips).find(row=>row.dialogue_binding?.utterance_id===line.utterance_id),visual=original.timeline.clips.find(row=>row.shot_id===performance.shot_id);return line&&shot&&!shot.locked.caption&&shot.caption===line.text&&clip&&visual&&shot.caption_timing?.start_frame===clip.start_frame-visual.start_frame&&shot.caption_timing.duration_frames===clip.duration_frames;}).map(row=>row.shot_id);
 // This owner-authenticated projection shows real first-frame images, before
 // native motion exists. Final delivery restores intent from the original work.
 const storyboardIntent=videoCreationDocumentSchema.parse({...original,shots:original.shots.map(shot=>{if(shot.visual_requirement?.motion!=="required")return shot;const {visual_requirement:_finalRequirement,...draft}=shot;return draft;})});
 return deriveProductionDocument(storyboardIntent,generated,`drama_${(await productionValueDigest([input.work,storyboards,dialogue])).slice(0,24)}`,[],undefined,undefined,automaticCaptionTiming);
}
