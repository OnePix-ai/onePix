import {effectiveAuthoringPlan} from "../production-plan.js";
import { resolveAssetShotStrategy } from "@onepix/application";
import { resolvePipelineAuthoringPlan } from "../authoring-plan.js";
import type { AssetBasedContextV1 } from "./contracts.js";
export function assetBasedAuthoringPlan(context: AssetBasedContextV1) {
  const original = context.input.authoring;
  if (original?.shots && original.shots.length !== context.scenes.length) throw Error("Asset shot count must match selected scenes");
  const strategies = context.scenes.map((scene, index) => resolveAssetShotStrategy(scene.asset, original?.shots?.[index], context.input.animation));
  const fps = original?.output?.fps ?? { numerator: context.input.video_fps, denominator: 1 };
  const authored = { ...(original ?? { schema_version: 1 as const, narration: true, visual_kind: "image" as const }), shots: strategies.map((strategy, index) => {
    const shot = original?.shots?.[index];
    return { ...shot, id: shot?.id ?? `shot_${index}`, visual_kind: strategy.kind === "still" ? "image" as const : "video" as const, source: strategy.source };
  }) };
  const total = original?.shots?.every(shot => shot.duration_frames !== undefined) ? undefined : Math.round(context.input.target_duration_seconds * fps.numerator / fps.denominator);
  const result = { ...effectiveAuthoringPlan(resolvePipelineAuthoringPlan({ authoring: authored, count: context.scenes.length, fps: context.input.video_fps, title: context.title, duration_frames: total }),context.production_plan), strategies };
  return {...result,shots:result.shots.map(shot=>{const style=context.resolved_style_plan?.shots.find(value=>value.shot_id===shot.id);return style?.visual_motion&&!shot.visual_motion?{...shot,visual_motion:style.visual_motion}:shot;})};
}
