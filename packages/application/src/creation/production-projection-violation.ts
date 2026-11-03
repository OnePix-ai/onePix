/** A closed refusal raised only by pure production projection checks. */
export const productionProjectionViolationReasons = [
  "production_plan_candidate_pins_changed",
  "production_plan_continuity_pins_changed",
  "production_plan_drama_narration_not_canonical",
  "production_plan_effective_draft_invalid",
  "production_plan_feedback_authority_required",
  "production_plan_mix_not_admitted",
  "production_plan_narration_locked",
  "production_plan_original_output_changed",
  "production_plan_original_target_seal_mismatch",
  "production_plan_placeholder_selection_denied",
  "production_plan_projection_invalid",
  "production_plan_proposal_invalid",
  "production_plan_resource_pins_changed",
  "production_plan_source_not_admitted",
  "production_plan_stale_work",
  "production_plan_target_expansion_denied",
  "production_plan_text_not_admitted",
  "production_plan_timing_not_admitted",
  "production_plan_trim_not_admitted",
] as const;
export type ProductionProjectionViolationReason = typeof productionProjectionViolationReasons[number];
export class ProductionProjectionViolation extends Error {
  readonly reason:ProductionProjectionViolationReason;
  static isReason(value:unknown):value is ProductionProjectionViolationReason {
    return typeof value==="string"&&productionProjectionViolationReasons.some(reason=>reason===value);
  }
  constructor(reason:ProductionProjectionViolationReason,message:string=reason) {
    super(message);this.reason=reason;this.name="ProductionProjectionViolation";
  }
}
