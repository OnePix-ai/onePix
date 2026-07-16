import { z } from "zod";
import { pipelineRequestSchema, taskIdSchema } from "@onepix/domain";

import { progressEventSchema } from "./progress-event.js";

export { taskIdSchema } from "@onepix/domain";

export const ipcChannels = {
  dialogSelectFiles: "dialog:select-files",
  healthGet: "health:get",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  taskCancel: "task:cancel",
  taskResume: "task:resume",
  taskStart: "task:start",
  taskSubscribe: "task:subscribe",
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
    schema_version: z.literal(1),
    input: pipelineRequestSchema,
  })
  .strict();
const taskEventSchema = z
  .object({
    event: progressEventSchema,
    task_id: taskIdSchema,
  })
  .strict();

const responseSchema = <Value extends z.ZodType>(value: Value) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }).strict(),
    z.object({ error: ipcErrorSchema, ok: z.literal(false) }).strict(),
  ]);

export const ipcContract = {
  [ipcChannels.dialogSelectFiles]: {
    request: emptyRequestSchema,
    response: responseSchema(z.object({ paths: z.array(z.string()) }).strict()),
  },
  [ipcChannels.healthGet]: {
    request: emptyRequestSchema,
    response: responseSchema(emptyValueSchema),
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
} as const;

export type IpcRequest<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["request"]
>;
export type IpcResponse<C extends IpcChannel> = z.infer<
  (typeof ipcContract)[C]["response"]
>;
