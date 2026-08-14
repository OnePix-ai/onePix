import { z } from "zod";

import { adapterIdentitySchema, type AdapterIdentity } from "../generation/common.js";
import {
  modelDescriptorSchema,
  providerCapabilitySchema,
  providerIdSchema,
  type ModelDescriptor,
  type ProviderCapability,
} from "./descriptor.js";
import {
  providerCredentialKindSchema,
  type ProviderCredentialKind,
} from "./credential.js";
import {
  providerEndpointSchema,
  providerExecutionLimitsSchema,
  type ProviderEndpoint,
  type ProviderExecutionLimits,
} from "./snapshot.js";

export const providerTemplateIdSchema = z.string()
  .regex(/^[a-z][a-z0-9.-]{0,63}$/u);
export type ProviderTemplateId = z.infer<typeof providerTemplateIdSchema>;

export const providerAliasSchema = z.string().transform((value, context) => {
  const alias = value.trim().replace(/[\p{White_Space}]+/gu, " ");
  if ([...alias].length < 1 || [...alias].length > 64 || /[\p{Cc}\p{Cf}]/gu.test(alias)) {
    context.addIssue({ code: "custom", message: "Provider alias is invalid" });
    return z.NEVER;
  }
  return alias;
});
export type ProviderAlias = z.infer<typeof providerAliasSchema>;

export function normalizeProviderAlias(value: string): string {
  return providerAliasSchema.parse(value).normalize("NFKC").toLowerCase();
}

export const providerEditableFieldNameSchema = z.string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/u);
export type ProviderEditableFieldName = z.infer<typeof providerEditableFieldNameSchema>;

const editableFieldBaseSchema = z.object({
  name: providerEditableFieldNameSchema,
}).strict();

const integerEditableFieldSchema = editableFieldBaseSchema.extend({
  default: z.number().int().safe().optional(),
  kind: z.literal("integer"),
  maximum: z.number().int().safe().optional(),
  minimum: z.number().int().safe().optional(),
}).strict().superRefine((value, context) => {
  if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable integer maximum must not be less than minimum",
      path: ["maximum"],
    });
  }
  if (value.default !== undefined && value.minimum !== undefined && value.default < value.minimum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable integer default must not be less than minimum",
      path: ["default"],
    });
  }
  if (value.default !== undefined && value.maximum !== undefined && value.default > value.maximum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable integer default must not exceed maximum",
      path: ["default"],
    });
  }
});

const singleLineEditableFieldSchema = editableFieldBaseSchema.extend({
  default: z.string().optional(),
  kind: z.literal("single-line"),
  maximum: z.number().int().safe().positive().optional(),
  minimum: z.number().int().safe().nonnegative().optional(),
}).strict().superRefine((value, context) => {
  if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable single-line maximum must not be less than minimum",
      path: ["maximum"],
    });
  }
  if (value.default !== undefined && /[\r\n\p{Cc}\p{Cf}]/u.test(value.default)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable single-line default is invalid",
      path: ["default"],
    });
  }
  if (value.default !== undefined && value.minimum !== undefined && [...value.default].length < value.minimum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable single-line default must not be shorter than minimum",
      path: ["default"],
    });
  }
  if (value.default !== undefined && value.maximum !== undefined && [...value.default].length > value.maximum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable single-line default must not exceed maximum",
      path: ["default"],
    });
  }
});

const enumEditableFieldSchema = editableFieldBaseSchema.extend({
  default: z.string().optional(),
  kind: z.literal("enum"),
  options: z.array(z.string().min(1).max(128)).min(1),
}).strict().superRefine((value, context) => {
  if (new Set(value.options).size !== value.options.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable enum options must be unique",
      path: ["options"],
    });
  }
  if (value.default !== undefined && !value.options.includes(value.default)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable enum default must be an option",
      path: ["default"],
    });
  }
});

