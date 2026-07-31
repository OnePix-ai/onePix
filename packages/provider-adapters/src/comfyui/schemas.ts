import { z } from "zod";

import { parseBoundedProviderJson } from "../openai-compatible/schemas.js";

export const MAX_COMFYUI_EVENTS = 4_096;
export const MAX_COMFYUI_OUTPUTS = 64;
export const MAX_COMFYUI_QUEUE_ITEMS = 1_024;

export const comfyUiPromptIdSchema = z.string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9._-]+$/u);

export const comfyUiClientIdSchema = z.string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9._-]+$/u);

const fileNameSchema = z.string().min(1).max(255).refine(
  (value) => value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\") && !value.includes("\0"),
  "ComfyUI output filename is invalid",
);

const subfolderSchema = z.string().max(1_024).refine((value) => {
  if (value === "") return true;
  if (value.startsWith("/") || value.startsWith("\\") || value.includes("\\") || value.includes("\0")) return false;
  return value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}, "ComfyUI output subfolder is invalid");

export const comfyUiOutputFileSchema = z.object({
  filename: fileNameSchema,
  subfolder: subfolderSchema,
  type: z.enum(["output", "temp"]),
}).strict();

export type ComfyUiOutputFile = z.infer<typeof comfyUiOutputFileSchema>;

export const comfyUiUploadResponseSchema = z.object({
  name: fileNameSchema,
  subfolder: subfolderSchema,
  type: z.literal("input"),
}).strict();

export const comfyUiPromptResponseSchema = z.object({
  node_errors: z.record(z.string().max(128), z.unknown()).optional(),
  number: z.number().int().safe().nonnegative().optional(),
  prompt_id: comfyUiPromptIdSchema,
}).strict().superRefine((value, context) => {
  if (value.node_errors !== undefined && Object.keys(value.node_errors).length !== 0) {
    context.addIssue({ code: "custom", message: "ComfyUI prompt validation failed", path: ["node_errors"] });
  }
}).transform(({ prompt_id }) => ({ prompt_id }));

const outputGroupSchema = z.record(
  z.string().min(1).max(128),
  z.array(comfyUiOutputFileSchema).max(MAX_COMFYUI_OUTPUTS),
);

const historyRecordSchema = z.object({
  outputs: z.record(z.string().min(1).max(128), outputGroupSchema),
  prompt: z.array(z.unknown()).max(8).optional(),
  status: z.object({
    completed: z.boolean(),
    messages: z.array(z.unknown()).max(MAX_COMFYUI_EVENTS).optional(),
    status_str: z.string().min(1).max(64),
  }).strict(),
}).strict();

export interface ComfyUiHistory {
  readonly completed: boolean;
  readonly outputs: Readonly<Record<string, Readonly<Record<string, readonly ComfyUiOutputFile[]>>>>;
  readonly status: string;
}

export function parseComfyUiHistory(body: Uint8Array, promptId: string): ComfyUiHistory | undefined {
  const parsedPromptId = comfyUiPromptIdSchema.parse(promptId);
  const value = z.record(comfyUiPromptIdSchema, historyRecordSchema).parse(parseBoundedProviderJson(body));
  const keys = Object.keys(value);
  if (keys.length === 0) return undefined;
  if (keys.length !== 1 || keys[0] !== parsedPromptId) throw new TypeError("ComfyUI history correlation is invalid");
  const record = value[parsedPromptId];
  if (record === undefined) throw new TypeError("ComfyUI history correlation is invalid");
  return Object.freeze({
    completed: record.status.completed,
    outputs: freezeValue(record.outputs) as ComfyUiHistory["outputs"],
    status: record.status.status_str,
  });
}

const queueEntrySchema = z.array(z.unknown()).min(2).max(8).transform((entry, context) => {
  const promptId = comfyUiPromptIdSchema.safeParse(entry[1]);
  if (!promptId.success) {
    context.addIssue({ code: "custom", message: "ComfyUI queue prompt ID is invalid" });
    return z.NEVER;
  }
  return promptId.data;
});

const queueResponseSchema = z.object({
  queue_pending: z.array(queueEntrySchema).max(MAX_COMFYUI_QUEUE_ITEMS),
  queue_running: z.array(queueEntrySchema).max(MAX_COMFYUI_QUEUE_ITEMS),
}).strict();

export interface ComfyUiQueueState {
  readonly pending_prompt_ids: readonly string[];
  readonly running_prompt_ids: readonly string[];
}

export function parseComfyUiQueue(body: Uint8Array): ComfyUiQueueState {
  const value = queueResponseSchema.parse(parseBoundedProviderJson(body));
  const pending = Object.freeze(value.queue_pending);
  const running = Object.freeze(value.queue_running);
  if (
    new Set(pending).size !== pending.length ||
    new Set(running).size !== running.length ||
    pending.some((promptId) => running.includes(promptId))
  ) throw new TypeError("ComfyUI queue state is contradictory");
  return Object.freeze({
    pending_prompt_ids: pending,
    running_prompt_ids: running,
  });
}

const webSocketEventSchema = z.object({
  data: z.object({
    prompt_id: comfyUiPromptIdSchema,
  }),
  type: z.enum(["execution_error", "execution_interrupted", "execution_success"]),
}).strict();

export type ComfyUiTerminalEvent = z.infer<typeof webSocketEventSchema>;

export function parseComfyUiTerminalEvent(body: Uint8Array): ComfyUiTerminalEvent | undefined {
  const value = parseBoundedProviderJson(body);
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    !["execution_error", "execution_interrupted", "execution_success"].includes(String(value.type))
  ) {
    return undefined;
  }
  return webSocketEventSchema.parse(value);
}

function freezeValue(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, freezeValue(nested)])));
  }
  return value;
}
