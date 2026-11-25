import {pipelineAuthoringSchema} from "./pipeline-authoring.js";
import { z } from "zod";
import { lockedNarrationShotIds,videoCreationDocumentSchema, creationArtifactRevisionRefSchema, sha256Schema } from "@onepix/domain";
import { productionPhaseDraftSchema, productionPhaseTargets, type ProductionPhaseDraft } from "./production-phase.js";
import { productionPhasePolicySchema, productionPhaseTargetSealSchema } from "./production-phase-policy.js";
import { canonicalCreationValue } from "./contracts.js";
import { CreationSessionError } from "./contracts.js";
import { ProductionProjectionViolation } from "./production-projection-violation.js";
import { assertCreationProposal } from "./session-service.js";
const id=z.string().min(1).max(128),same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export const productionPlanSchema=z.object({
 schema_version:z.literal(1),phase_id:id,request_digest:sha256Schema,checkpoint_digest:sha256Schema,
 policy_digest:sha256Schema,target_seal_digest:sha256Schema,parent_allowance_digest:sha256Schema,
 prepared_document_digest:sha256Schema,work:z.object({id,revision:z.number().int().nonnegative(),digest:sha256Schema}).strict(),
 feedback_event_ids:z.array(id).max(64),effective:productionPhaseDraftSchema,document:videoCreationDocumentSchema,
 source_overrides:z.array(z.object({shot_id:id,artifact:creationArtifactRevisionRefSchema}).strict()).max(64),
}).strict();
export type ProductionPlan=z.infer<typeof productionPlanSchema>;
const inputSchema=z.object({phase_id:id,request_digest:sha256Schema,checkpoint_digest:sha256Schema,canonical:productionPhaseDraftSchema,prepared:videoCreationDocumentSchema,current:videoCreationDocumentSchema,policy:productionPhasePolicySchema,target_seal:productionPhaseTargetSealSchema,parent_allowance_digest:sha256Schema,feedback_event_ids:z.array(id).max(64)}).strict();
/** Pure projection after the host authenticates current feedback and original target authority. */
const projectionInputSchema=inputSchema.omit({phase_id:true,checkpoint_digest:true,parent_allowance_digest:true});
export function validateProductionProjection(raw:z.infer<typeof projectionInputSchema>,digest:(value:unknown)=>string){
 const parsed=projectionInputSchema.safeParse(raw);
 if(!parsed.success)throw new ProductionProjectionViolation("production_plan_projection_invalid");
 const input=parsed.data,{canonical,prepared,current,policy,target_seal}=input;
 if(target_seal.request_digest!==input.request_digest||target_seal.policy_digest!==digest(policy)||target_seal.draft_digest!==digest(prepared)||!same(target_seal.targets,productionPhaseTargets(prepared)))throw new ProductionProjectionViolation("production_plan_original_target_seal_mismatch");
 if(current.id!==prepared.id||current.shots.length!==prepared.shots.length||current.shots.some((shot,index)=>shot.id!==canonical.shots[index]?.id)||productionPhaseTargets(current).some(target=>!target_seal.targets.some(original=>same(original,target))))throw new ProductionProjectionViolation("production_plan_target_expansion_denied");
 if(current.shots.some((shot,index)=>!same(shot.candidates,prepared.shots[index]?.candidates)))throw new ProductionProjectionViolation("production_plan_candidate_pins_changed");
 if(!same(current.continuity,prepared.continuity)||current.shots.some((shot,index)=>!same(shot.continuity,prepared.shots[index]?.continuity)))throw new ProductionProjectionViolation("production_plan_continuity_pins_changed");
 // A feedback projection can format the admitted faces. Font resources come from the original work.
 if(!same(current.resource_bindings,prepared.resource_bindings)||
    !same(current.style_selection?.title_font_pin,prepared.style_selection?.title_font_pin)||
    !same(current.style_selection?.subtitle_font_pin,prepared.style_selection?.subtitle_font_pin))throw new ProductionProjectionViolation("production_plan_resource_pins_changed");
 if(!same(current.brief.output,canonical.output))throw new ProductionProjectionViolation("production_plan_original_output_changed");
 const changed=!same({...current,revision:prepared.revision},prepared);
 if(changed&&!input.feedback_event_ids.length)throw new ProductionProjectionViolation("production_plan_feedback_authority_required");
 if(current.revision<prepared.revision)throw new ProductionProjectionViolation("production_plan_stale_work");
 if(changed)try{assertCreationProposal(prepared,{...current,revision:prepared.revision+1});}catch(error){if(error instanceof CreationSessionError&&error.code==="INVALID_STATE")throw new ProductionProjectionViolation("production_plan_proposal_invalid",error.message);throw error;}
 const remedies=new Set(policy.automatic_repair.remedies),source_overrides:ProductionPlan["source_overrides"]=[];
 const authoredInput=canonical.context.input,authoring=typeof authoredInput==="object"&&authoredInput!==null&&!Array.isArray(authoredInput)?pipelineAuthoringSchema.safeParse(authoredInput.authoring):undefined;
 const shots:ProductionPhaseDraft["shots"]=current.shots.map((shot,index)=>{
  const before=prepared.shots[index]!,original=canonical.shots[index]!,clip=current.timeline.clips[index]!,oldClip=prepared.timeline.clips[index]!;
  const cues=shot.dialogue_captions?.cues,oldCues=before.dialogue_captions?.cues;
  if(!same(cues?.map(cue=>cue.utterance_id),oldCues?.map(cue=>cue.utterance_id))||!same(shot.performance?.dialogue_cues,before.performance?.dialogue_cues))throw new ProductionProjectionViolation("production_plan_target_expansion_denied","production_plan_dialogue_coverage_changed");
  const cueTextChanged=cues?.some((cue,i)=>cue.text!==oldCues![i]!.text||cue.text_source!==oldCues![i]!.text_source);
  const cueTimingChanged=cues?.some((cue,i)=>cue.start_frame!==oldCues![i]!.start_frame||cue.duration_frames!==oldCues![i]!.duration_frames||cue.timing_source!==oldCues![i]!.timing_source);
  if(shot.intent!==before.intent||shot.caption!==before.caption||!same(shot.narration,before.narration)||cueTextChanged){if(!remedies.has("text"))throw new ProductionProjectionViolation("production_plan_text_not_admitted");}
  if(shot.duration_frames!==before.duration_frames||!same(shot.caption_timing,before.caption_timing)||clip.start_frame!==oldClip.start_frame||cueTimingChanged){if(!remedies.has("timing"))throw new ProductionProjectionViolation("production_plan_timing_not_admitted");}
  if(cues?.some((cue,i)=>cue.text_source==="screenplay"&&(cue.text!==oldCues![i]!.text||cue.text_source!==oldCues![i]!.text_source)))throw new ProductionProjectionViolation("production_plan_text_not_admitted","production_plan_dialogue_text_provenance_changed");
  if(cues?.some((cue,i)=>cue.timing_source==="clock"&&(cue.start_frame!==oldCues![i]!.start_frame||cue.duration_frames!==oldCues![i]!.duration_frames||cue.timing_source!==oldCues![i]!.timing_source)))throw new ProductionProjectionViolation("production_plan_timing_not_admitted","production_plan_dialogue_timing_provenance_changed");
  if(clip.source_in_frame!==oldClip.source_in_frame&&!remedies.has("trim"))throw new ProductionProjectionViolation("production_plan_trim_not_admitted");
  if(!same(shot.selected_visual,before.selected_visual)){
   if(!remedies.has("source-selection")||!shot.selected_visual||!before.candidates.some(ref=>same(ref,shot.selected_visual)))throw new ProductionProjectionViolation("production_plan_source_not_admitted");
   const selected=current.artifacts.find(artifact=>same({id:artifact.id,revision:artifact.revision},shot.selected_visual));
   if(!selected||"placeholder" in selected&&selected.placeholder)throw new ProductionProjectionViolation("production_plan_placeholder_selection_denied");
   source_overrides.push({shot_id:shot.id,artifact:shot.selected_visual});
  }
  if(canonical.pipeline_id==="short-drama"&&shot.narration!==undefined)throw new ProductionProjectionViolation("production_plan_drama_narration_not_canonical");
  const narration=canonical.pipeline_id==="short-drama"?undefined:shot.narration??original.narration??(original.text?{schema_version:1 as const,parts:[original.text]}:undefined);
  if(!same(shot.narration,before.narration)&&lockedNarrationShotIds(prepared).includes(shot.id))throw new ProductionProjectionViolation("production_plan_narration_locked",`production_plan_narration_locked:${shot.id}`);
  const preparedVisual=prepared.artifacts.find(value=>same({id:value.id,revision:value.revision},before.selected_visual));
  const currentVisual=current.artifacts.find(value=>same({id:value.id,revision:value.revision},shot.selected_visual));
  // A labelled rough-cut camera treatment cannot replace the original final
  // video generation strategy. Real selected-source feedback remains unchanged.
  const originalKind=authoring?.success?(authoring.data.shots?authoring.data.shots.find(value=>value.id===shot.id)?.visual_kind:authoring.data.visual_kind):undefined;
  const finalMotion=original.visual_motion??(!original.source&&originalKind==="video"?{kind:"native_video" as const}:undefined);
  const previewMotion=finalMotion?.kind==="native_video"&&preparedVisual&&"placeholder" in preparedVisual&&preparedVisual.placeholder&&currentVisual&&"placeholder" in currentVisual&&currentVisual.placeholder&&same(shot.selected_visual,before.selected_visual);
  return {...original,...(narration?{narration}:{}),...(shot.intent!==before.intent?{visual_prompt:shot.intent}:{}),text:narration?.parts.join(" ")??original.text,duration_frames:shot.duration_frames,source_in_frame:clip.source_in_frame,...(previewMotion?{visual_motion:finalMotion}:{}),...(!previewMotion&&!same(shot.visual_motion,before.visual_motion)&&shot.visual_motion?{visual_motion:shot.visual_motion}:{})};
 });
 if(!same(current.audio_tracks,prepared.audio_tracks)&&!remedies.has("mix"))throw new ProductionProjectionViolation("production_plan_mix_not_admitted");
 const effective=productionPhaseDraftSchema.safeParse({...canonical,title:current.brief.title,objective:current.brief.objective,shots});
 if(!effective.success)throw new ProductionProjectionViolation("production_plan_effective_draft_invalid");
 return {effective:effective.data,document:current,source_overrides,feedback_event_ids:input.feedback_event_ids};
}
export function buildProductionPlan(raw:z.infer<typeof inputSchema>,digest:(value:unknown)=>string):ProductionPlan{
 const input=inputSchema.parse(raw),{phase_id:_phase,checkpoint_digest:_checkpoint,parent_allowance_digest:_allowance,...projection}=input;
 const {effective,source_overrides}=validateProductionProjection(projection,digest),{current,prepared,policy,target_seal}=input;
 return productionPlanSchema.parse({schema_version:1,phase_id:input.phase_id,request_digest:input.request_digest,checkpoint_digest:input.checkpoint_digest,policy_digest:digest(policy),target_seal_digest:digest(target_seal),parent_allowance_digest:input.parent_allowance_digest,prepared_document_digest:digest(prepared),work:{id:current.id,revision:current.revision,digest:digest(current)},feedback_event_ids:input.feedback_event_ids,effective,document:current,source_overrides});
}
