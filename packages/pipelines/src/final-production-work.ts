import {canonicalCreationValue,deriveProductionDocument,productionPlanSchema,type ProductionPlan} from "@onepix/application";
import {lockedNarrationShotIds,creationDocumentSchema,type CreationArtifactRevisionRef,type CreationDocumentV1} from "@onepix/domain";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Final facts join the sealed work; physical copies retain their immutable logical originals. */
export function finalProductionWork(raw:CreationDocumentV1,sealed:ProductionPlan|undefined,_prepared?:CreationDocumentV1):CreationDocumentV1{
 if(!sealed)return raw;
 const plan=productionPlanSchema.parse(sealed),before=plan.document;
 if(!same(raw.brief.output,plan.effective.output)||raw.shots.length!==before.shots.length||raw.shots.some((shot,index)=>shot.id!==plan.effective.shots[index]!.id||shot.intent!==plan.effective.shots[index]!.text||shot.duration_frames!==plan.effective.shots[index]!.duration_frames))throw Error("production_final_target_mismatch");
 const copies:{generated:CreationArtifactRevisionRef;original:CreationArtifactRevisionRef}[]=[];
 const locked=new Set(lockedNarrationShotIds(before));
 const shots=raw.shots.map((shot,index)=>{
  const current=before.shots[index]!,original=plan.effective.shots[index]!.source,selected=plan.source_overrides.find(value=>value.shot_id===shot.id)?.artifact??(original?.kind==="creation-work"?original.original:undefined);
  if(selected){if(!shot.selected_visual)throw Error("production_final_source_missing");const existing=copies.find(value=>same(value.generated,shot.selected_visual));if(existing&&!same(existing.original,selected))throw Error("production_final_source_conflict");if(!existing)copies.push({generated:shot.selected_visual,original:selected});}
  const caption=current.caption;
  const {caption:_caption,caption_timing:_timing,recipe:_recipe,narration:_narration,...base}=shot;
  const narration=locked.has(shot.id)?current.narration:plan.effective.shots[index]!.narration;
  return {...base,intent:current.intent,...(narration?{narration}:{}),...(caption!==undefined?{caption}:{}),...(current.caption_timing?{caption_timing:current.caption_timing}:{}),...(current.recipe?{recipe:current.recipe}:{})};
 });
 const document=creationDocumentSchema.parse({...raw,brief:{...before.brief,title:plan.effective.title,objective:plan.effective.objective},shots,resource_bindings:before.resource_bindings});
 const expected=plan.effective.shots.map(shot=>({shot_id:shot.id,parts:shot.narration?.parts.length===0?[]:plan.effective.pipeline_id==="standard"?[shot.text]:shot.narration?.parts??[shot.text]}));
 const required=before.shots.filter(shot=>!locked.has(shot.id)&&(shot.narration?.parts.length===0||_prepared&&!same(shot.narration,_prepared.shots.find(original=>original.id===shot.id)?.narration))).map(shot=>shot.id);
 return deriveProductionDocument(before,document,`${plan.phase_id}_final`,copies,{expected,required});
}
