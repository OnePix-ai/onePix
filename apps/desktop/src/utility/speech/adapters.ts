import type { ArtifactStore } from "@onepix/application";
import {
  createSpeechAdapterSelection,
  DeterministicSpeechAdapter,
  EdgeSpeechAdapter,
  type SpeechSynthesisPort,
} from "@onepix/model-ports";

import { createUtilitySpeechArtifactWriter } from "./artifacts.js";

export type UtilitySpeechAdapterId = "comfyui" | "deterministic" | "edge";

export function readUtilitySpeechAdapterSetting(value: unknown): UtilitySpeechAdapterId {
  if (value === undefined || value === "") return "deterministic";
  if (value === "comfyui" || value === "deterministic" || value === "edge") return value;
  throw new TypeError("Utility speech adapter setting is invalid");
}

export function createUtilitySpeechAdapters(options: {
  readonly artifactStore: ArtifactStore;
  readonly selected: UtilitySpeechAdapterId;
  readonly comfyui?: SpeechSynthesisPort;
  readonly edge?: SpeechSynthesisPort;
}): SpeechSynthesisPort {
  const artifactWriter = createUtilitySpeechArtifactWriter(options.artifactStore);
  const edge = options.edge ?? (options.selected === "edge"
    ? new EdgeSpeechAdapter({
        artifactWriter,
        network: { probe: async () => false },
        probe: async () => {
          throw new TypeError("Offline Edge speech probe must not run");
        },
        transport: {
          async synthesize() {
            throw new TypeError("Offline Edge speech transport must not run");
          },
        },
      })
    : undefined);
  const comfyui = options.comfyui;
  return createSpeechAdapterSelection({
    deterministic: new DeterministicSpeechAdapter({ artifactWriter }),
    selected: options.selected,
    ...(comfyui === undefined ? {} : { comfyui }),
    ...(edge === undefined ? {} : { edge }),
  });
}
