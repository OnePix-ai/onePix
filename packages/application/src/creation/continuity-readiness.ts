import { assertCreationContinuityReady, type CreationDocumentV2, type ScreenplayV1 } from "@onepix/domain";
import type { PipelineAuthoring } from "./pipeline-authoring.js";
import { canonicalCreationValue } from "./canonical-value.js";
import type { ShortDramaPipelineInputV2 } from "./production-input.js";
import { assertCreationNativeContinuityFacts, assertCreationNativeContinuityFactsForPlanning, creationNativeContinuityFacts } from "./native-continuity-facts.js";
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
    const proposed=authoring?.style?{schema_version:1,preset:authoring.style,title_font:undefined}:authoring?.style_selection;
    if(proposed){
      const {title_font:_requestedFont,...requestedPins}=proposed;
      const {title_font:_workFont,...workPins}=document.style_selection;
      if(canonicalCreationValue(requestedPins)!==canonicalCreationValue(workPins))throw Error("creation_continuity_authoring:style_selection_changed");
    }
  }
}

/** Pending fictional subjects must be realized by the declared native asset/instance/layout graph. */
export function assertContinuityNativeProduction(document: CreationDocumentV2, raw: ShortDramaPipelineInputV2, canonicalScreenplay?: ScreenplayV1): void {
  if(document.work_kind!=="video")return;
  assertCreationContinuityReady(document);
  assertCreationNativeContinuityFacts(creationNativeContinuityFacts(document)!, raw, canonicalScreenplay);
}

/** Pre-admission checks structure; authenticated native preflight resolves retained voice roles. */
export function assertContinuityNativeProductionForPlanning(document: CreationDocumentV2, raw: ShortDramaPipelineInputV2): void {
  if (document.work_kind !== "video") return;
  assertCreationContinuityReady(document);
  assertCreationNativeContinuityFactsForPlanning(creationNativeContinuityFacts(document), raw);
}
