import { z } from "zod";
import {
  pipelineRequestSchema,
  previewRefSchema,
  resourceRefSchema,
  taskIdSchema,
  templateBundleRefSchema,
} from "@onepix/domain";
import { renderCanvasSchema } from "@onepix/media";

import { taskActivitySchema } from "./task-activity.js";

export { taskIdSchema } from "@onepix/domain";

export const ipcChannels = {
  healthGet: "health:get",
  resourceSelect: "resource:select",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  taskCancel: "task:cancel",
  taskPrepare: "task:prepare",
  taskResume: "task:resume",
  taskStart: "task:start",
  taskSubscribe: "task:subscribe",
  templateList: "template:list",
  templatePreview: "template:preview",
} as const;

export type IpcChannel = (typeof ipcChannels)[keyof typeof ipcChannels];

export const ipcErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();

const emptyRequestSchema = z.object({}).strict();
const emptyValueSchema = z.object({}).strict();
const taskRequestSchema = z.object({ task_id: taskIdSchema }).strict();
const taskValueSchema = z.object({ task_id: taskIdSchema }).strict();
const settingsSchema = z.record(z.string(), z.json());
const settingsRequestSchema = z.object({ settings: settingsSchema }).strict();
const settingsValueSchema = z.object({ settings: settingsSchema }).strict();
const taskStartRequestSchema = z
  .object({
    input: pipelineRequestSchema,
    task_id: taskIdSchema,
  })
  .strict();
const resourceSelectRequestSchema = z
  .object({ kind: z.literal("audio"), task_id: taskIdSchema })
  .strict();
const resourceSelectValueSchema = z.union([
  emptyValueSchema,
  z.object({
    display_name: z.string().min(1).max(255),
    resource: resourceRefSchema,
  }).strict(),
]);
const taskEventSchema = z
  .object({
    event: taskActivitySchema,
    task_id: taskIdSchema,
  })
  .strict();
const templateParameterScalarSchema = z.union([
  z.boolean(),
  z.number().finite(),
  z.string(),
]);
const stringParameterSchema = z
  .object({
    default: z.string().optional(),
    enum: z.array(z.string()).nonempty().optional(),
    type: z.literal("string"),
  })
  .strict();
const booleanParameterSchema = z
  .object({
    default: z.boolean().optional(),
    enum: z.array(z.boolean()).nonempty().optional(),
    type: z.literal("boolean"),
  })
  .strict();
const numericParameterFields = {
  maximum: z.number().finite().optional(),
  minimum: z.number().finite().optional(),
};
const numberParameterSchema = z
  .object({
    default: z.number().finite().optional(),
    enum: z.array(z.number().finite()).nonempty().optional(),
    ...numericParameterFields,
    type: z.literal("number"),
  })
  .strict();
const integerParameterSchema = z
  .object({
    default: z.number().int().optional(),
    enum: z.array(z.number().int()).nonempty().optional(),
    ...numericParameterFields,
    type: z.literal("integer"),
  })
  .strict();

export const templateParameterSummarySchema = z
  .discriminatedUnion("type", [
    booleanParameterSchema,
    integerParameterSchema,
    numberParameterSchema,
    stringParameterSchema,
  ])
  .superRefine((schema, context) => {
    if (
      "minimum" in schema &&
      schema.minimum !== undefined &&
      schema.maximum !== undefined &&
      schema.minimum > schema.maximum
    ) {
      context.addIssue({
        code: "custom",
        message: "minimum must not exceed maximum",
        path: ["minimum"],
      });
    }
    if (
      schema.default !== undefined &&
      schema.enum !== undefined &&
      !schema.enum.some((candidate) => Object.is(candidate, schema.default))
    ) {
      context.addIssue({
        code: "custom",
        message: "default must be an enum value",
        path: ["default"],
      });
    }
    if ("minimum" in schema) {
      const candidates = [
        ...(schema.default === undefined
          ? []
          : [{ path: ["default"], value: schema.default }]),
        ...(schema.enum ?? []).map((value, index) => ({
          path: ["enum", index],
          value,
        })),
      ];
      for (const candidate of candidates) {
        if (
          (schema.minimum !== undefined && candidate.value < schema.minimum) ||
          (schema.maximum !== undefined && candidate.value > schema.maximum)
        ) {
          context.addIssue({
            code: "custom",
            message: "numeric value must respect minimum and maximum",
            path: candidate.path,
          });
        }
      }
    }
    if (
      schema.type === "integer" &&
      Math.ceil(schema.minimum ?? Number.NEGATIVE_INFINITY) >
        Math.floor(schema.maximum ?? Number.POSITIVE_INFINITY)
    ) {
      context.addIssue({
        code: "custom",
        message: "integer bounds must contain at least one value",
        path: ["minimum"],
      });
    }
  });

export const templateSummarySchema = z
  .object({
    agentMetadata: z
      .object({
        compatibleInputs: z.array(z.enum(["image", "video"])),
        summary: z.string().min(1),
        tags: z.array(z.string().min(1)),
        visualTraits: z.array(z.string().min(1)),
      })
      .strict(),
    canvas: renderCanvasSchema.safeExtend({ dpr: z.literal(1) }),
    category: z.enum(["static", "image", "video"]),
    ...templateBundleRefSchema.shape,
    displayName: z.string().min(1),
    hidden: z.boolean(),
    parameters: z.record(z.string().min(1), templateParameterSummarySchema),
  })
  .strict();

const templateBundleIdentityIpcSchema = z
  .object({ ...templateBundleRefSchema.shape })
  .strict();

export const templatePreviewRequestSchema = z
  .object({
    bundle: templateBundleIdentityIpcSchema,
    parameters: z.record(z.string(), templateParameterScalarSchema),
    resources: z.record(z.string(), resourceRefSchema),
  })
  .strict();

const responseSchema = <Value extends z.ZodType>(value: Value) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }).strict(),
    z.object({ error: ipcErrorSchema, ok: z.literal(false) }).strict(),
  ]);

export const ipcContract = {
  [ipcChannels.healthGet]: {
    request: emptyRequestSchema,
    response: responseSchema(emptyValueSchema),
  },
  [ipcChannels.resourceSelect]: {
    request: resourceSelectRequestSchema,
    response: responseSchema(resourceSelectValueSchema),
  },
  [ipcChannels.settingsGet]: {
    request: emptyRequestSchema,
    response: responseSchema(settingsValueSchema),
  },
  [ipcChannels.settingsUpdate]: {
    request: settingsRequestSchema,
    response: responseSchema(settingsValueSchema),
  },
  [ipcChannels.taskCancel]: {
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskPrepare]: {
    request: emptyRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskResume]: {
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskStart]: {
    request: taskStartRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.taskSubscribe]: {
    event: taskEventSchema,
    request: taskRequestSchema,
    response: responseSchema(taskValueSchema),
  },
  [ipcChannels.templateList]: {
    request: emptyRequestSchema,
    response: responseSchema(
      z.object({ templates: z.array(templateSummarySchema) }).strict(),
    ),
  },
  [ipcChannels.templatePreview]: {
    request: templatePreviewRequestSchema,
    response: responseSchema(z.object({ preview: previewRefSchema }).strict()),
  },
} as const;

export type IpcRequest<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["request"]
>;
export type IpcResponse<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["response"]
>;
export type TemplateParameterSummary = z.infer<
  typeof templateParameterSummarySchema
>;
export type TemplateSummary = z.infer<typeof templateSummarySchema>;
