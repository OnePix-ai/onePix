import type { CreationCompositionAdmission } from "@onepix/application";
import { authoredSceneText, type VideoCreationDocumentV2 } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { compositionInputsFit, compositionLimits, mediaLimits } from "@onepix/media";
import { compositionDigest } from "./creation-composition-authority.js";

// Visible titles come from an explicit verified recipe; brief titles remain metadata.
const policy = Object.freeze({ id: "creation-style-v4", title: "explicit_verified_recipe", caption: "ordered_authored_cues", layout: "verified_recipe_or_automatic" });

export function creationSceneText(_document: VideoCreationDocumentV2, shot: VideoCreationDocumentV2["shots"][number]) {
  const text=authoredSceneText(shot);
  return {title:text.find(cue=>cue.role==="title")?.content??null,caption:text.find(cue=>cue.role==="caption")?.content??null,roles:text.map(cue=>cue.role),text};
}

export function creationSceneBudget(admission: CreationCompositionAdmission) {
  assertCreationSceneCapacity(admission.document);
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

/** Known minima only: resolved style decorations are counted separately before renderer dispatch. */
export function assertCreationSceneCapacity(document: VideoCreationDocumentV2): void {
 const rows=document.shots.map(shot=>authoredSceneText(shot));
 const visualSources=new Set(document.timeline.clips.map(clip=>`${clip.artifact.id}@${clip.artifact.revision}`)),audioSources=new Set(document.audio_tracks.flatMap(track=>track.clips.map(clip=>`${clip.artifact.id}@${clip.artifact.revision}`)));
 const sources=new Set([...visualSources,...audioSources]);
 const rasters=rows.reduce((n,text)=>n+text.length,0);
 const output=document.brief.output;
 if(rows.some(text=>text.length+1>16)||rasters>compositionLimits.maxRasterPlanes||!compositionInputsFit(visualSources.size,audioSources.size,rasters)||sources.size>compositionLimits.maxSources||document.timeline.clips.length>compositionLimits.maxClips||document.audio_tracks.reduce((n,track)=>n+track.clips.length,0)>compositionLimits.maxAudioClips||output.duration_frames>compositionLimits.maxFrames||BigInt(output.duration_frames)*BigInt(output.fps.denominator)>BigInt(compositionLimits.maxDurationSeconds)*BigInt(output.fps.numerator))throw Error("Creation scene exceeds finite composition capacity");
}
