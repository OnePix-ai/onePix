import type { CreationCompositionAdmission } from "@onepix/application";
import type { VideoCreationDocumentV2 } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { mediaLimits } from "@onepix/media";
import { compositionDigest } from "./creation-composition-authority.js";

// first_visual_shot allocates the brief title. An explicit, verified shot recipe
// supplies its own title on each selected shot; captions always come from current work.
const policy = Object.freeze({ id: "creation-style-v2", title: "verified_recipe_or_first_visual_shot", caption: "current_work", layout: "verified_recipe_or_automatic" });

export function creationSceneText(document: VideoCreationDocumentV2, shot: VideoCreationDocumentV2["shots"][number]) {
  const first = document.timeline.clips[0]?.shot_id;
  const title = (shot.recipe?.title ?? (first === shot.id ? document.brief.title : "")) || null;
  const caption = shot.caption || null;
  return { title, caption, roles: [...(title ? ["title" as const] : []), ...(caption ? ["caption" as const] : [])] };
}

export function creationSceneBudget(admission: CreationCompositionAdmission) {
  const digest = compositionDigest(admission);
  const planes = Math.max(1, admission.document.shots.reduce((count, shot) => count + creationSceneText(admission.document, shot).roles.length, 0));
  return styleRenderBudgetSchema.parse({
    schema_version: 1,
    id: `creation_style_${compositionDigest({ admission: digest, policy })}`,
    task_id: admission.task_id,
    scope: admission.scope,
    parent: { kind: "creation", id: admission.id, digest },
    // Shared render-budget protocol remains v1. Scene semantics enter the identity above.
    policy_version: 1,
    created_at: admission.parent.run_created_at,
    max_attempts: planes,
    max_bytes: planes * mediaLimits.maxPngBytes,
    max_duration_ms: planes * mediaLimits.renderTimeoutMs,
  });
}
