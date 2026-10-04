import type { ArtifactStore } from "@onepix/application";
import {
  DeterministicSpeechAdapter,
  type SpeechSynthesisPort,
} from "@onepix/model-ports";

import { createUtilitySpeechArtifactWriter } from "./artifacts.js";

export function createUtilityDeterministicSpeechAdapter(options: {
  readonly artifactStore: ArtifactStore;
  readonly onCall?: ((operation: string) => void) | undefined;
}): SpeechSynthesisPort {
  const adapter = new DeterministicSpeechAdapter({
    artifactWriter: createUtilitySpeechArtifactWriter(options.artifactStore),
  });
  return Object.freeze({
    synthesize(
      request: Parameters<SpeechSynthesisPort["synthesize"]>[0],
      signal: Parameters<SpeechSynthesisPort["synthesize"]>[1],
    ) {
      options.onCall?.("speech.synthesize");
      return adapter.synthesize(request, signal);
    },
  });
}
