import {z} from "zod";
import {artifactRefSchema,creationArtifactRevisionRefSchema,sha256Schema,type VideoCreationDocumentV2} from "@onepix/domain";
import {compositionRequestSchema} from "./composition-contracts.js";
import {canonicalCreationValue} from "./canonical-value.js";
import type {ProductionPlan} from "./production-plan.js";
const id=z.string().min(1).max(128);
/** Original logical content and its exact destination. Membership alone is not selection authority. */
export const creationArtifactSourceSelectionSchema=z.object({
 kind:z.literal("creation-artifact"),parent_operation_id:id,admission_digest:sha256Schema,
 work:z.object({id,revision:z.number().int().safe().nonnegative(),digest:sha256Schema}).strict(),
 original:creationArtifactRevisionRefSchema,
 artifact:artifactRefSchema.refine(ref=>["image","video","audio"].includes(ref.kind)),
 target:z.discriminatedUnion("role",[
  z.object({role:z.literal("visual"),shot_id:id}).strict(),
  z.object({role:z.literal("continuity"),shot_id:id,pin_id:id,input_role:z.enum(["reference_image","first_frame","last_frame","reference_audio"])}).strict(),
  z.object({role:z.literal("audio"),track_id:id,clip_id:id,audio_role:z.enum(["narration","dialogue","music","source","effect"])}).strict(),
 ]),
 origin:compositionRequestSchema.shape.origins.element,
}).strict().superRefine((value,ctx)=>{
 if(value.original.id!==value.origin.artifact.id||value.original.revision!==value.origin.artifact.revision||value.target.role==="visual"&&value.artifact.kind==="audio"||value.target.role==="continuity"&&value.artifact.kind!==(value.target.input_role==="reference_audio"?"audio":"image")||value.target.role==="audio"&&!(value.artifact.kind==="audio"||value.target.audio_role==="source"&&value.artifact.kind==="video"))ctx.addIssue({code:"custom",message:"creation_source_revision_or_role_mismatch"});
});
export type CreationArtifactSourceSelection=z.infer<typeof creationArtifactSourceSelectionSchema>;
/** Pure original request choice. Full admission/provenance is expanded only by the original host owner. */
export const creationWorkSourceSelectorSchema=z.object({kind:z.literal("creation-work"),original:creationArtifactRevisionRefSchema,target:creationArtifactSourceSelectionSchema.shape.target}).strict();
export type CreationWorkSourceSelector=z.infer<typeof creationWorkSourceSelectorSchema>;
/** The host must authenticate the projection before calling this pure selection check. */
export function assertOriginalCreationSourceTarget(selection:CreationArtifactSourceSelection,original:VideoCreationDocumentV2,derived?:{projection:Pick<ProductionPlan,"document"|"feedback_event_ids"|"source_overrides">;allowSourceSelection:boolean}){
 const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b),ref=selection.original,target=selection.target;
 if(target.role==="continuity"){
  const assertPin=(document:VideoCreationDocumentV2)=>{
   const shot=document.shots.find(row=>row.id===target.shot_id);
   if(!shot)throw Error("creation_source_continuity_target_missing");
   if(target.input_role==="reference_audio"){
    const pin=document.continuity?.voice_pins.find(row=>row.id===target.pin_id);
    if(!pin||shot.continuity?.voice_pin_id!==pin.id||!same(pin.reference_audio,ref))throw Error("creation_source_continuity_not_selected");
   }else{
    const pin=document.continuity?.visual_pins.find(row=>row.id===target.pin_id);
    if(!pin||!same(pin.artifact,ref)||!shot.continuity?.visuals.some(row=>row.pin_id===pin.id&&row.role===target.input_role))throw Error("creation_source_continuity_not_selected");
   }
  };
  assertPin(original);if(derived)assertPin(derived.projection.document);return;
 }
 if(target.role==="audio"){
  const track=original.audio_tracks.find(row=>row.id===target.track_id&&row.role===target.audio_role),clip=track?.clips.find(row=>row.id===target.clip_id);
  if(!clip||!same(clip.artifact,ref))throw Error("creation_source_not_selected");
  if(derived){const current=derived.projection.document.audio_tracks.find(row=>row.id===target.track_id&&row.role===target.audio_role)?.clips.find(row=>row.id===target.clip_id);if(!current||!same(current.artifact,ref))throw Error("creation_source_current_selection_mismatch");}
  return;
 }
 const shot=original.shots.find(row=>row.id===target.shot_id),clip=original.timeline.clips.find(row=>row.shot_id===target.shot_id);
 if(!shot||!clip)throw Error("creation_source_target_missing");
 if(derived){const current=derived.projection.document.shots.find(row=>row.id===target.shot_id),currentClip=derived.projection.document.timeline.clips.find(row=>row.shot_id===target.shot_id);if(!current||!currentClip||!same(current.selected_visual,ref)||!same(currentClip.artifact,ref))throw Error("creation_source_current_selection_mismatch");}
 if(same(shot.selected_visual,ref)&&same(clip.artifact,ref))return;
 if(shot.locked.visual)throw Error("creation_source_locked_switch");
 if(!derived?.allowSourceSelection||!derived.projection.feedback_event_ids.length||!shot.candidates.some(candidate=>same(candidate,ref))||!derived.projection.source_overrides.some(row=>row.shot_id===target.shot_id&&same(row.artifact,ref)))throw Error("creation_source_not_selected");
}
