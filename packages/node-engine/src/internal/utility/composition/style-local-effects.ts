import {canonicalCreationValue,pinnedStyleSelection,styleLocalEffectsReportSchema,type ResolvedStylePlanV1,type StyleLocalEffectsReport} from "@onepix/application";
import {compositionSceneSchema} from "@onepix/media";
import type {VideoCreationDocumentV2} from "@onepix/domain";
import {compositionDigest} from "../media/creation-composition-authority.js";
import type {VerifiedCompositionPublication} from "../media/composition-execution-service.js";
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
/** Projection after original composition verification; never grants execution or assesses visual similarity. */
export function localStyleExecutionReport(plan:ResolvedStylePlanV1,document:VideoCreationDocumentV2,result:VerifiedCompositionPublication):StyleLocalEffectsReport {
 const {digest,...body}=plan;
 if(digest!==compositionDigest(body)||result.binding.task_id!==plan.task_id||!same(result.binding.document,document)||!same(document.style_selection,pinnedStyleSelection(plan))||!same(result.video.evidence.work,{id:document.id,revision:document.revision}))throw Error("Style local report differs from the original verified composition");
 const scenes=result.binding.scenes.map(scene=>compositionSceneSchema.parse(scene));
 const clips=[...document.timeline.clips].sort((a,b)=>a.start_frame-b.start_frame);
 const shots=plan.shots.map(style=>{
  const shot=document.shots.find(shot=>shot.id===style.shot_id),scene=scenes.find(scene=>scene.shot_id===style.shot_id);
  if(!shot||!scene)throw Error("Style local report has no verified shot scene");
  const effects:StyleLocalEffectsReport["shots"][number]["effects"]=[{path:"layout",importance:"required",execution:"applied",mechanism:"local-render",reason:"Exact selected layout compiled into the verified composition",visual_assessment:"not-assessed"},...(style.slots.brand.ref?[{path:"brand",importance:"required" as const,execution:"applied" as const,mechanism:"local-render" as const,reason:"Exact selected brand tokens compiled into the verified composition",visual_assessment:"not-assessed" as const}]:[])];
  for(const effect of style.effects){
   if(effect.execution!=="pending"||effect.mechanism!=="local-motion"&&effect.mechanism!=="local-render"){effects.push(effect);continue;}
   const index=clips.findIndex(clip=>clip.shot_id===shot.id),left=clips[index],right=clips[index+1];
   const transition=left&&right&&document.timeline.transitions?.find(value=>value.id===`style_transition_${index}`&&value.left_clip_id===left.id&&value.right_clip_id===right.id&&value.kind===style.transition);
   const applied=effect.path==="camera.motion"?Boolean(style.visual_motion&&same(shot.visual_motion,style.visual_motion)):effect.path==="camera.transition"&&Boolean(transition);
   effects.push({...effect,execution:applied?"applied":"not-applicable",reason:applied?"Style instruction is present in the original job whose composition receipt passed":"An explicit work treatment or protected boundary takes precedence"});
  }
  return {shot_id:shot.id,effects};
 });
 return styleLocalEffectsReportSchema.parse({schema_version:1,kind:"style-local-execution",root:plan.root,task_id:plan.task_id,plan_digest:digest,composition_receipt:result.receipt_ref,output:result.video.artifact,shots,visual_assessment:"not-assessed"});
}
