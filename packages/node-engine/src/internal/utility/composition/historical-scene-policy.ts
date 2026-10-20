import type { CreationCompositionAdmission } from "@onepix/application";
import type { VideoCreationDocumentV2 } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { mediaLimits } from "@onepix/media";
import { compositionDigest } from "../media/creation-composition-authority.js";
import { creationSceneBudget, creationSceneText } from "../media/creation-scene-policy.js";

// Read-only evidence vocabulary. No caller can select this policy for new execution.
// These exact values were hashed by the original producing owner.
const historicalPolicy = Object.freeze({ id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" });
function historicalText(document: VideoCreationDocumentV2, shot: VideoCreationDocumentV2["shots"][number]) {
  const first = [...document.timeline.clips].sort((a, b) => a.start_frame - b.start_frame)[0];
  const title = (first?.shot_id === shot.id ? document.brief.title : "") || null;
  const caption = shot.caption || null;
  return { title, caption, roles: [...(title ? ["title" as const] : []), ...(caption ? ["caption" as const] : [])] };
}

/** All immutable manifests must name one exact producing policy for this admission. */
export function historicalScenePolicy(admission: CreationCompositionAdmission, budgetIds: readonly string[]) {
  const current = creationSceneBudget(admission);
  if (budgetIds.every(id => id === current.id)) return { budget: current, text: creationSceneText };
  const digest = compositionDigest(admission);
  const planes = Math.max(1, admission.document.shots.reduce((count, shot) => count + historicalText(admission.document, shot).roles.length, 0));
  const historical = styleRenderBudgetSchema.parse({
    schema_version: 1,
    id: `creation_style_${compositionDigest({ admission: digest, policy: historicalPolicy })}`,
    task_id: admission.task_id,
    scope: admission.scope,
    parent: { kind: "creation", id: admission.id, digest },
    policy_version: 1,
    created_at: admission.parent.run_created_at,
    max_attempts: planes,
    max_bytes: planes * mediaLimits.maxPngBytes,
    max_duration_ms: planes * mediaLimits.renderTimeoutMs,
  });
  if (!budgetIds.every(id => id === historical.id)) throw Error("Completed composition producing scene policy differs");
  return { budget: historical, text: historicalText };
}
