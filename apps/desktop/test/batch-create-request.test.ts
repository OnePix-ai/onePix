import type { DesktopBatchCreateInputV2 } from "@onepix/contracts/batch";
import { describe, expect, expectTypeOf, it } from "vitest";

import { createBatchInput } from
  "../src/renderer/src/features/tasks/batch-create-request.js";

const PROFILE = "provider_profile_01j00000000000000000000000";
const exact = (capability: "image" | "speech" | "text", model_id: string) => ({
  entry: { alias: `${capability} alias`, capability, enabled: true, model_display_name: model_id, model_id, profile_id: PROFILE, provider_display_name: `${capability} provider`, provider_id: `${capability}-provider`, verified: true },
  selection: { model_id, profile_id: PROFILE, provider_id: `${capability}-provider` },
});
const text = exact("text", "text-model");
const speech = exact("speech", "speech-model");
const image = exact("image", "image-model");
const catalog = [
  text.entry,
  speech.entry,
  image.entry,
  { ...image.entry, capability: "video" as const },
];

describe("Batch Create request", () => {
  it("owns one exact Text, Speech, and visual selection in strict V2", () => {
    const input = createBatchInput({
      catalog,
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: { mode: "direct", selection: speech.selection },
      text: " Alpha\nBeta ",
      textSelection: text.selection,
      titlePrefix: " Series ",
      visual: { ...image.selection, max_prompt_words: 60, min_prompt_words: 30 },
    });
    expect(input).toMatchObject({
      configuration: {
        speech: { selection: { profile_id: PROFILE } },
        text_selection: { profile_id: PROFILE },
        visual: { profile_id: PROFILE },
      },
      schema_version: 2,
      topics: ["Alpha", "Beta"],
    });
    expectTypeOf(input).toEqualTypeOf<DesktopBatchCreateInputV2>();
  });

  it("rejects a stale exact selection instead of substituting another profile", () => {
    expect(() => createBatchInput({
      catalog: catalog.map((entry) => entry.capability === "speech"
        ? { ...entry, verified: false }
        : entry),
      narrationMaxWords: 24,
      narrationMinWords: 8,
      nScenes: 3,
      speech: { mode: "direct", selection: speech.selection },
      text: "Alpha",
      textSelection: text.selection,
      titlePrefix: "",
      visual: image.selection,
    })).toThrow();
  });
});
