import { describe, expect, test } from "vitest";

import {
  defaultTaskTemplateDraft,
  taskTemplateCreateInputSchema,
  taskTemplateDraftSchema,
  taskTemplateRecordSchema,
  taskTemplateRemoveInputSchema,
  taskTemplateUpdateInputSchema,
} from "../src/index.js";

const projectId = `project_${"p".repeat(26)}`;
const templateId = `task_template_${"t".repeat(26)}`;

const validDrafts = [
  { goal: "为春季新品制作 30 秒发布视频", kind: "agent" },
  {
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
    text: "第一段旁白",
    title: "春季新品",
  },
  {
    intent: "突出轻盈质感",
    kind: "assets",
    target_duration_seconds: 30,
    title: "素材成片",
  },
  {
    kind: "avatar",
    mode: "product",
    product_name: "轻盈跑鞋",
    script: "欢迎了解新品",
    speech_speed: 1.2,
    user_direction: "自然微笑",
    voice_id: "zh-CN-YunjianNeural",
  },
  { kind: "motion", prompt: "镜头缓慢推进" },
  { kind: "transfer", prompt: "保持角色动作节奏" },
  {
    kind: "batch",
    max_prompt_words: 60,
    min_prompt_words: 30,
    n_scenes: 5,
    narration_max_words: 24,
    narration_min_words: 8,
    title_prefix: "产品短片",
    topics: "跑鞋\n冲锋衣",
  },
] as const;

describe("task template contracts", () => {
  test.each(validDrafts)("round-trips the $kind draft", (draft) => {
    expect(taskTemplateDraftSchema.parse(draft)).toEqual(draft);
  });

  test("rejects fields that could carry a task-bound resource", () => {
    expect(taskTemplateDraftSchema.safeParse({
      kind: "motion",
      prompt: "推进",
      resource: {
        digest: "d".repeat(64),
        id: `res_${"r".repeat(26)}`,
        schema_version: 1,
        task_id: "task_forbidden",
      },
    }).success).toBe(false);
  });

  test("rejects unrecognized file and provider fields at the record boundary", () => {
    const record = {
      created_at: "2026-08-19T00:00:00.000Z",
      description: "可复用任务草稿",
      display_name: "春季发布",
      draft: validDrafts[0],
      project_id: projectId,
      revision: 0,
      schema_version: 1,
      task_display_title: "春季发布任务",
      task_template_id: templateId,
      updated_at: "2026-08-19T00:00:00.000Z",
    };
    expect(taskTemplateRecordSchema.parse(record)).toEqual(record);
    expect(taskTemplateRecordSchema.safeParse({
      ...record,
      file_path: "/private/project/secret.mov",
    }).success).toBe(false);
    expect(taskTemplateRecordSchema.safeParse({
      ...record,
      provider_snapshot_id: "provider_snapshot_secret",
    }).success).toBe(false);
  });

  test("enforces numeric form bounds and ordered word ranges", () => {
    expect(taskTemplateDraftSchema.safeParse({
      ...validDrafts[1],
      n_scenes: 0,
    }).success).toBe(false);
    expect(taskTemplateDraftSchema.safeParse({
      ...validDrafts[1],
      max_prompt_words: 10,
      min_prompt_words: 11,
    }).success).toBe(false);
    expect(taskTemplateDraftSchema.safeParse({
      ...validDrafts[2],
      target_duration_seconds: 121,
    }).success).toBe(false);
    expect(taskTemplateDraftSchema.safeParse({
      ...validDrafts[3],
      speech_speed: 0.4,
    }).success).toBe(false);
    expect(taskTemplateDraftSchema.safeParse({
      ...validDrafts[6],
      narration_max_words: 7,
      narration_min_words: 8,
    }).success).toBe(false);
  });

  test("validates revisioned create, update, remove, and timestamp ordering", () => {
    const create = {
      description: "  可复用任务草稿  ",
      display_name: "  春季发布  ",
      draft: validDrafts[0],
      project_id: projectId,
      task_display_title: "春季发布任务",
    };
    expect(taskTemplateCreateInputSchema.parse(create)).toMatchObject({
      description: "可复用任务草稿",
      display_name: "春季发布",
    });
    expect(taskTemplateUpdateInputSchema.parse({
      description: create.description,
      display_name: create.display_name,
      draft: create.draft,
      expected_revision: 2,
      task_display_title: create.task_display_title,
      task_template_id: templateId,
    })).toMatchObject({ expected_revision: 2, task_template_id: templateId });
    expect(taskTemplateRemoveInputSchema.parse({
      expected_revision: 2,
      task_template_id: templateId,
    })).toEqual({ expected_revision: 2, task_template_id: templateId });
    expect(taskTemplateRecordSchema.safeParse({
      ...create,
      created_at: "2026-08-19T00:00:01.000Z",
      revision: 0,
      schema_version: 1,
      task_template_id: templateId,
      updated_at: "2026-08-19T00:00:00.000Z",
    }).success).toBe(false);
  });

  test("provides frozen defaults aligned with each existing creation form", () => {
    expect(defaultTaskTemplateDraft("script")).toEqual({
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
    expect(defaultTaskTemplateDraft("assets")).toMatchObject({
      kind: "assets",
      target_duration_seconds: 30,
    });
    expect(defaultTaskTemplateDraft("avatar")).toMatchObject({
      kind: "avatar",
      mode: "product",
      speech_speed: 1.2,
    });
    expect(defaultTaskTemplateDraft("batch")).toMatchObject({
      kind: "batch",
      n_scenes: 5,
    });
    expect(Object.isFrozen(defaultTaskTemplateDraft("agent"))).toBe(true);
  });
});
