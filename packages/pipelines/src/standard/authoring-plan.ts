import {effectiveAuthoringPlan} from "../production-plan.js";
import { resolvePipelineAuthoringPlan } from "../authoring-plan.js";
import type { StandardContextV1 } from "./contracts.js";
export function standardAuthoringPlan(context: StandardContextV1) {
  return effectiveAuthoringPlan(resolvePipelineAuthoringPlan({ authoring: context.input.authoring, count: context.narrations.length, fps: context.input.video_fps, title: context.title }),context.production_plan);
}
