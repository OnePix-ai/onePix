import {finalProductionWork} from "../final-production-work.js";
import { buildAuthoredWork } from "../authored-work-builder.js";
import { assetBasedAuthoringPlan } from "./authoring-plan.js";
import type { AssetBasedContextV1 } from "./contracts.js";
/** Route-specific selection facts; all document/timing/track policy lives in the shared builder. */
export function assetBasedAuthoredWork(context: AssetBasedContextV1) {
  if (!context.storyboard || !context.template || context.title === null) throw Error("AssetBased authored source state missing");
  const plan = assetBasedAuthoringPlan(context);
  const facts = context.inventory.map(item => ({ artifact: item.artifact, probe: item.probe, inputs: item.generation_inputs, }));
  const fact = (item: AssetBasedContextV1["inventory"][number]) => facts[context.inventory.indexOf(item)]!;
  return finalProductionWork(buildAuthoredWork({
    taskId: context.task_id, title: context.title, objective: context.input.intent, plan,
    frames: context.storyboard.frames.map(frame => {
      const visual = context.inventory.find(item => item.frame_index === frame.index && item.operation === "animated") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "materialized");
      if (!visual) throw Error("AssetBased selected visual missing");
      const speech = context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech_concat") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech");
      return { index: frame.index, narration: frame.narration, narration_parts: context.scenes[frame.index]!.narrations, visual: fact(visual), speech: speech ? fact(speech) : undefined, graphicCaption: plan.shots[frame.index]?.visual_kind === "graphic" };
    }), sources: facts, recipes: context.prepared_recipes, style: context.prepared_style ?? context.input.authoring?.style,
    bgm: context.input.bgm, inventory: context.inventory, authoring: context.input.authoring,
  }),context.production_plan,context.production_preparation?.draft);
}
