import { applyResolvedStylePlan } from "@onepix/application";
import {finalProductionWork} from "../final-production-work.js";
import { buildAuthoredWork } from "../authored-work-builder.js";
import { assetBasedAuthoringPlan } from "./authoring-plan.js";
import { canonicalCreationValue } from "@onepix/application";
import type { AssetBasedContextV1 } from "./contracts.js";
/** Route-specific selection facts; all document/timing/track policy lives in the shared builder. */
export function assetBasedAuthoredWork(context: AssetBasedContextV1) {
  if (!context.storyboard || !context.template || context.title === null) throw Error("AssetBased authored source state missing");
  const plan = assetBasedAuthoringPlan(context);
  const prepared = context.production_preparation, sealed = context.production_plan;
  const clock = (document: NonNullable<typeof sealed>["document"]) => ({ output: document.brief.output, shots: document.shots.map(shot => [shot.id, shot.duration_frames]), clips: document.timeline.clips.map(clip => [clip.id, clip.shot_id, clip.start_frame, clip.duration_frames, clip.source_in_frame]) });
  const fitNarration = prepared?.status === "ready" && prepared.clock_evidence && sealed &&
    !context.input.authoring?.output && !context.input.authoring?.shots?.some(shot => shot.duration_frames !== undefined) &&
    !plan.shots.some(shot => shot.source_audio) &&
    canonicalCreationValue(clock(sealed.document)) === canonicalCreationValue(clock(prepared.draft)) &&
    canonicalCreationValue(sealed.effective.output) === canonicalCreationValue(prepared.draft.brief.output) &&
    sealed.effective.shots.every((shot, index) => shot.id === prepared.draft.shots[index]?.id && shot.duration_frames === prepared.draft.shots[index]?.duration_frames);
  const facts = context.inventory.map(item => ({ artifact: item.artifact, probe: item.probe, inputs: item.generation_inputs, }));
  const fact = (item: AssetBasedContextV1["inventory"][number]) => facts[context.inventory.indexOf(item)]!;
  return applyResolvedStylePlan(finalProductionWork(buildAuthoredWork({
    taskId: context.task_id, title: context.title, objective: context.input.intent, plan,
    frames: context.storyboard.frames.map(frame => {
      const visual = context.inventory.find(item => item.frame_index === frame.index && item.operation === "animated") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "materialized");
      if (!visual) throw Error("AssetBased selected visual missing");
      const speech = context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech_concat") ?? context.inventory.find(item => item.frame_index === frame.index && item.operation === "speech");
      return { index: frame.index, narration: frame.narration, narration_parts: context.scenes[frame.index]!.narrations, visual: fact(visual), speech: speech ? fact(speech) : undefined, graphicCaption: plan.shots[frame.index]?.visual_kind === "graphic" };
    }), sources: facts, recipes: context.prepared_recipes, style: context.prepared_style ?? context.input.authoring?.style,
    bgm: context.input.bgm, inventory: context.inventory, authoring: context.input.authoring,
    ...(fitNarration ? { narration_fit: { kind: "automatic-asset-clock" as const, protected_tracks: sealed.document.audio_tracks } } : {}),
  }),context.production_plan,context.production_preparation?.draft),context.resolved_style_plan);
}
