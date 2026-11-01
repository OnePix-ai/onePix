import type { CreationDocumentV2 } from "./creation.js";

export interface CreationContinuityIssue {
  readonly code: "declaration_required" | "visual_input_required" | "shot_missing" | "visual_pin_missing" | "visual_pin_unlocked" | "visual_artifact_missing" | "visual_association_missing";
  readonly requirement_id?: string;
  readonly shot_id?: string;
  readonly pin_id?: string;
}

/** Pending intent is valid draft state; only realized exact inputs are ready for planning/generation. */
export function creationContinuityReadiness(document: CreationDocumentV2): CreationContinuityIssue[] {
  if (document.work_kind !== "video") return [];
  if (document.shots.length > 1 && !document.continuity?.requirements) return [{ code: "declaration_required" }];
  const issues: CreationContinuityIssue[] = [];
  const add = (issue: CreationContinuityIssue) => { if (issues.length < 128) issues.push(issue); };
  for (const requirement of document.continuity?.requirements ?? []) {
    const common = { requirement_id: requirement.id };
    if (requirement.kind !== "style" && requirement.shot_ids.length > 1 && !requirement.visual_inputs.length && !requirement.preparation) add({ ...common, code: "visual_input_required" });
    for (const shotId of requirement.shot_ids) {
      const shot = document.shots.find(value => value.id === shotId);
      if (!shot) { add({ ...common, code: "shot_missing", shot_id: shotId }); continue; }
      for (const input of requirement.visual_inputs) {
        const scoped = { ...common, shot_id: shotId, pin_id: input.pin_id };
        const pin = document.continuity?.visual_pins.find(value => value.id === input.pin_id);
        if (!pin) { add({ ...scoped, code: "visual_pin_missing" }); continue; }
        if (!pin.locked) add({ ...scoped, code: "visual_pin_unlocked" });
        const artifact = document.artifacts.find(value => value.id === pin.artifact.id && value.revision === pin.artifact.revision);
        if (!artifact || artifact.kind !== "image" || artifact.placeholder) add({ ...scoped, code: "visual_artifact_missing" });
        if (!shot.continuity?.visuals.some(value => value.pin_id === input.pin_id && value.role === input.role)) add({ ...scoped, code: "visual_association_missing" });
      }
    }
  }
  return issues;
}

export function assertCreationContinuityReady(document: CreationDocumentV2): void {
  const issue = creationContinuityReadiness(document)[0];
  if (issue) throw Error(`creation_continuity_not_ready:${issue.code}`);
}

/** These exact scoped invariants accompany actual generation; a global objective is not shot conditioning. */
export function creationContinuityInvariantGuidance(document: CreationDocumentV2, shotId: string): string {
  if (document.work_kind !== "video") return "";
  return (document.continuity?.requirements ?? []).filter(value => value.shot_ids.includes(shotId))
    .map(value => `[onePix continuity ${value.id} ${value.kind}]\n${value.invariants}`).join("\n\n");
}
