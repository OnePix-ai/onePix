import {
  projectIdSchema,
  providerProfileIdSchema,
  resourceRefSchema,
  manualTaskCreationDraftSchema,
  taskCreationDraftSchema,
  taskDisplayTitleSchema,
  taskIdSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { z } from "zod";

const capabilitySelectionSchema = z.object({
  model_id: z.string().min(1).max(128),
  profile_id: providerProfileIdSchema,
  provider_id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  workflow_id: z.string().min(1).max(256).optional(),
}).strict();

const directSelectionSchema = capabilitySelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Direct capability selection cannot include a workflow",
        path: ["workflow_id"],
      });
    }
  },
);

const workflowSelectionSchema = capabilitySelectionSchema.superRefine(
  (selection, context) => {
    if (selection.workflow_id === undefined) {
      context.addIssue({
        code: "custom",
        message: "Workflow capability selection requires a workflow",
        path: ["workflow_id"],
      });
    }
  },
);

const safeParameterRecordSchema = z.record(
  z.string().min(1).max(128),
  z.json(),
).superRefine((value, context) => {
  if (Object.keys(value).length > 128) {
    context.addIssue({ code: "custom", message: "Too many reusable parameters" });
  }
  if (containsResourceReference(value)) {
    context.addIssue({
      code: "custom",
      message: "Reusable parameters cannot contain task resource references",
    });
  }
});

function containsResourceReference(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (resourceRefSchema.safeParse(current).success) return true;
    if (Array.isArray(current)) {
      pending.push(...current);
    } else if (current !== null && typeof current === "object") {
      pending.push(...Object.values(current));
    }
  }
  return false;
}

const speechConfigurationSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("direct"),
    selection: directSelectionSchema,
    speed: z.number().finite().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
  z.object({
    mode: z.literal("workflow"),
    selection: workflowSelectionSchema,
    speed: z.number().finite().min(0.5).max(2),
    voice_id: z.string().min(1).max(256),
  }).strict(),
]);

const promptWordFields = {
  max_prompt_words: z.number().int().safe().min(0).max(10_000),
  min_prompt_words: z.number().int().safe().min(0).max(10_000),
} as const;

const visualConfigurationSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("none"),
    ...promptWordFields,
  }).strict(),
  z.object({
    mode: z.literal("provider"),
    selection: capabilitySelectionSchema,
    ...promptWordFields,
  }).strict(),
]).superRefine((visual, context) => {
  if (visual.min_prompt_words > visual.max_prompt_words) {
    context.addIssue({
      code: "custom",
      message: "Minimum prompt words cannot exceed maximum prompt words",
      path: ["min_prompt_words"],
    });
  }
});

const capabilityUseSchema = z.object({
  parameters: safeParameterRecordSchema,
  selection: capabilitySelectionSchema,
}).strict();

const taskCreationCapabilityDefaultSchema = z.object({
  parameters: safeParameterRecordSchema.optional(),
  selection: capabilitySelectionSchema,
}).strict();

const taskCreationCapabilityDefaultsSchema = z.object({
  analysis: taskCreationCapabilityDefaultSchema.optional(),
  animation: taskCreationCapabilityDefaultSchema.optional(),
  presenter: taskCreationCapabilityDefaultSchema.optional(),
  speech: taskCreationCapabilityDefaultSchema.optional(),
  text: taskCreationCapabilityDefaultSchema.optional(),
  video: taskCreationCapabilityDefaultSchema.optional(),
  visual: taskCreationCapabilityDefaultSchema.optional(),
}).strict();

const taskCreationRenderStyleDefaultSchema = z.object({
  parameters: safeParameterRecordSchema,
  template: templateBundleRefSchema,
}).strict();

export const taskCreationDefaultsSchema = z.object({
  capability_defaults: taskCreationCapabilityDefaultsSchema,
  draft: manualTaskCreationDraftSchema,
  render_style: taskCreationRenderStyleDefaultSchema.optional(),
  schema_version: z.literal(1),
  voice_id: z.string().min(1).max(256).optional(),
}).strict();

const scriptConfigurationSchema = z.object({
  kind: z.literal("script"),
  speech: speechConfigurationSchema.nullable(),
  template: templateBundleRefSchema.optional(),
  template_params: safeParameterRecordSchema,
  text_selection: directSelectionSchema,
  visual: visualConfigurationSchema,
}).strict();

const assetsConfigurationSchema = z.object({
  analysis_selection: directSelectionSchema,
  animation: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("none") }).strict(),
    z.object({
      mode: z.literal("provider"),
      parameters: safeParameterRecordSchema,
      selection: capabilitySelectionSchema,
    }).strict(),
  ]),
  kind: z.literal("assets"),
  speech: speechConfigurationSchema.nullable(),
  template: templateBundleRefSchema,
  template_params: safeParameterRecordSchema,
  text_selection: directSelectionSchema,
}).strict();

const avatarConfigurationSchema = z.object({
  kind: z.literal("avatar"),
  presenter: capabilityUseSchema.optional(),
  speech: speechConfigurationSchema,
  text_selection: directSelectionSchema,
  video: capabilityUseSchema,
}).strict();

const motionConfigurationSchema = z.object({
  kind: z.literal("motion"),
  parameters: safeParameterRecordSchema,
  selection: capabilitySelectionSchema,
}).strict();

const transferConfigurationSchema = z.object({
  kind: z.literal("transfer"),
  parameters: safeParameterRecordSchema,
  selection: capabilitySelectionSchema,
}).strict();

export const taskCreationConfigurationSchema = z.discriminatedUnion("kind", [
  scriptConfigurationSchema,
  assetsConfigurationSchema,
  avatarConfigurationSchema,
  motionConfigurationSchema,
  transferConfigurationSchema,
]);

export const taskCreationWarningSchema = z.enum([
  "assets_omitted",
  "bgm_resource_omitted",
  "character_resource_omitted",
  "images_omitted",
  "product_resource_omitted",
  "reference_audio_omitted",
  "reference_video_omitted",
  "stale_capability_omitted",
]);

export const taskCreationPresetSchema = z.object({
  configuration: taskCreationConfigurationSchema,
  draft: taskCreationDraftSchema,
  kind: z.enum(["script", "assets", "avatar", "motion", "transfer"]),
  project_id: projectIdSchema.optional(),
  schema_version: z.literal(1),
  source_task_id: taskIdSchema,
  source_display_title: taskDisplayTitleSchema,
  warnings: z.array(taskCreationWarningSchema).max(8),
}).strict().superRefine((preset, context) => {
  if (preset.kind !== preset.draft.kind) {
    context.addIssue({
      code: "custom",
      message: "Creation preset and draft kinds must match",
      path: ["draft", "kind"],
    });
  }
  if (preset.kind !== preset.configuration.kind) {
    context.addIssue({
      code: "custom",
      message: "Creation preset and configuration kinds must match",
      path: ["configuration", "kind"],
    });
  }
});

export type TaskCreationConfigurationV1 = z.infer<
  typeof taskCreationConfigurationSchema
>;
export type TaskCreationDefaultsV1 = z.infer<typeof taskCreationDefaultsSchema>;
export type TaskCreationPresetV1 = z.infer<typeof taskCreationPresetSchema>;
export type TaskCreationWarning = z.infer<typeof taskCreationWarningSchema>;
