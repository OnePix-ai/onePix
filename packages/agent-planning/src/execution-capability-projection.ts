import { canonicalCreationValue, resolveAssetShotStrategy, resolveAssetShotAnimation } from "@onepix/application";
import type { PipelineAuthoring, CapabilitySelection } from "@onepix/application";
import type {
  AgentExactModelSelectionV1,
  AgentExecutionModelCapability,
} from "@onepix/agent-contracts";

import type { AgentExecutionRequestV1 } from "./execution-request.js";

export type AgentExecutionCapabilityPurpose =
  | "analysis"
  | "animation"
  | "presenter"
  | "speech"
  | "text"
  | "transcription"
  | "video"
  | "visual";

export interface AgentExecutionCapabilityProjection {
  readonly candidate_capabilities: readonly AgentExecutionModelCapability[];
  readonly purpose: AgentExecutionCapabilityPurpose;
  readonly selection: AgentExactModelSelectionV1;
  readonly video_size?: Readonly<{width:number;height:number;shot_index:number}>;
}

function projection(
  purpose: AgentExecutionCapabilityPurpose,
  candidateCapabilities: readonly AgentExecutionModelCapability[],
  selection: AgentExactModelSelectionV1,
): AgentExecutionCapabilityProjection {
  return Object.freeze({
    candidate_capabilities: Object.freeze([...candidateCapabilities]),
    purpose,
    selection: Object.freeze({
      model_id: selection.model_id,
      profile_id: selection.profile_id,
      provider_id: selection.provider_id,
      ...(selection.workflow_id === undefined
        ? {}
        : { workflow_id: selection.workflow_id }),
    }),
  });
}

function authoredCapabilities(input: { readonly authoring?: PipelineAuthoring | undefined; readonly speech?: { readonly selection: CapabilitySelection } | null | undefined; readonly visual: CapabilitySelection | { readonly mode: "none" } }): AgentExecutionCapabilityProjection[] {
  const result: AgentExecutionCapabilityProjection[] = [];
  if (input.authoring?.narration !== false) {
    if (!input.speech) throw Error("Narration requires original speech capability");
    result.push(projection("speech", ["speech"], input.speech.selection));
  }
  const shots: readonly Pick<NonNullable<PipelineAuthoring["shots"]>[number],
    "visual_kind" | "source" | "source_artifact" | "source_work" | "selection" | "video_size">[] =
    input.authoring?.shots ?? [{ visual_kind: input.authoring?.visual_kind ?? "image" }];
  for (const [index, shot] of shots.entries()) {
    if (shot.visual_kind === "graphic" || shot.source || shot.source_artifact || shot.source_work) continue;
    const selected = shot.selection ?? ("mode" in input.visual ? undefined : input.visual);
    if (!selected) throw Error("Generated shot requires original capability selection");
    const use = projection("visual", [shot.visual_kind], selected);
    result.push(shot.video_size ? {
      ...use, video_size: { ...shot.video_size, shot_index: index },
    } : use);
  }
  return result;
}

export function projectAgentExecutionCapabilities(
  execution: AgentExecutionRequestV1,
): readonly AgentExecutionCapabilityProjection[] {
  switch (execution.kind) {
    case "series-production":{
      const input=execution.input;return Object.freeze([
        ...(input.script_model&&input.scripts.some(row=>!row.retained_screenplay)?[projection("text",["text"],input.script_model)]:[]),
        ...(input.shared_assets.image&&input.shared_assets.plan.assets.some(asset=>asset.nodes.some(node=>node.kind==="generate"))?[projection("visual",["image"],input.shared_assets.image.selection)]:[]),
        ...input.episodes.flatMap(row=>[projection("visual",["image"],row.recipe.storyboard.selection),projection("video",["video"],row.recipe.video.selection),...[row.recipe.video.postprocess,row.recipe.video.silent,row.recipe.video.fallback].flatMap(route=>route?[projection("video",["video"],route.selection)]:[]),...row.recipe.characters.flatMap(character=>row.recipe.video.audio_mode!=="native"&&character.voice?[projection("speech",["speech"],character.voice.selection)]:[])]),
      ]);
    }
    case "asset-preparation":return Object.freeze(execution.input.image&&execution.input.plan.assets.some(asset=>asset.nodes.some(node=>node.kind==="generate"))?[projection("visual",["image"],execution.input.image.selection)]:[]);
    case "short-drama":{
      const input=execution.input;
      return Object.freeze([
        ...(input.asset_preparation.image&&input.asset_preparation.plan.assets.some(asset=>asset.nodes.some(node=>node.kind==="generate"))?[projection("visual",["image"],input.asset_preparation.image.selection)]:[]),
        projection("visual",["image"],input.storyboard.selection),projection("video",["video"],input.video.selection),
        ...[input.video.postprocess,input.video.silent,input.video.fallback].flatMap(route=>route?[projection("video",["video"],route.selection)]:[]),
        ...input.characters.flatMap(character=>input.video.audio_mode!=="native"&&character.voice?[projection("speech",["speech"],character.voice.selection)]:[]),
      ]);
    }
    case "standard":
      return Object.freeze([
        projection("text", ["text"], execution.input.text_selection),
        ...authoredCapabilities(execution.input),
      ]);
    case "batch":
      return Object.freeze([
        projection("text", ["text"], execution.input.configuration.text_selection),
        ...authoredCapabilities(execution.input.configuration),
      ]);
    case "asset-based":
      return Object.freeze([
        projection("analysis", ["vision"], execution.input.analysis_selection),
        projection("text", ["text"], execution.input.text_selection),
        ...(execution.input.speech ? [projection("speech", ["speech"], execution.input.speech.selection)] : []),
        ...(execution.input.authoring?.shots
          ? execution.input.authoring.shots.flatMap(shot => {
            const asset = shot.source ? execution.input.assets.find(asset => canonicalCreationValue(asset.resource) === canonicalCreationValue(shot.source)) : undefined;
            if (shot.source && !asset) throw Error("Asset shot source is not selected");
            if (asset) {
              const strategy = resolveAssetShotStrategy(asset, shot, execution.input.animation);
              return strategy.kind === "animate" ? [projection("animation", ["video"], strategy.selection)] : [];
            }
            const animation = resolveAssetShotAnimation(shot, execution.input.animation);
            return animation.mode === "provider" ? [projection("animation", ["video"], animation.selection)] : [];
          })
          : execution.input.animation.mode === "provider" ? [projection("animation", ["video"], execution.input.animation.selection)] : []),
      ]);
    case "digital-human":
      return Object.freeze([
        projection("text", ["text"], execution.input.text_selection),
        projection("speech", ["speech"], execution.input.speech.selection),
        projection("video", ["video"], execution.input.video.selection),
        ...(execution.input.mode === "product"
          ? [projection("presenter", ["image"], execution.input.presenter.selection)]
          : []),
      ]);
    case "image-to-video":
    case "action-transfer":
      return Object.freeze([
        projection("video", ["video"], execution.input.selection),
      ]);
    case "audio-transcription":
      return Object.freeze([
        projection("transcription", ["transcription"], execution.input.selection),
      ]);
  }
}
