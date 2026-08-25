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

export function projectAgentExecutionCapabilities(
  execution: AgentExecutionRequestV1,
): readonly AgentExecutionCapabilityProjection[] {
  switch (execution.kind) {
    case "standard":
      return Object.freeze([
        projection("text", ["text"], execution.input.text_selection),
        projection("speech", ["speech"], execution.input.speech.selection),
        ...("mode" in execution.input.visual
          ? []
          : [projection("visual", ["image", "video"], execution.input.visual)]),
      ]);
    case "batch":
      return Object.freeze([
        projection("text", ["text"], execution.input.configuration.text_selection),
        projection("speech", ["speech"], execution.input.configuration.speech.selection),
        projection("visual", ["image", "video"], execution.input.configuration.visual),
      ]);
    case "asset-based":
      return Object.freeze([
        projection("analysis", ["vision"], execution.input.analysis_selection),
        projection("text", ["text"], execution.input.text_selection),
        projection("speech", ["speech"], execution.input.speech.selection),
        ...(execution.input.animation.mode === "provider"
          ? [projection("animation", ["video"], execution.input.animation.selection)]
          : []),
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
