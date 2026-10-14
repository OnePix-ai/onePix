import { z } from "zod";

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
  narration_enabled: z.boolean().optional(),
  visual_kind: z.enum(["image", "video", "graphic"]).optional(),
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
  concurrency: z.number().int().safe().min(1).max(8),
  intent: boundedTextSchema,
  kind: z.literal("assets"),
  narration_enabled: z.boolean().optional(),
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

export const manualTaskCreationDraftSchema = z.discriminatedUnion("kind", [
  scriptDraftSchema,
  assetsDraftSchema,
  avatarDraftSchema,
  motionDraftSchema,
  transferDraftSchema,
  batchDraftSchema,
]);

export const taskCreationDraftSchema = z.discriminatedUnion("kind", [
  agentDraftSchema,
  scriptDraftSchema,
  assetsDraftSchema,
  avatarDraftSchema,
  motionDraftSchema,
  transferDraftSchema,
  batchDraftSchema,
]);

export type ManualTaskCreationDraftV1 = z.infer<typeof manualTaskCreationDraftSchema>;
export type TaskCreationDraftV1 = z.infer<typeof taskCreationDraftSchema>;
export type TaskCreationKind = TaskCreationDraftV1["kind"];

const defaults = {
  agent: { goal: "", kind: "agent" as const },
  assets: {
    concurrency: 1,
    intent: "",
    kind: "assets" as const,
    target_duration_seconds: 30,
    title: "",
  },
  avatar: {
    kind: "avatar" as const,
    mode: "product" as const,
    product_name: "",
    script: "",
    speech_speed: 1.2,
    user_direction: "",
    voice_id: "zh-CN-YunjianNeural",
  },
  batch: {
    kind: "batch" as const,
    max_prompt_words: 60,
    min_prompt_words: 30,
    n_scenes: 5,
    narration_max_words: 24,
    narration_min_words: 8,
    title_prefix: "",
    topics: "",
  },
  motion: { kind: "motion" as const, prompt: "" },
  script: {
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
  },
  transfer: { kind: "transfer" as const, prompt: "" },
} satisfies Record<TaskCreationKind, TaskCreationDraftV1>;

export function defaultTaskCreationDraft<Kind extends TaskCreationKind>(
  kind: Kind,
): Extract<TaskCreationDraftV1, { readonly kind: Kind }> {
  return structuredClone(defaults[kind]) as unknown as Extract<
    TaskCreationDraftV1,
    { readonly kind: Kind }
  >;
}
