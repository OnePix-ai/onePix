import {z} from "zod";
import {artifactRefSchema,resourceRefSchema,type ArtifactRef,type ProductionReferenceProjectionV1,type ShotPerformanceV2,type ScreenplayV1,type CharacterBindingV1,type VideoCreationDocumentV2} from "@onepix/domain";
import {creationWorkSourceSelectorSchema,type CreationWorkSourceSelector} from "./creation-artifact-source.js";
import {canonicalCreationValue} from "./contracts.js";
export const continuityGenerationSourceSchema=z.object({selection:creationWorkSourceSelectorSchema.refine(value=>value.target.role==="continuity"),artifact:artifactRefSchema,resource:resourceRefSchema,source_receipt:resourceRefSchema}).strict();
export type ContinuityGenerationSource=z.infer<typeof continuityGenerationSourceSchema>;
/** Enumerates only original pin associations; no candidate/default/latest source fallback. */
export function continuitySourceSelectors(document:VideoCreationDocumentV2):CreationWorkSourceSelector[]{
 const selections:CreationWorkSourceSelector[]=[];
 for(const shot of document.shots){
  for(const association of shot.continuity?.visuals??[]){
   const pin=document.continuity?.visual_pins.find(row=>row.id===association.pin_id);if(!pin)throw Error("continuity_original_pin_missing");
   selections.push({kind:"creation-work",original:pin.artifact,target:{role:"continuity",shot_id:shot.id,pin_id:pin.id,input_role:association.role}});
  }
  const voice=document.continuity?.voice_pins.find(row=>row.id===shot.continuity?.voice_pin_id);
  if(voice?.reference_audio)selections.push({kind:"creation-work",original:voice.reference_audio,target:{role:"continuity",shot_id:shot.id,pin_id:voice.id,input_role:"reference_audio"}});
 }
 return selections;
}
export function validateContinuityPreparation(document:VideoCreationDocumentV2,raw:unknown,taskId:string):ContinuityGenerationSource[]{
 const proofs=z.array(continuityGenerationSourceSchema).max(1088).parse(raw??[]),expected=continuitySourceSelectors(document);
 if(proofs.length!==expected.length)throw Error("continuity_preparation_count_mismatch");
 for(const [index,selection] of expected.entries()){
  const proof=proofs[index]!,original=document.artifacts.find(row=>row.id===selection.original.id&&row.revision===selection.original.revision);
  if(canonicalCreationValue(proof.selection)!==canonicalCreationValue(selection)||!original||original.kind==="text"||proof.artifact.kind!==original.kind||proof.artifact.digest!==original.digest||proof.resource.digest!==original.digest||[proof.artifact,proof.resource,proof.source_receipt].some(ref=>ref.task_id!==taskId))throw Error("continuity_preparation_binding_mismatch");
 }
 return proofs;
}

export const continuityGenerationOutcomeSchema=z.discriminatedUnion("status",[
 z.object({shot_id:z.string().min(1).max(128),pin_id:z.string().min(1).max(128),role:z.enum(["reference_image","first_frame","last_frame","reference_audio","voice"]),status:z.literal("applied"),resource:resourceRefSchema.optional()}).strict(),
 z.object({shot_id:z.string().min(1).max(128),pin_id:z.string().min(1).max(128),role:z.enum(["reference_image","first_frame","last_frame","reference_audio","voice"]),status:z.literal("unsupported"),reason:z.string().min(1).max(512)}).strict(),
]);
export type ContinuityGenerationOutcome=z.infer<typeof continuityGenerationOutcomeSchema>;

/** Existing pins may be shown as a projection; they cannot contradict canonical production inputs. */
export interface VerifiedConditionedAppearance { readonly original: ArtifactRef; readonly derived: ArtifactRef; }
export function validateProductionContinuityProjection(document:VideoCreationDocumentV2,references:readonly ProductionReferenceProjectionV1[],performances:readonly ShotPerformanceV2[],characters:readonly CharacterBindingV1[],screenplay:ScreenplayV1,conditioned:readonly VerifiedConditionedAppearance[]=[]){
 if(!document.continuity)return;const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
 for(const shot of document.shots){const projection=references.find(row=>row.shot_id===shot.id),performance=performances.find(row=>row.shot_id===shot.id),associations=shot.continuity?.visuals??[];
  const media=associations.map(association=>{const pin=document.continuity!.visual_pins.find(row=>row.id===association.pin_id),artifact=pin&&document.artifacts.find(row=>row.id===pin.artifact.id&&row.revision===pin.artifact.revision);if(!pin||!artifact||artifact.kind!=="image"||association.role!=="reference_image")throw Error("production_continuity_projection_mismatch");return {pin,artifact:artifact.content};});
  if (media.length && !same(media.map(row => row.artifact), projection?.inputs.map(row => row.artifact))) {
   const match = media.map(({pin,artifact}) => {
    const character = characters.find(row => row.role_id === pin.id);
    const proved = pin.locked && pin.kind === "character" && projection?.bindings.some(binding => binding.instance_id === character?.instance_id &&
      conditioned.some(row => same(row.original, artifact) && same(row.derived, projection.inputs[binding.input_index]?.artifact)));
    return { proved, exact: projection?.inputs.some(row => same(row.artifact, artifact)) };
   });
   if (!match.some(row => row.proved) || match.some(row => !row.proved && !row.exact)) throw Error("production_continuity_projection_mismatch");
  }
  const pin=document.continuity.voice_pins.find(row=>row.id===shot.continuity?.voice_pin_id);
  if(shot.continuity?.voice_pin_id){
   const ids=new Set(performance?.dialogue_cues.map(cue=>cue.utterance_id)??[]),roles=new Set(screenplay.scenes.flatMap(scene=>scene.utterances).filter(line=>ids.has(line.utterance_id)).map(line=>line.role_id));
   if(roles.size>1)throw Error("production_continuity_voice_pin_ambiguous");
   const expected=characters.find(row=>roles.has(row.role_id))?.voice;
   if(!pin||!expected)throw Error("production_continuity_projection_mismatch");const audio=pin.reference_audio&&document.artifacts.find(row=>row.id===pin.reference_audio!.id&&row.revision===pin.reference_audio!.revision);if(!same(pin.selection,expected.selection)||pin.voice_id!==expected.voice_id||pin.speed!==expected.speed||!same(audio?.content,expected.reference_audio))throw Error("production_continuity_projection_mismatch");
  }
 }
}
