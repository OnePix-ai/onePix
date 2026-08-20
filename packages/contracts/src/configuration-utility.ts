import {
  projectIdSchema,
  renderStyleCreateInputSchema,
  renderStyleRecordSchema,
  renderStyleRemoveInputSchema,
  renderStyleUpdateInputSchema,
  taskTemplateCreateInputSchema,
  taskTemplateRecordSchema,
  taskTemplateRemoveInputSchema,
  taskTemplateUpdateInputSchema,
} from "@onepix/domain";
import { z } from "zod";

import { renderStyleCatalogSchema } from "./ipc.js";

export const configurationUtilityRequestIdSchema = z.string().regex(
  /^configuration_request_[a-z0-9]{26}$/u,
);

export const configurationUtilityOperationSchema = z.enum([
  "task-template.list",
  "task-template.create",
  "task-template.update",
  "task-template.remove",
  "render-style.list",
  "render-style.create",
  "render-style.update",
  "render-style.remove",
]);

export const configurationUtilityErrorCodeSchema = z.enum([
  "CONFIGURATION_INPUT_INVALID",
  "CONFIGURATION_STORAGE_UNAVAILABLE",
  "RENDER_STYLE_BASE_NOT_FOUND",
  "RENDER_STYLE_CONFLICT",
  "RENDER_STYLE_NAME_CONFLICT",
  "RENDER_STYLE_NOT_FOUND",
  "RENDER_STYLE_STORAGE_UNAVAILABLE",
  "TASK_CANCELLED",
  "TASK_INTERRUPTED",
  "TASK_TEMPLATE_CONFLICT",
  "TASK_TEMPLATE_NAME_CONFLICT",
  "TASK_TEMPLATE_NOT_FOUND",
  "TASK_TEMPLATE_PROJECT_NOT_FOUND",
  "TASK_TEMPLATE_STORAGE_UNAVAILABLE",
]);

export const configurationUtilityErrorSchema = z.object({
  code: configurationUtilityErrorCodeSchema,
  retryable: z.boolean(),
}).strict();

const envelope = {
  request_id: configurationUtilityRequestIdSchema,
  schema_version: z.literal(1),
  timestamp: z.iso.datetime({ offset: true }),
};

export const configurationUtilityCommandSchema = z.discriminatedUnion("type", [
  z.object({
    ...envelope,
    project_id: projectIdSchema.optional(),
    type: z.literal("configuration.task-template.list"),
  }).strict(),
  z.object({
    ...envelope,
    input: taskTemplateCreateInputSchema,
    type: z.literal("configuration.task-template.create"),
  }).strict(),
  z.object({
    ...envelope,
    input: taskTemplateUpdateInputSchema,
    type: z.literal("configuration.task-template.update"),
  }).strict(),
  z.object({
    ...envelope,
    input: taskTemplateRemoveInputSchema,
    type: z.literal("configuration.task-template.remove"),
  }).strict(),
  z.object({
    ...envelope,
    type: z.literal("configuration.render-style.list"),
  }).strict(),
  z.object({
    ...envelope,
    input: renderStyleCreateInputSchema,
    type: z.literal("configuration.render-style.create"),
  }).strict(),
  z.object({
    ...envelope,
    input: renderStyleUpdateInputSchema,
    type: z.literal("configuration.render-style.update"),
  }).strict(),
  z.object({
    ...envelope,
    input: renderStyleRemoveInputSchema,
    type: z.literal("configuration.render-style.remove"),
  }).strict(),
]);

const removedSchema = z.object({ removed: z.literal(true) }).strict();

export const configurationUtilityEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...envelope,
    templates: z.array(taskTemplateRecordSchema).max(500),
    type: z.literal("configuration.task-template.listed"),
  }).strict(),
  z.object({
    ...envelope,
    record: taskTemplateRecordSchema,
    type: z.literal("configuration.task-template.created"),
  }).strict(),
  z.object({
    ...envelope,
    record: taskTemplateRecordSchema,
    type: z.literal("configuration.task-template.updated"),
  }).strict(),
  z.object({
    ...envelope,
    result: removedSchema,
    type: z.literal("configuration.task-template.removed"),
  }).strict(),
  z.object({
    ...envelope,
    styles: renderStyleCatalogSchema,
    type: z.literal("configuration.render-style.listed"),
  }).strict(),
  z.object({
    ...envelope,
    record: renderStyleRecordSchema,
    type: z.literal("configuration.render-style.created"),
  }).strict(),
  z.object({
    ...envelope,
    record: renderStyleRecordSchema,
    type: z.literal("configuration.render-style.updated"),
  }).strict(),
  z.object({
    ...envelope,
    result: removedSchema,
    type: z.literal("configuration.render-style.removed"),
  }).strict(),
  z.object({
    ...envelope,
    error: configurationUtilityErrorSchema,
    operation: configurationUtilityOperationSchema,
    type: z.literal("configuration.failed"),
  }).strict(),
]);

export type ConfigurationUtilityCommand = z.infer<
  typeof configurationUtilityCommandSchema
>;
export type ConfigurationUtilityErrorV1 = z.infer<
  typeof configurationUtilityErrorSchema
>;
export type ConfigurationUtilityEvent = z.infer<
  typeof configurationUtilityEventSchema
>;
export type ConfigurationUtilityOperation = z.infer<
  typeof configurationUtilityOperationSchema
>;