export const providerEditableFieldSchema = z.discriminatedUnion("kind", [
  editableFieldBaseSchema.extend({ kind: z.literal("origin") }).strict(),
  editableFieldBaseSchema.extend({ kind: z.literal("model-id") }).strict(),
  editableFieldBaseSchema.extend({
    default: z.boolean().optional(),
    kind: z.literal("boolean"),
  }).strict(),
  integerEditableFieldSchema,
  singleLineEditableFieldSchema,
  enumEditableFieldSchema,
]);
export type ProviderEditableField = z.infer<typeof providerEditableFieldSchema>;

function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.hostname.includes("*") &&
      value === url.origin;
  } catch {
    return false;
  }
}

const exactHttpsOriginSchema = z.string().refine(
  isExactHttpsOrigin,
  "Expected an exact HTTPS origin",
);

export interface ProviderTemplateProfileDefaults {
  readonly adapter: AdapterIdentity;
  readonly credential_kind: ProviderCredentialKind;
  readonly enabled: boolean;
  readonly endpoint: ProviderEndpoint;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly result_origins: readonly string[];
}

export const providerTemplateProfileDefaultsSchema = z.object({
  adapter: adapterIdentitySchema,
  credential_kind: providerCredentialKindSchema,
  enabled: z.boolean(),
  endpoint: providerEndpointSchema,
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  result_origins: z.array(exactHttpsOriginSchema).max(8),
}).strict().superRefine((value, context) => {
  if (new Set(value.result_origins).size !== value.result_origins.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Template result origins must be unique",
      path: ["result_origins"],
    });
  }
  if (!value.result_origins.every((origin, index) => index === 0 || value.result_origins[index - 1]! < origin)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Template result origins must be sorted",
      path: ["result_origins"],
    });
  }
  if (value.endpoint.kind === "https" && value.credential_kind === "none") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "HTTPS provider templates require a credential kind",
      path: ["credential_kind"],
    });
  }
  if (value.endpoint.kind !== "https" && value.credential_kind !== "none") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Credential-free provider templates must declare no credential kind",
      path: ["credential_kind"],
    });
  }
  if (value.endpoint.kind !== "https" && value.result_origins.length !== 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Credential-free provider templates reject result origins",
      path: ["result_origins"],
    });
  }
});

function deepFreeze<Value>(value: Value): Value {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

const providerTemplateObjectSchema = z.object({
  capabilities: z.array(providerCapabilitySchema).min(1),
  display_name: z.string().min(1).max(128),
  editable_fields: z.array(providerEditableFieldSchema),
  profile_defaults: providerTemplateProfileDefaultsSchema,
  provider_id: providerIdSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (new Set(value.capabilities).size !== value.capabilities.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider template capabilities must be unique",
      path: ["capabilities"],
    });
  }
  const fieldNames = value.editable_fields.map((field) => field.name);
  if (new Set(fieldNames).size !== fieldNames.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider template editable field names must be unique",
      path: ["editable_fields"],
    });
  }
  for (const [index, model] of value.profile_defaults.models.entries()) {
    if (model.provider_id !== value.provider_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Template model provider ID must match its provider",
        path: ["profile_defaults", "models", index, "provider_id"],
      });
    }
    if (model.adapter.id !== value.profile_defaults.adapter.id ||
      model.adapter.version !== value.profile_defaults.adapter.version) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Template model adapter must match its profile defaults",
        path: ["profile_defaults", "models", index, "adapter"],
      });
    }
    if (!model.capabilities.every((capability) => value.capabilities.includes(capability))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Template model capabilities must be declared by its template",
        path: ["profile_defaults", "models", index, "capabilities"],
      });
    }
  }
});

export interface ProviderTemplate {
  readonly capabilities: readonly ProviderCapability[];
  readonly display_name: string;
  readonly editable_fields: readonly ProviderEditableField[];
  readonly profile_defaults: ProviderTemplateProfileDefaults;
  readonly provider_id: string;
  readonly template_id: ProviderTemplateId;
  readonly template_version: number;
}

export const providerTemplateSchema = providerTemplateObjectSchema.transform(deepFreeze);
