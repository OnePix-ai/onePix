import { assetPreparationPlanSchema } from "@onepix/domain";

const planPath = ["execution_request", "input", "asset_preparation", "plan"] as const;

/** A strict-object error points to the container; rejected child keys are intentionally private. */
export function assetPreparationPlanFeedback(issues: readonly { code: string; path: readonly PropertyKey[] }[]) {
  if (!issues.some(issue => issue.code === "unrecognized_keys" && issue.path.length === planPath.length &&
    planPath.every((field, index) => issue.path[index] === field))) return undefined;
  return {
    object_path: planPath,
    object_required: true,
    allowed_keys: Object.keys(assetPreparationPlanSchema.shape),
  };
}
