import { assertCreationContinuityReady, type CreationDocumentV2 } from "@onepix/domain";
import type { PipelineAuthoring } from "./pipeline-authoring.js";
import { canonicalCreationValue } from "./canonical-value.js";
import { shortDramaPipelineInputSchema, type ShortDramaPipelineInputV1 } from "./production-input.js";
import {mergeProductionInvariants} from "./production-style.js";
export { creationContinuityReadiness, assertCreationContinuityReady, creationContinuityInvariantGuidance, type CreationContinuityIssue } from "@onepix/domain";

/** Checks all creation workflows against the same original work; this grants no source or spending authority. */
export function assertContinuityAuthoring(document: CreationDocumentV2, authoring: PipelineAuthoring | undefined): void {
  if (document.work_kind !== "video") return;
  assertCreationContinuityReady(document);
  const requirements = document.continuity?.requirements ?? [];
  if(requirements.some(value=>value.preparation&&!value.visual_inputs.length))throw Error("creation_continuity_authoring:native_preparation_required");
  for (const shot of document.shots) {
    const scoped = requirements.filter(value => value.shot_ids.includes(shot.id));
    const visualRequired = Boolean(scoped.some(value => value.visual_inputs.length) || shot.continuity?.visuals.some(value => document.continuity?.visual_pins.some(pin => pin.id === value.pin_id && pin.locked)));
    const voiceRequired = Boolean(shot.continuity?.voice_pin_id && document.continuity?.voice_pins.some(pin => pin.id === shot.continuity?.voice_pin_id && pin.locked));
    if (!scoped.length && !visualRequired && !voiceRequired) continue;
    const planned = authoring?.shots?.find(value => value.id === shot.id);
    if (!planned) throw Error("creation_continuity_authoring:shot_missing");
    // Already locked final visuals retain their original source authority checks.
    if (visualRequired && !shot.locked.visual && (planned.visual_kind === "graphic" || planned.source || planned.source_work || planned.source_artifact || planned.animation)) throw Error("creation_continuity_authoring:source_strategy_conflict");
  }
  if (requirements.some(value => value.kind === "style") && document.style_selection) {
    const proposed=authoring?.style?{schema_version:1,preset:authoring.style}:authoring?.style_selection;
    if (proposed && canonicalCreationValue(proposed) !== canonicalCreationValue(document.style_selection)) throw Error("creation_continuity_authoring:style_selection_changed");
  }
}

/** Pending fictional subjects must be realized by the declared native asset/instance/layout graph. */
export function assertContinuityNativeProduction(document: CreationDocumentV2, raw: ShortDramaPipelineInputV1): void {
  if(document.work_kind!=="video")return;
  assertCreationContinuityReady(document);
  const requirements=(document.continuity?.requirements??[]).filter(value=>value.preparation);
  if(!requirements.length)return;
  const parsed=shortDramaPipelineInputSchema.safeParse(raw);
  if(!parsed.success)throw Error("creation_continuity_native:recipe_invalid");
  const input=parsed.data;
  if(input.work.id!==document.id||input.work.revision!==document.revision)throw Error("creation_continuity_native:work_mismatch");
  if(input.shots.length!==document.shots.length||document.shots.some(shot=>!input.shots.some(row=>row.shot_id===shot.id)))throw Error("creation_continuity_native:shot_identity_mismatch");
  for(const requirement of requirements)for(const subjectId of requirement.preparation!.subject_ids){
    const character=requirement.kind!=="scene"?input.characters.find(row=>row.role_id===subjectId):undefined;
    const instance=character&&input.instances.find(row=>row.instance_id===character.instance_id);
    const scene=requirement.kind==="scene"||requirement.kind==="style"?input.asset_preparation.plan.assets.find(row=>row.definition.category==="scene"&&row.definition.asset_id===subjectId):undefined;
    if(!instance&&!scene)throw Error("creation_continuity_native:subject_missing");
    const asset=instance?input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===instance.asset_id):scene;
    const locked=asset?.definition.invariants.filter(value=>value.locked)??[];
    const retained=locked.length?locked.some(value=>value.value.includes(requirement.invariants)):asset&&[asset.definition.description,asset.definition.name].some(value=>value.trim().length>0&&value===requirement.invariants);
    // Global preparation style is consumed only by generated views. It cannot
    // prove a new appearance for adopted pixels or broadcast a subject identity.
    const globalStyle=!retained&&requirement.kind==="style"&&asset&&mergeProductionInvariants(input.asset_preparation.style?.locked_invariants??[],asset.definition.invariants).some(value=>value.locked&&value.value.includes(requirement.invariants))&&requirement.shot_ids.every(shotId=>{
      const shot=input.shots.find(row=>row.shot_id===shotId)!,layout=input.layouts.find(row=>row.id===shot.layout_id);
      const views=instance?shot.views.filter(view=>view.instance_id===instance.instance_id):layout?[layout.scene]:[];
      return views.length>0&&views.every(view=>{const nodes=asset.nodes.filter(node=>node.angle===view.angle&&canonicalCreationValue(node.custom_angle??null)===canonicalCreationValue(view.custom_angle??null));return !view.view_id&&nodes.length>0&&nodes.every(node=>node.kind==="generate");});
    });
    if(!retained&&!globalStyle)throw Error("creation_continuity_native:invariants_missing");
    for(const shotId of requirement.shot_ids){
      const shot=input.shots.find(row=>row.shot_id===shotId)!,layout=input.layouts.find(row=>row.id===shot.layout_id);
      const visible=instance&&shot.visible_instance_ids.includes(instance.instance_id)&&shot.views.some(view=>view.instance_id===instance.instance_id);
      if(!visible&&!(scene&&layout?.scene.asset_id===subjectId))throw Error("creation_continuity_native:subject_not_in_shot");
    }
  }
}
