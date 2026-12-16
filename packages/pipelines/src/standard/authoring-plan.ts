import { resolveStandardAuthoring } from "@onepix/application";
import {effectiveAuthoringPlan} from "../production-plan.js";
import { resolvePipelineAuthoringPlan } from "../authoring-plan.js";
import type { StandardContextV1 } from "./contracts.js";
export function standardAuthoringPlan(context: StandardContextV1) {
  const plan = resolvePipelineAuthoringPlan({ authoring: resolveStandardAuthoring(context.input), count: context.narrations.length, fps: context.input.video_fps, title: context.title });
  return effectiveAuthoringPlan({ ...plan, shots: plan.shots.map(shot => ({ ...shot, ...(!shot.visual_motion && context.resolved_style_plan?.shots.find(style => style.shot_id === shot.id)?.visual_motion ? { visual_motion: context.resolved_style_plan.shots.find(style => style.shot_id === shot.id)!.visual_motion } : {}) })) },context.production_plan);
}
