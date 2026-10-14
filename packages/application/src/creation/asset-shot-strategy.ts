import type { ResourceRef } from "@onepix/domain";
import type { CapabilitySelection } from "../capability.js";
import { canonicalCreationValue } from "./contracts.js";
import type { PipelineAuthoredShot } from "./pipeline-authoring.js";

type AnimationDefault = { readonly mode: "none" } | { readonly mode: "provider"; readonly selection: CapabilitySelection; readonly parameters: Record<string, unknown> };
/** Resolves model intent before scene planning, without inventing a local source. */
export function resolveAssetShotAnimation(shot: PipelineAuthoredShot | undefined, fallback: AnimationDefault) {
  return shot?.animation ?? (shot?.visual_kind === "image" ? { mode: "none" as const } : fallback);
}
/** A local source and the model transforming it are separate immutable choices. */
export function resolveAssetShotStrategy(source: { readonly kind: "image" | "video"; readonly resource: ResourceRef }, shot: PipelineAuthoredShot | undefined, fallback: AnimationDefault) {
  if (shot?.source && canonicalCreationValue(shot.source) !== canonicalCreationValue(source.resource) || shot?.source_artifact || shot?.source_work || shot?.selection || shot?.visual_kind === "graphic") throw Error("Asset shot must preserve its selected local input");
  if (source.kind === "video") {
    if (shot && shot.visual_kind !== "video" || shot?.animation?.mode === "provider") throw Error("Native video cannot be replaced by image animation");
    return { kind: "native_video" as const, source: source.resource };
  }
  const animation = resolveAssetShotAnimation(shot, fallback);
  if (animation.mode === "none") {
    if (shot?.visual_kind === "video") throw Error("Animated image requires an exact animation model");
    return { kind: "still" as const, source: source.resource };
  }
  if (shot?.visual_kind === "image") throw Error("Still image cannot request animation");
  return { kind: "animate" as const, source: source.resource, selection: animation.selection, parameters: animation.parameters ?? {}, reference: shot?.animation?.mode === "provider" ? shot.animation.reference ?? "source" : "previous_tail" as "source" | "previous_tail" };
}
