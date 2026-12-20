import { maxShotOverlays, overlappingCharacterOverlays } from "@onepix/domain";
import type {ShortDramaPipelineInputV2} from "./production-input.js";
import {validateProductionAuthoringStates} from "./production-authoring-state.js";

type Authoring=Pick<ShortDramaPipelineInputV2,"instances"|"characters"|"layouts"|"shots"|"video"|"presentation">;
type Assets=ShortDramaPipelineInputV2["asset_preparation"]["plan"]["assets"];
type Fail=(message:string,path:(string|number)[])=>void;

/** Shared recipe semantics; extracting a Zod object's shape does not preserve its refinements. */
export function validateProductionAuthoring(value:Authoring,assets:Assets,publish:boolean,fail:Fail):void{
 const unique=(items:readonly string[])=>new Set(items).size===items.length;
 if(publish&&assets.some(asset=>asset.nodes.some(node=>node.reference_artifact)))fail("asset_conditioning_reference_publication_forbidden",["asset_preparation","plan"]);
 for(const [field,ids]of [
  ["instances",value.instances.map(row=>row.instance_id)],
  ["characters",value.characters.map(row=>row.role_id)],
  ["characters",value.characters.map(row=>row.instance_id)],
  ["layouts",value.layouts.map(row=>row.id)],
  ["shots",value.shots.map(row=>row.shot_id)],
 ] as const)if(!unique(ids))fail("drama_authoring_identity_conflict",[field]);
 for(const [index,instance]of value.instances.entries())if(!assets.some(asset=>asset.definition.asset_id===instance.asset_id))fail("drama_authoring_asset_missing",["instances",index,"asset_id"]);
 for(const [index,character]of value.characters.entries())if(!value.instances.some(instance=>instance.instance_id===character.instance_id))fail("drama_authoring_asset_missing",["characters",index,"instance_id"]);
 validateProductionAuthoringStates(value,assets,fail);
 for(const [index,layout]of value.layouts.entries()){
  const asset=assets.find(row=>row.definition.asset_id===layout.scene.asset_id);
  if(!asset||asset.definition.category!=="scene"||!asset.recipe.required_views.includes(layout.scene.angle))fail("drama_scene_asset_missing",["layouts",index,"scene"]);
 }
 for(const [index,shot]of value.shots.entries()){
  if(!unique(shot.dialogue_cues.map(cue=>cue.utterance_id))||shot.speaker_targets.length>2||!unique(shot.speaker_targets.map(target=>target.slot))||!unique(shot.speaker_targets.map(target=>target.instance_id))||shot.speaker_targets.some(target=>!shot.visible_instance_ids.includes(target.instance_id)||!value.characters.some(character=>character.instance_id===target.instance_id)))fail("drama_speaker_target_mismatch",["shots",index,"speaker_targets"]);
  const mode=value.video.audio_mode??"voice_driven";
  if(mode==="hybrid"?!shot.audio_mode:shot.audio_mode&&shot.audio_mode!==mode)fail("drama_audio_mode_conflict",["shots",index,"audio_mode"]);
  if((mode==="native"||shot.audio_mode==="native")&&(!shot.duration_frames||shot.duration_frames<shot.dialogue_cues.length))fail("drama_original_duration_missing",["shots",index,"duration_frames"]);
  if(shot.duration_policy!=="auto"&&shot.duration_frames===undefined)fail("drama_explicit_duration_missing",["shots",index,"duration_frames"]);
  for(const [viewIndex,view]of shot.views.entries()){
   const instance=value.instances.find(row=>row.instance_id===view.instance_id),asset=instance&&assets.find(row=>row.definition.asset_id===instance.asset_id);
   if(!shot.visible_instance_ids.includes(view.instance_id)||!asset?.recipe.required_views.includes(view.angle))fail("drama_requested_view_missing",["shots",index,"views",viewIndex]);
  }
 }
 if(value.video.dialogue_route==="postprocess"&&!value.video.postprocess)fail("drama_postprocess_route_missing",["video","postprocess"]);
 const presentation = value.presentation;
 if (!presentation) return;
 const characters = presentation.characters ?? [];
 for (const [index, cue] of characters.entries()) {
  const path = ["presentation", "characters", index];
  const shot = value.shots.find(row => row.shot_id === cue.shot_id);
  const role = value.characters.find(row => row.role_id === cue.role_id);
  if (!shot) fail("drama_character_overlay_shot_missing", [...path, "shot_id"]);
  else if (!role || !shot.visible_instance_ids.includes(role.instance_id)) fail("drama_character_overlay_role_missing", [...path, "role_id"]);
  if (shot && shot.duration_policy !== "auto" && shot.duration_frames !== undefined &&
      cue.start_frame + cue.duration_frames > shot.duration_frames) fail("drama_character_overlay_timing", [...path, "duration_frames"]);
  if (characters.slice(0, index).some(other => other.shot_id === cue.shot_id &&
      (other.role_id === cue.role_id || overlappingCharacterOverlays(cue, other)))) fail("drama_character_overlay_placement_conflict", path);
 }
 for (const [index, shot] of value.shots.entries()) {
  const count = characters.filter(cue => cue.shot_id === shot.shot_id).length +
    Number(index === 0 && Boolean(presentation.opening)) + Number(index === value.shots.length - 1 && Boolean(presentation.ending));
  if (count > maxShotOverlays) fail("drama_shot_overlay_limit", ["presentation"]);
 }
}
