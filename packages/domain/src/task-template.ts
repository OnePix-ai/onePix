import { z } from "zod";

import { isoDateTimeSchema } from "./ids.js";
import { projectIdSchema, taskDisplayTitleSchema } from "./project-workspace.js";

const revisionSchema = z.number().int().safe().nonnegative();
const boundedTextSchema = z.string().max(65_536).refine(
  (value) => !/[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
);
const shortTextSchema = z.string().max(512).refine(
  (value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
);
const wordCountSchema = z.number().int().safe().min(0).max(10_000);
const promptWordRange = {
  max_prompt_words: wordCountSchema,
  min_prompt_words: wordCountSchema,
} as const;

export const taskTemplateIdSchema = z.string().regex(
  /^task_template_[a-z0-9]{26}$/u,
);
export const taskTemplateNameSchema = z.string().trim().min(1).max(128)
  .refine((value) => !/[\u0000-\u001f\u007f/\\]/u.test(value));
export const taskTemplateDescriptionSchema = z.string().trim().max(500)
  .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));

const agentDraftSchema = z.object({
  goal: boundedTextSchema,
  kind: z.literal("agent"),
}).strict();

const scriptDraftSchema = z.object({
  bgm_mode: z.enum(["loop", "truncate"]),
  bgm_volume: z.number().finite().min(0).max(1),
  concurrency: z.number().int().safe().min(1).max(8),
  fps: z.number().int().safe().min(1).max(120),
  kind: z.literal("script"),
  ...promptWordRange,
  mode: z.enum(["fixed", "generate"]),
  n_scenes: z.number().int().safe().min(1).max(100),
  speech_speed: z.number().finite().min(0.5).max(2),
  split_mode: z.enum(["line", "paragraph", "sentence"]),
  text: boundedTextSchema,
  title: shortTextSchema,
}).strict().superRefine((draft, context) => {
  if (draft.min_prompt_words > draft.max_prompt_words) {
    context.addIssue({
      code: "custom",
      message: "Minimum prompt words cannot exceed maximum prompt words",
      path: ["min_prompt_words"],
    });
  }
});

const assetsDraftSchema = z.object({
  intent: boundedTextSchema,
  kind: z.literal("assets"),
  target_duration_seconds: z.number().int().safe().min(15).max(120),
  title: shortTextSchema,
}).strict();

const avatarDraftSchema = z.object({
  kind: z.literal("avatar"),
  mode: z.enum(["custom", "product"]),
  product_name: shortTextSchema,
  script: boundedTextSchema,
  speech_speed: z.number().finite().min(0.5).max(2),
  user_direction: shortTextSchema,
  voice_id: shortTextSchema,
}).strict();

const motionDraftSchema = z.object({
  kind: z.literal("motion"),
  prompt: boundedTextSchema,
}).strict();

const transferDraftSchema = z.object({
  kind: z.literal("transfer"),
  prompt: boundedTextSchema,
}).strict();

const batchDraftSchema = z.object({
  kind: z.literal("batch"),
  ...promptWordRange,
  n_scenes: z.number().int().safe().min(1).max(100),
  narration_max_words: wordCountSchema,
  narration_min_words: wordCountSchema,
  title_prefix: shortTextSchema,
  topics: boundedTextSchema,
}).strict().superRefine((draft, context) => {
  if (draft.min_prompt_words > draft.max_prompt_words) {
    context.addIssue({
      code: "custom",
      message: "Minimum prompt words cannot exceed maximum prompt words",
      path: ["min_prompt_words"],
    });
  }
  if (draft.narration_min_words > draft.narration_max_words) {
    context.addIssue({
      code: "custom",
      message: "Minimum narration words cannot exceed maximum narration words",
      path: ["narration_min_words"],
    });
  }
});

export const taskTemplateDraftSchema = z.discriminatedUnion("kind", [
  agentDraftSchema,
  scriptDraftSchema,
  assetsDraftSchema,
  avatarDraftSchema,
  motionDraftSchema,
  transferDraftSchema,
  batchDraftSchema,
]);

