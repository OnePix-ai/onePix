import { applyResolvedStylePlan, canonicalCreationValue, deriveFinalProductionClock, finalProductionTimingSchema } from "@onepix/application";
import {finalProductionWork} from "../final-production-work.js";
import { buildAuthoredWork } from "../authored-work-builder.js";
import { standardAuthoringPlan } from "./authoring-plan.js";
import type { StandardContextV1 } from "./contracts.js";
/** Route-specific selection facts; all document/timing/track policy lives in the shared builder. */
export function standardAuthoredWork(context: StandardContextV1) {
  if (!context.storyboard || !context.template || context.title === null) throw Error("Standard authored source state missing");
  const plan = standardAuthoringPlan(context);
  const facts = context.inventory.map(item => ({ artifact: item.artifact, probe: item.probe,  }));
  const fact = (item: StandardContextV1["inventory"][number]) => facts[context.inventory.indexOf(item)]!;
  const timing = context.final_timing ? finalProductionTimingSchema.parse(context.final_timing) : undefined;
  if (timing && (!context.production_plan || !context.production_preparation || timing.task_id !== context.task_id || canonicalCreationValue(timing.from_work) !== canonicalCreationValue(context.production_plan.work))) throw Error("final_timing_original_work_mismatch");
  if (timing && (timing.sources.length !== context.storyboard.frames.length || timing.sources.some((source, index) => {
    const visual = context.inventory.find(item => item.frame_index === index && (item.operation === "visual" || item.operation === "composed"));
    const speech = context.inventory.find(item => item.frame_index === index && item.operation === "speech");
    return source.shot_id !== plan.shots[index]?.id || canonicalCreationValue(source.visual.artifact) !== canonicalCreationValue(visual?.artifact) || canonicalCreationValue(source.speech?.artifact) !== canonicalCreationValue(speech?.artifact);
  }))) throw Error("final_timing_source_mismatch");
  const final_clock = timing ? deriveFinalProductionClock({ task_id: context.task_id, authoring: context.input.authoring, prepared: context.production_preparation!.draft, plan: context.production_plan!, sources: timing.sources }) : undefined;
  return applyResolvedStylePlan(finalProductionWork(buildAuthoredWork({
    taskId: context.task_id, title: context.title, objective: context.input.text, plan,
    frames: context.storyboard.frames.map(frame => {
      const visual = context.inventory.find(item => item.frame_index === frame.index && item.operation === "visual") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "composed");
      if (!visual) throw Error("Standard selected visual missing");
      const speech = context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech");
      return { index: frame.index, narration: frame.narration, narration_parts: [frame.narration], visual: fact(visual), speech: speech ? fact(speech) : undefined, graphicCaption: plan.shots[frame.index]?.visual_kind === "graphic" };
    }), sources: facts, recipes: context.prepared_recipes, style: context.prepared_style ?? context.input.authoring?.style,
    bgm: context.input.bgm, inventory: context.inventory, authoring: context.input.authoring,
    ...(final_clock ? { final_clock } : {}),
  }),context.production_plan,context.production_preparation?.draft,timing ? { proof: timing, authoring: context.input.authoring } : undefined),context.resolved_style_plan);
}
