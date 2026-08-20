import { describe, expect, it } from "vitest";

import { taskCreationPresetSchema } from "../src/index.js";

const selection = {
  model_id: "qwen-plus",
  profile_id: `provider_profile_${"p".repeat(26)}`,
  provider_id: "dashscope",
};

describe("task creation preset contract", () => {
  it("accepts one strict resource-free script preset", () => {
    const value = {
      configuration: {
        kind: "script",
        speech: {
          mode: "direct",
          selection,
          speed: 1.2,
          voice_id: "zh-CN-YunjianNeural",
        },
        template: {
          digest: "a".repeat(64),
          id: "onepix.1080x1920.image-default",
          version: "1.0.0",
        },
        template_params: { author: "@onePix" },
        text_selection: selection,
        visual: {
          max_prompt_words: 60,
          min_prompt_words: 30,
          mode: "none",
        },
      },
      draft: {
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
        text: "春日脚本",
        title: "春季发布",
      },
      kind: "script",
      project_id: `project_${"j".repeat(26)}`,
      schema_version: 1,
      source_task_id: "task_source",
      task_display_title: "春季发布 · 新任务",
      warnings: ["bgm_resource_omitted"],
    } as const;

    expect(taskCreationPresetSchema.parse(value)).toEqual(value);
  });

  it("rejects task resources and mismatched kinds", () => {
    const base = {
      configuration: {
        kind: "motion",
        parameters: {},
        selection,
      },
      draft: { kind: "motion", prompt: "镜头缓慢推进" },
      kind: "motion",
      schema_version: 1,
      source_task_id: "task_source",
      task_display_title: "推进 · 新任务",
      warnings: [],
    } as const;
    expect(taskCreationPresetSchema.safeParse({
      ...base,
      draft: {
        ...base.draft,
        images: [{
          digest: "d".repeat(64),
          id: `res_${"r".repeat(26)}`,
          schema_version: 1,
          task_id: "task_source",
        }],
      },
    }).success).toBe(false);
    expect(taskCreationPresetSchema.safeParse({
      ...base,
      kind: "transfer",
    }).success).toBe(false);
  });
});
