import { describe, expect, it } from "vitest";

import {
  taskCreationDefaultsSchema,
  taskCreationPresetSchema,
} from "../src/index.js";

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
      source_display_title: "春季发布",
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
      source_display_title: "推进",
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

describe("Agent task creation default preferences", () => {
  it("accepts complete resource-free defaults without making optional slots required", () => {
    const value = {
      capability_defaults: {
        speech: { selection },
        visual: {
          parameters: { prompt_extend: true },
          selection: { ...selection, workflow_id: "workflow.image.default" },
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
        n_scenes: 7,
        speech_speed: 1.2,
        split_mode: "paragraph",
        text: "秋季新品文案",
        title: "秋季发布",
      },
      render_style: {
        parameters: { accent: "#20A090" },
        template: {
          digest: "b".repeat(64),
          id: "onepix.1080x1920.video-captions",
          version: "1.0.0",
        },
      },
      schema_version: 1,
      voice_id: "zh-CN-YunjianNeural",
    } as const;

    expect(taskCreationDefaultsSchema.parse(value)).toEqual(value);
    expect(taskCreationDefaultsSchema.parse({
      capability_defaults: {},
      draft: { kind: "motion", prompt: "缓慢推进" },
      schema_version: 1,
    })).toEqual({
      capability_defaults: {},
      draft: { kind: "motion", prompt: "缓慢推进" },
      schema_version: 1,
    });
  });

  it("rejects resources, unknown capability slots, and unbounded preference fields", () => {
    const base = {
      capability_defaults: {},
      draft: { kind: "motion", prompt: "缓慢推进" },
      schema_version: 1,
    } as const;
    expect(taskCreationDefaultsSchema.safeParse({
      ...base,
      draft: { ...base.draft, images: [{ task_id: "task_private" }] },
    }).success).toBe(false);
    expect(taskCreationDefaultsSchema.safeParse({
      ...base,
      capability_defaults: { filesystem: { selection } },
    }).success).toBe(false);
    expect(taskCreationDefaultsSchema.safeParse({
      ...base,
      callback_url: "https://example.test/callback",
    }).success).toBe(false);
    expect(taskCreationDefaultsSchema.safeParse({
      ...base,
      draft: { goal: "Plan inside a plan", kind: "agent" },
    }).success).toBe(false);
    expect(taskCreationDefaultsSchema.safeParse({
      ...base,
      capability_defaults: {
        visual: {
          parameters: {
            nested: {
              source: {
                digest: "d".repeat(64),
                id: `res_${"r".repeat(26)}`,
                schema_version: 1,
                task_id: "task_private",
              },
            },
          },
          selection,
        },
      },
    }).success).toBe(false);
  });
});
