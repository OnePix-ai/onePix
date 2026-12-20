import {z} from "zod";
import {videoCreationDocumentSchema,screenplaySchema,shotPerformanceSchema,dialogueAudioBindingSchema,productionSnapshotSchema,type VideoCreationDocumentV2} from "@onepix/domain";
import {shortDramaPipelineInputSchema,validateShortDramaScreenplay,deriveShortDramaDialogueClock} from "./production-input.js";
import {dialogueClockSchema,type DialogueClockV2} from "./dialogue-clock.js";
import {canonicalCreationValue} from "./canonical-value.js";
import {productionValueDigest} from "./production-references.js";
import {resolveShotDialogue,resolveMeasuredShotDialogue} from "./shot-dialogue.js";
import {captionFramesForShot} from "./dialogue-caption.js";
import {deriveProductionDocument} from "./production-document.js";
import {resolveDramaOverlays} from "./drama-presentation.js";
const schema=z.object({original:videoCreationDocumentSchema,input:shortDramaPipelineInputSchema,screenplay:z.object({value:screenplaySchema}).passthrough(),clock:dialogueClockSchema,performances:z.array(shotPerformanceSchema),dialogue:z.array(dialogueAudioBindingSchema),storyboards:productionSnapshotSchema.shape.storyboards}).strict();
type Input=z.input<typeof schema>;
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
function revisedDramaOverlays(original:VideoCreationDocumentV2, clock:DialogueClockV2) {
 const overlays = new Map<string, NonNullable<VideoCreationDocumentV2["shots"][number]["overlays"]>>();
 for (const shot of original.shots) {
  if (!shot.overlays?.length) continue;
  const timing = clock.shots.find(row => row.shot_id === shot.id);
  if (!timing || shot.overlays.some(cue => cue.start_frame + cue.duration_frames > timing.duration_frames)) {
   throw Error("drama_revision_overlay_timing");
  }
  overlays.set(shot.id, shot.overlays);
 }
 return overlays;
}
/** One authored video and one measured clock. Native hosts independently authenticate every retained media reference. */
export async function buildDramaStoryboardDocument(raw:Input):Promise<VideoCreationDocumentV2>{
 const {original,input,screenplay,clock,performances,dialogue,storyboards}=schema.parse({original:raw.original,input:raw.input,screenplay:raw.screenplay,clock:raw.clock,performances:raw.performances,dialogue:raw.dialogue,storyboards:raw.storyboards});
 if(input.work.id!==original.id||input.work.revision!==original.revision||input.work.digest!==await productionValueDigest(original))throw Error("drama_document_original_work");validateShortDramaScreenplay(input,screenplay.value);
 const measured=deriveShortDramaDialogueClock(input,dialogue);
 if(!same(measured,clock)||performances.length!==input.shots.length||storyboards.length!==input.shots.length||performances.some((row,index)=>row.shot_id!==input.shots[index]?.shot_id||!same(row.dialogue_cues,input.shots[index]?.dialogue_cues)))throw Error("drama_document_original_clock");
 const overlays = original.production?.recipe.id === "short-drama" && original.production.snapshot
  ? revisedDramaOverlays(original, clock)
  : resolveDramaOverlays(input.presentation, original, screenplay.value, clock.shots);
 const artifacts:VideoCreationDocumentV2["artifacts"]=[],shots:VideoCreationDocumentV2["shots"]=[],clips:VideoCreationDocumentV2["timeline"]["clips"]=[],audio:VideoCreationDocumentV2["audio_tracks"]=[],lines=screenplay.value.scenes.flatMap(scene=>scene.utterances);
 for(const [index,performance]of performances.entries()){
  const board=storyboards[index]!,timing=clock.shots[index]!;if(board.shot_id!==performance.shot_id)throw Error("drama_document_original_storyboard");const logical={id:`board_${index}`,revision:0};
  artifacts.push({...logical,kind:"image",content:board.media,digest:board.media.digest,dependencies:[]});
  const resolved=resolveShotDialogue(performance,screenplay.value,input.characters,timing.native_audio?"original":input.video.dialogue_route),measuredDialogue=await resolveMeasuredShotDialogue(resolved,performance.shot_id,clock,dialogue),frames=captionFramesForShot(timing,measuredDialogue.map(row=>row.placement));
  const shotOverlays = overlays.get(performance.shot_id);
  shots.push({id:performance.shot_id,intent:performance.action,performance,...(shotOverlays ? {overlays:shotOverlays} : {}),dialogue_captions:{schema_version:1,cues:resolved.map((row,index)=>({...frames[index]!,text:row.utterance.text,text_source:"screenplay" as const,timing_source:"clock" as const}))},duration_frames:timing.duration_frames,candidates:[logical],selected_visual:logical,visual_motion:{kind:"still"},locked:{visual:false,duration:input.shots[index]!.duration_policy==="locked",caption:false}});
  clips.push({id:`clip_${index}`,shot_id:performance.shot_id,artifact:logical,start_frame:timing.start_frame,duration_frames:timing.duration_frames,source_in_frame:0});
 }
 for(const placement of clock.placements){
  const binding=dialogue.find(row=>row.utterance_id===placement.utterance_id)!,line=lines.find(row=>row.utterance_id===placement.utterance_id)!,character=input.characters.find(row=>row.role_id===line.role_id);if(!character||binding.utterance_digest!==await productionValueDigest(line)||binding.character_binding_digest!==await productionValueDigest(character)||!same(binding.voice,character.voice)||!same(placement.canonical_audio,binding.canonical_audio))throw Error("drama_document_dialogue_binding");
  const logical={id:`speech_${placement.utterance_id}`,revision:0};artifacts.push({...logical,kind:"audio",content:binding.canonical_audio,digest:binding.canonical_audio.digest,dependencies:[]});let track=audio.find(row=>row.id===`dialogue_${line.role_id}`);if(!track){track={id:`dialogue_${line.role_id}`,role:"dialogue",locked:true,clips:[]};audio.push(track);}track.clips.push({id:`dialogue_${line.utterance_id}`,artifact:logical,start_frame:placement.start_frame,duration_frames:placement.duration_frames,source_in_frame:0,gain:1,sample_timing:{sample_rate:48000,start_sample:placement.start_sample,duration_samples:placement.duration_samples,source_in_sample:0},dialogue_binding:{schema_version:1,utterance_id:line.utterance_id,role_id:line.role_id,binding_digest:await productionValueDigest(binding)}});
 }
 // Original continuity and its artifacts are restored together by deriveProductionDocument.
 const {continuity:_continuity,...generatedBase}=original;
 const generated=videoCreationDocumentSchema.parse({...generatedBase,revision:0,artifacts,shots,timeline:{clips},audio_tracks:audio,brief:{...original.brief,output:clock.output}});
 // This owner-authenticated projection shows real first-frame images, before
 // native motion exists. Final delivery restores intent from the original work.
 const storyboardIntent=videoCreationDocumentSchema.parse({...original,shots:original.shots.map(shot=>{if(shot.visual_requirement?.motion!=="required")return shot;const {visual_requirement:_finalRequirement,...draft}=shot;return draft;})});
 return deriveProductionDocument(storyboardIntent,generated,`drama_${(await productionValueDigest([input.work,storyboards,dialogue])).slice(0,24)}`);
}
