import { applyResolvedStylePlan } from "@onepix/application";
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
  return applyResolvedStylePlan(finalProductionWork(buildAuthoredWork({
    taskId: context.task_id, title: context.title, objective: context.input.text, plan,
    frames: context.storyboard.frames.map(frame => {
      const visual = context.inventory.find(item => item.frame_index === frame.index && item.operation === "visual") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "composed");
      if (!visual) throw Error("Standard selected visual missing");
      const speech = context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech");
      return { index: frame.index, narration: frame.narration, narration_parts: [frame.narration], visual: fact(visual), speech: speech ? fact(speech) : undefined, graphicCaption: plan.shots[frame.index]?.visual_kind === "graphic" };
    }), sources: facts, recipes: context.prepared_recipes, style: context.prepared_style ?? context.input.authoring?.style,
    bgm: context.input.bgm, inventory: context.inventory, authoring: context.input.authoring,
  }),context.production_plan,context.production_preparation?.draft),context.resolved_style_plan);
}