export const taskTemplateCreateInputSchema = z.object({
  description: taskTemplateDescriptionSchema,
  display_name: taskTemplateNameSchema,
  draft: taskTemplateDraftSchema,
  project_id: projectIdSchema,
  task_display_title: taskDisplayTitleSchema,
}).strict();

export const taskTemplateUpdateInputSchema = z.object({
  description: taskTemplateDescriptionSchema,
  display_name: taskTemplateNameSchema,
  draft: taskTemplateDraftSchema,
  expected_revision: revisionSchema,
  task_display_title: taskDisplayTitleSchema,
  task_template_id: taskTemplateIdSchema,
}).strict();

export const taskTemplateRemoveInputSchema = z.object({
  expected_revision: revisionSchema,
  task_template_id: taskTemplateIdSchema,
}).strict();

export const taskTemplateRecordSchema = z.object({
  created_at: isoDateTimeSchema,
  description: taskTemplateDescriptionSchema,
  display_name: taskTemplateNameSchema,
  draft: taskTemplateDraftSchema,
  project_id: projectIdSchema,
  revision: revisionSchema,
  schema_version: z.literal(1),
  task_display_title: taskDisplayTitleSchema,
  task_template_id: taskTemplateIdSchema,
  updated_at: isoDateTimeSchema,
}).strict().superRefine((record, context) => {
  if (Date.parse(record.updated_at) < Date.parse(record.created_at)) {
    context.addIssue({
      code: "custom",
      message: "Task template update cannot precede creation",
      path: ["updated_at"],
    });
  }
});

export type TaskTemplateId = z.infer<typeof taskTemplateIdSchema>;
export type TaskTemplateDraftV1 = z.infer<typeof taskTemplateDraftSchema>;
export type TaskTemplateKind = TaskTemplateDraftV1["kind"];
export type TaskTemplateCreateInputV1 = z.infer<typeof taskTemplateCreateInputSchema>;
export type TaskTemplateUpdateInputV1 = z.infer<typeof taskTemplateUpdateInputSchema>;
export type TaskTemplateRemoveInputV1 = z.infer<typeof taskTemplateRemoveInputSchema>;
export type TaskTemplateRecordV1 = z.infer<typeof taskTemplateRecordSchema>;

const defaults = Object.freeze({
  agent: Object.freeze({ goal: "", kind: "agent" as const }),
  assets: Object.freeze({
    intent: "",
    kind: "assets" as const,
    target_duration_seconds: 30,
    title: "",
  }),
  avatar: Object.freeze({
    kind: "avatar" as const,
    mode: "product" as const,
    product_name: "",
    script: "",
    speech_speed: 1.2,
    user_direction: "",
    voice_id: "zh-CN-YunjianNeural",
  }),
  batch: Object.freeze({
    kind: "batch" as const,
    max_prompt_words: 60,
    min_prompt_words: 30,
    n_scenes: 5,
    narration_max_words: 24,
    narration_min_words: 8,
    title_prefix: "",
    topics: "",
  }),
  motion: Object.freeze({ kind: "motion" as const, prompt: "" }),
  script: Object.freeze({
    bgm_mode: "loop" as const,
    bgm_volume: 0.2,
    concurrency: 1,
    fps: 30,
    kind: "script" as const,
    max_prompt_words: 60,
    min_prompt_words: 30,
    mode: "generate" as const,
    n_scenes: 5,
    speech_speed: 1.2,
    split_mode: "paragraph" as const,
    text: "",
    title: "",
  }),
  transfer: Object.freeze({ kind: "transfer" as const, prompt: "" }),
}) satisfies Record<TaskTemplateKind, TaskTemplateDraftV1>;

export function defaultTaskTemplateDraft<Kind extends TaskTemplateKind>(
  kind: Kind,
): Extract<TaskTemplateDraftV1, { readonly kind: Kind }> {
  return defaults[kind] as unknown as Extract<
    TaskTemplateDraftV1,
    { readonly kind: Kind }
  >;
}
