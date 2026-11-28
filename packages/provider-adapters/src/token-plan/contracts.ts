import { z } from "zod";

import {
  modelIdSchema,
  modelModalitySchema,
  providerBasePathSchema,
  providerCapabilitySchema,
  type ModelModality,
  type ProviderCapability,
} from "@onepix/model-ports";

export const tokenPlanProtocolSchema = z.enum([
  "chat-completions",
  "responses",
  "dashscope-multimodal-generation",
  "dashscope-video-generation",
  "dashscope-speech-synthesizer",
]);
export type TokenPlanProtocol = z.infer<typeof tokenPlanProtocolSchema>;

export const tokenPlanHarnessToolSchema = z.enum([
  "code_interpreter",
  "image_search",
  "web_extractor",
  "web_search",
  "web_search_image",
]);
export type TokenPlanHarnessTool = z.infer<typeof tokenPlanHarnessToolSchema>;

const tokenPlanModelEvidenceSchema = z.object({
  capabilities: z.array(providerCapabilitySchema).min(1),
  harness_tools: z.array(tokenPlanHarnessToolSchema),
  input_modalities: z.array(modelModalitySchema).min(1),
  model_id: modelIdSchema,
  output_modalities: z.array(modelModalitySchema).min(1),
  protocols: z.array(tokenPlanProtocolSchema).min(1),
}).strict().superRefine((model, context) => {
  for (const [field, values] of [
    ["capabilities", model.capabilities],
    ["harness_tools", model.harness_tools],
    ["input_modalities", model.input_modalities],
    ["output_modalities", model.output_modalities],
    ["protocols", model.protocols],
  ] as const) {
    if (new Set(values).size !== values.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Token Plan ${field} must be unique`,
        path: [field],
      });
    }
  }
  if (model.harness_tools.length > 0 && !model.protocols.includes("responses")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Token Plan Harness tools require Responses API",
      path: ["harness_tools"],
    });
  }
});

export const tokenPlanPersonalCatalogSchema = z.object({
  catalog_date: z.literal("2026-08-23"),
  models: z.array(tokenPlanModelEvidenceSchema).min(1),
  origin: z.literal("https://token-plan.cn-beijing.maas.aliyuncs.com"),
  schema_version: z.literal(1),
  sources: z.array(z.string().url().refine((value) =>
    value.startsWith("https://help.aliyun.com/zh/model-studio/")
  )).min(1),
}).strict().superRefine((catalog, context) => {
  const modelIds = catalog.models.map(({ model_id }) => model_id);
  if (new Set(modelIds).size !== modelIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Token Plan model IDs must be unique",
      path: ["models"],
    });
  }
});
export type TokenPlanPersonalCatalog = z.infer<
  typeof tokenPlanPersonalCatalogSchema
>;

export interface TokenPlanModelBinding {
  readonly base_path: string;
  readonly capabilities: readonly ProviderCapability[];
  readonly chat_path: "/chat/completions" | null;
  readonly harness_tools: readonly TokenPlanHarnessTool[];
  readonly input_modalities: readonly ModelModality[];
  readonly json_vision_enable_thinking?: false;
  readonly model_id: string;
  readonly output_modalities: readonly ModelModality[];
  readonly protocols: readonly TokenPlanProtocol[];
}

export const tokenPlanModelBindingSchema: z.ZodType<TokenPlanModelBinding> =
  z.object({
    base_path: providerBasePathSchema,
    capabilities: z.array(providerCapabilitySchema).min(1),
    chat_path: z.literal("/chat/completions").nullable(),
    harness_tools: z.array(tokenPlanHarnessToolSchema),
    input_modalities: z.array(modelModalitySchema).min(1),
    json_vision_enable_thinking: z.literal(false).optional(),
    model_id: modelIdSchema,
    output_modalities: z.array(modelModalitySchema).min(1),
    protocols: z.array(tokenPlanProtocolSchema).min(1),
  }).strict().superRefine((binding, context) => {
    const chat = binding.protocols.includes("chat-completions");
    if (chat !== (binding.chat_path === "/chat/completions")) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Token Plan Chat path must match its protocol",
        path: ["chat_path"],
      });
    }
    if (
      binding.harness_tools.length > 0 &&
      !binding.protocols.includes("responses")
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Token Plan Harness tools require Responses API",
        path: ["harness_tools"],
      });
    }
  }).transform((binding) => deepFreeze(binding)) as z.ZodType<TokenPlanModelBinding>;

function deepFreeze<Value>(value: Value): Value {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}
