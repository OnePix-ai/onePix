import type { ArtifactStore } from "@onepix/application";
import type {
  SpeechSynthesisPort,
  SpeechSynthesisRequest,
} from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilitySpeechAdapters,
  readUtilitySpeechAdapterSetting,
} from "../src/utility/speech/adapters.js";

const unusedArtifactStore = {
  get: vi.fn(),
  list: vi.fn(),
  put: vi.fn(),
} satisfies ArtifactStore;

const speechRequest: SpeechSynthesisRequest = {
  budget: { max_duration_seconds: 60, max_text_characters: 100 },
  correlation_id: "correlation_0123456789abcdefghijklmnop",
  format: "wav",
  speed: 1,
  task_id: "20260719_120000_utilityspeech",
  text: "offline capability probe",
  voice: "fixture-voice",
};

describe("utility speech adapter settings", () => {
  it("defaults required offline runs to the deterministic adapter", () => {
    expect(readUtilitySpeechAdapterSetting(undefined)).toBe("deterministic");
    expect(readUtilitySpeechAdapterSetting("")).toBe("deterministic");
  });

  it("rejects unknown adapter settings", () => {
    expect(() => readUtilitySpeechAdapterSetting("automatic")).toThrow(
      "Utility speech adapter setting is invalid",
    );
  });

  it.each(["comfyui", "edge"] as const)(
    "keeps an explicitly selected %s adapter without fallback",
    (selected) => {
      const optionalAdapter = { synthesize: vi.fn() } as SpeechSynthesisPort;

      const result = createUtilitySpeechAdapters({
        artifactStore: unusedArtifactStore,
        selected,
        [selected]: optionalAdapter,
      });

      expect(result).toBe(optionalAdapter);
    },
  );

  it.each([
    ["edge", "Edge speech network capability is unavailable"],
    ["comfyui", "ComfyUI local service capability is unavailable"],
  ] as const)(
    "constructs the selected %s adapter with a denied offline capability",
    async (selected, detail) => {
      const adapter = createUtilitySpeechAdapters({
        artifactStore: unusedArtifactStore,
        selected,
      });

      await expect(adapter.synthesize(
        speechRequest,
        new AbortController().signal,
      )).rejects.toMatchObject({
        diagnostic: expect.objectContaining({ detail }),
      });
    },
  );
});
