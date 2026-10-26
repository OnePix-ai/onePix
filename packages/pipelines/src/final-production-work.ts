import {canonicalCreationValue,deriveFinalProductionClock,deriveProductionDocument,finalProductionTimingSchema,productionPlanSchema,type FinalProductionTimingV1,type PipelineAuthoring,type ProductionPlan} from "@onepix/application";
import {lockedNarrationShotIds,videoCreationDocumentSchema,type CreationArtifactRevisionRef,type VideoCreationDocumentV2} from "@onepix/domain";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Final facts join the sealed work; physical copies retain their immutable logical originals. */
export function finalProductionWork(raw:VideoCreationDocumentV2,sealed:ProductionPlan|undefined,_prepared?:VideoCreationDocumentV2,timing?:{proof:FinalProductionTimingV1;authoring?:PipelineAuthoring|undefined}):VideoCreationDocumentV2{
 if(timing&&!sealed)throw Error("final_timing_original_plan_required");
 if(!sealed)return raw;
 const plan=productionPlanSchema.parse(sealed),before=plan.document;
 const proof=timing?finalProductionTimingSchema.parse(timing.proof):undefined;
 if(proof&&(!_prepared||proof.task_id!==plan.effective.task_id||!same(proof.from_work,plan.work)))throw Error("final_timing_original_work_mismatch");
 const clock=proof?deriveFinalProductionClock({task_id:proof.task_id,authoring:timing!.authoring,prepared:_prepared!,plan,sources:proof.sources}):undefined;
 if(!same(raw.brief.output,clock?.output??plan.effective.output)||raw.shots.length!==before.shots.length||raw.shots.some((shot,index)=>shot.id!==plan.effective.shots[index]!.id||shot.intent!==plan.effective.shots[index]!.text||shot.duration_frames!==(clock?.shots[index]!.duration_frames??plan.effective.shots[index]!.duration_frames)))throw Error("production_final_target_mismatch");
 for(const [index,shot] of raw.shots.entries()){
  const selected=raw.artifacts.find(value=>shot.selected_visual&&same({id:value.id,revision:value.revision},shot.selected_visual));
  const requirement=before.shots[index]!.visual_requirement??plan.effective.shots[index]!.visual_requirement;
  if(selected&&"placeholder" in selected&&selected.placeholder)throw Error("production_final_placeholder_denied");
  if(requirement?.motion==="required"&&plan.effective.shots[index]!.visual_motion?.kind==="native_video"&&(selected?.kind!=="video"||shot.visual_motion?.kind!=="native_video"))throw Error("production_final_native_video_required");
 }
 if(clock){
  let start=0;
  const expected=clock.shots.flatMap((shot,index)=>shot.visual_ranges.map((range,part)=>{const result={id:`clip_${index}${part?`_part_${part}`:""}`,shot_id:shot.id,start_frame:start,...range};start+=range.duration_frames;return result;}));
  if(raw.timeline.transitions?.length||raw.timeline.clips.length!==expected.length||expected.some((clip,index)=>!same(clip,Object.fromEntries(Object.entries(raw.timeline.clips[index]!).filter(([key])=>key!=="artifact")))))throw Error("final_timing_visual_range_mismatch");
  const narrated=raw.audio_tracks.filter(track=>track.role==="narration").flatMap(track=>track.clips);
  if(narrated.length!==proof!.sources.filter(source=>source.speech).length)throw Error("final_timing_narration_mismatch");
  let shotStart=0;
  for(const [index,shot]of clock.shots.entries()){
   const source=proof!.sources[index]!,visual=raw.shots[index]!.selected_visual;
   const selected=raw.artifacts.find(artifact=>artifact.id===visual?.id&&artifact.revision===visual.revision);
   if(!selected||selected.digest!==source.visual.artifact.digest||!same(selected.content,source.visual.artifact))throw Error("final_timing_visual_source_mismatch");
   if(source.speech){
    const clips=narrated.filter(clip=>clip.narration_binding?.shot_id===shot.id),clip=clips[0];
    const artifact=clip&&raw.artifacts.find(artifact=>artifact.id===clip.artifact.id&&artifact.revision===clip.artifact.revision);
    if(clips.length!==1||!clip||clip.start_frame!==shotStart||clip.duration_frames!==shot.speech_frames||clip.source_in_frame!==0||!artifact||artifact.digest!==source.speech.artifact.digest||!same(artifact.content,source.speech.artifact))throw Error("final_timing_narration_mismatch");
   }
   shotStart+=shot.duration_frames;
  }
 }
 const copies:{generated:CreationArtifactRevisionRef;original:CreationArtifactRevisionRef}[]=[];
 const locked=new Set(lockedNarrationShotIds(before));
 const shots=raw.shots.map((shot,index)=>{
  const current=before.shots[index]!,original=plan.effective.shots[index]!.source,selected=plan.source_overrides.find(value=>value.shot_id===shot.id)?.artifact??(original?.kind==="creation-work"?original.original:undefined);
  if(selected){if(!shot.selected_visual)throw Error("production_final_source_missing");const existing=copies.find(value=>same(value.generated,shot.selected_visual));if(existing&&!same(existing.original,selected))throw Error("production_final_source_conflict");if(!existing)copies.push({generated:shot.selected_visual,original:selected});}
  const caption=current.caption;
  const {caption:_caption,caption_timing:_timing,recipe:_recipe,narration:_narration,...base}=shot;
  const narration=locked.has(shot.id)?current.narration:plan.effective.shots[index]!.narration;
  const visual_requirement=current.visual_requirement??plan.effective.shots[index]!.visual_requirement;
  return {...base,intent:current.intent,...(visual_requirement?{visual_requirement}:{}),...(narration?{narration}:{}),...(caption!==undefined?{caption}:{}),...(current.caption_timing?{caption_timing:current.caption_timing}:{}),...(current.recipe?{recipe:current.recipe}:{})};
 });
 const document=videoCreationDocumentSchema.parse({...raw,brief:{...before.brief,title:plan.effective.title,objective:plan.effective.objective,...(clock?{output:clock.output}:{})},shots,resource_bindings:before.resource_bindings});
 const expected=plan.effective.shots.map(shot=>({shot_id:shot.id,parts:shot.narration?.parts.length===0?[]:plan.effective.pipeline_id==="standard"?[shot.text]:shot.narration?.parts??[shot.text]}));
 const required=before.shots.filter(shot=>!locked.has(shot.id)&&(shot.narration?.parts.length===0||_prepared&&!same(shot.narration,_prepared.shots.find(original=>original.id===shot.id)?.narration))).map(shot=>shot.id);
 return deriveProductionDocument(before,document,`${plan.phase_id}_final`,copies,{expected,required});
}
