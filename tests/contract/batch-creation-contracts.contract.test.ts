import { batchCreateInputSchema } from "@onepix/application/batch";
import {
  desktopBatchCreateInputSchema,
  type DesktopBatchCreateInputV1,
} from "@onepix/contracts";
import { describe, expect, expectTypeOf, it } from "vitest";

function validInput() {
  return {
    configuration: {
      n_scenes: 3,
      narration_max_words: 24,
      narration_min_words: 8,
      visual: { max_prompt_words: 60, min_prompt_words: 30 },
    },
    schema_version: 1 as const,
    title_prefix: "Series",
    topics: ["first", "second"],
  };
}

describe("Batch Creation desktop boundary", () => {
  it("is a strict subset of the existing Application Batch input", () => {
    const desktop = desktopBatchCreateInputSchema.parse(validInput());
    expect(batchCreateInputSchema.parse(desktop)).toEqual(desktop);
    expectTypeOf(desktop).toEqualTypeOf<DesktopBatchCreateInputV1>();
  });

  it("enforces count, per-topic, aggregate, title, bounds, and exact keys", () => {
    const cases = [
      { ...validInput(), topics: [] },
      { ...validInput(), topics: Array.from({ length: 101 }, () => "topic") },
      { ...validInput(), topics: [" \n "] },
      { ...validInput(), topics: ["x".repeat(10_001)] },
      { ...validInput(), topics: Array.from({ length: 11 }, () => "x".repeat(10_000)) },
      { ...validInput(), title_prefix: "x".repeat(201) },
      {
        ...validInput(),
        configuration: {
          ...validInput().configuration,
          narration_max_words: 5,
          narration_min_words: 6,
        },
      },
      {
        ...validInput(),
        configuration: {
          ...validInput().configuration,
          visual: { max_prompt_words: 29, min_prompt_words: 30 },
        },
      },
      { ...validInput(), private_path: "/private/final.mp4" },
    ];
    for (const candidate of cases) {
      expect(desktopBatchCreateInputSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("accepts exact boundary values", () => {
    expect(desktopBatchCreateInputSchema.parse({
      ...validInput(),
      title_prefix: "x".repeat(200),
      topics: Array.from({ length: 100 }, () => "x".repeat(1_000)),
    }).topics).toHaveLength(100);
    expect(desktopBatchCreateInputSchema.parse({
      ...validInput(),
      topics: ["x".repeat(10_000)],
    }).topics[0]).toHaveLength(10_000);
  });
});
