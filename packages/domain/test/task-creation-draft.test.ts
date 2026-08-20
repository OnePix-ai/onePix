import { describe, expect, test } from "vitest";

import {
  defaultTaskCreationDraft,
  taskCreationDraftSchema,
} from "../src/index.js";

describe("task creation drafts", () => {
  test("provides isolated strict form defaults without template identity", () => {
    const first = defaultTaskCreationDraft("script");
    const second = defaultTaskCreationDraft("script");

    expect(first).toEqual({
      bgm_mode: "loop",
      bgm_volume: 0.2,
      concurrency: 1,
      fps: 30,
      kind: "script",
      max_prompt_words: 60,
      min_prompt_words: 30,
      mode: "generate",
      n_scenes: 5,
      speech_speed: 1.2,
      split_mode: "paragraph",
      text: "",
      title: "",
    });
    expect(first).not.toBe(second);
    expect(taskCreationDraftSchema.safeParse({
      ...first,
      task_template_id: `task_template_${"t".repeat(26)}`,
    }).success).toBe(false);
  });

  test("keeps the existing form bounds and excludes task resources", () => {
    expect(taskCreationDraftSchema.safeParse({
      kind: "motion",
      prompt: "镜头缓慢推进",
      resource: {
        digest: "d".repeat(64),
        id: `res_${"r".repeat(26)}`,
        schema_version: 1,
        task_id: "task_forbidden",
      },
    }).success).toBe(false);
    expect(taskCreationDraftSchema.safeParse({
      ...defaultTaskCreationDraft("script"),
      max_prompt_words: 10,
      min_prompt_words: 11,
    }).success).toBe(false);
  });
});
