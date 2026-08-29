import { z } from "zod";

import {
  providerAliasSchema,
  providerCapabilitySchema,
  providerExecutionLimitsSchema,
  providerManagedToolsSchema,
  providerProfileConfigSchema,
  providerProfileIdSchema,
  providerTemplateIdSchema,
  workflowIdSchema,
  type ProviderAlias,
  type ProviderCapability,
  type ProviderManagedTools,
  type ProviderProfileId,
  type ProviderTemplateId,
  type StrictJsonRecord,
} from "@onepix/model-ports";

const modelIdSchema = z.string().min(1).max(128);

export const providerEditableEndpointSchema = z.object({
  origin: z.string().min(1).max(2_048).optional(),
  progress: z.enum(["http", "websocket"]).optional(),
}).strict().superRefine((value, context) => {
  if (value.origin === undefined && value.progress === undefined) {
    context.addIssue({
      code: "custom",
      message: "At least one editable endpoint field is required",
    });
  }
});

export type ProviderEditableEndpoint = z.infer<
  typeof providerEditableEndpointSchema
>;

export const providerEditableLimitsSchema = z.object(providerExecutionLimitsSchema.shape)
  .partial()
  .strict()
  .refine((limits) => Object.keys(limits).length > 0, {
    message: "At least one editable provider limit is required",
  });
export type ProviderEditableLimits = z.infer<typeof providerEditableLimitsSchema>;

export interface ProviderProfileCreateCommand {
  readonly alias?: ProviderAlias | undefined;
  readonly config?: StrictJsonRecord | undefined;
  readonly endpoint?: ProviderEditableEndpoint | undefined;
  readonly limits?: ProviderEditableLimits | undefined;
  readonly model_ids?: readonly string[] | undefined;
  readonly template_id: ProviderTemplateId;
}

export const providerProfileCreateCommandSchema: z.ZodType<
  ProviderProfileCreateCommand
> = z.object({
  alias: providerAliasSchema.optional(),
  config: providerProfileConfigSchema.optional(),
  endpoint: providerEditableEndpointSchema.optional(),
  limits: providerEditableLimitsSchema.optional(),
  model_ids: z.array(modelIdSchema).min(1).max(64).optional(),
  template_id: providerTemplateIdSchema,
}).strict();

export interface ProviderProfileUpdateCommand {
  readonly alias?: ProviderAlias | undefined;
  readonly config?: StrictJsonRecord | undefined;
  readonly enabled?: boolean | undefined;
  readonly endpoint?: ProviderEditableEndpoint | undefined;
  readonly limits?: ProviderEditableLimits | undefined;
  readonly model_ids?: readonly string[] | undefined;
  readonly profile_id: ProviderProfileId;
}

export const providerProfileUpdateCommandSchema: z.ZodType<
  ProviderProfileUpdateCommand
> = z.object({
  alias: providerAliasSchema.optional(),
  config: providerProfileConfigSchema.optional(),
  enabled: z.boolean().optional(),
  endpoint: providerEditableEndpointSchema.optional(),
  limits: providerEditableLimitsSchema.optional(),
  model_ids: z.array(modelIdSchema).min(1).max(64).optional(),
  profile_id: providerProfileIdSchema,
}).strict();

export interface ProviderDefaultSetCommand {
  readonly capability: ProviderCapability;
  readonly model_id: string;
  readonly profile_id: ProviderProfileId;
  readonly workflow_id?: string | undefined;
}

export const providerDefaultSetCommandSchema: z.ZodType<
  ProviderDefaultSetCommand
> = z.object({
  capability: providerCapabilitySchema,
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
  workflow_id: workflowIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if ((value.capability === "workflow") !== (value.workflow_id !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "Workflow defaults require exactly one workflow identity",
      path: ["workflow_id"],
    });
  }
});

export interface ProviderAgentDefaultSetCommand {
  readonly managed_tools?: ProviderManagedTools | undefined;
  readonly model_id: string;
  readonly profile_id: ProviderProfileId;
}

export const providerAgentDefaultSetCommandSchema: z.ZodType<
  ProviderAgentDefaultSetCommand
> = z.object({
  managed_tools: providerManagedToolsSchema.optional(),
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
}).strict();

export interface ProviderProfileRemoveCommand {
  readonly profile_id: ProviderProfileId;
}

export const providerProfileRemoveCommandSchema: z.ZodType<
  ProviderProfileRemoveCommand
> = z.object({
  profile_id: providerProfileIdSchema,
}).strict();

export interface ProviderProfileMutationResult {
  readonly alias: ProviderAlias;
  readonly enabled: boolean;
  readonly profile_id: ProviderProfileId;
}

export interface ProviderProfileRemovedResult {
  readonly profile_id: ProviderProfileId;
}

export interface ProviderDefaultSetResult extends ProviderDefaultSetCommand {
  readonly provider_id: string;
}

export interface ProviderAgentDefaultSetResult extends ProviderAgentDefaultSetCommand {
  readonly provider_id: string;
}

export class ProviderProfileMutationError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Provider profile mutation failed");
    this.code = code;
    this.name = "ProviderProfileMutationError";
  }
}
