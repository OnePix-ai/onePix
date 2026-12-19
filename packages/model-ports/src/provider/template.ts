import { z } from "zod";
import {
  providerInvocationScopeSchema,
  type ProviderInvocationScope,
} from "@onepix/domain";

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
} from "./credential-kind.js";
import {
  providerBasePathSchema,
  providerEndpointSchema,
  providerExecutionLimitsSchema,
  type ProviderEndpoint,
  type ProviderExecutionLimits,
} from "./endpoint.js";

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

const credentialBearingSegments = new Set([
  "auth",
  "authorization",
  "credential",
  "password",
  "secret",
]);
const keyPrefixSegments = new Set(["api", "private", "secret"]);

// Token names are safe only for numeric budgets; text and enum fields could carry credentials.
function hasCredentialBearingTextFieldSemantics(value: string): boolean {
  const segments = value.split("_");
  return value === "apikey" || segments.some((segment, index) =>
    credentialBearingSegments.has(segment) ||
    segment === "token" ||
    (segment === "key" && keyPrefixSegments.has(segments[index - 1] ?? ""))
  );
}

function rejectCredentialBearingTextFieldName(
  value: { readonly name: string },
  context: z.RefinementCtx,
): void {
  if (hasCredentialBearingTextFieldSemantics(value.name)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider editable field name must not identify a credential",
      path: ["name"],
    });
  }
}

function isCredentialLikeValue(value: string): boolean {
  return /^(?:sk-(?:[a-z0-9_-]{16,}|\.{3,})|AIza[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]+)$/iu.test(value) ||
    /^(?:Bearer|Basic)\s+\S+$/iu.test(value) ||
    /(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|credential|password)\s*[:=]\s*\S+/iu.test(value) ||
    /^eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]+\.[a-z0-9_-]+$/iu.test(value);
}

const safeEditableTextSchema = z.string().max(128).superRefine((value, context) => {
  if (/[\r\n\p{Cc}\p{Cf}]/u.test(value)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable text is invalid",
    });
  }
  if (isCredentialLikeValue(value)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable text must not contain a credential",
    });
  }
});

const closedResourceIdentifierNames = new Set(["account_id"]);

function isClosedResourceIdentifier(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/u.test(value);
}

interface ProviderEditableFieldBase {
  readonly name: ProviderEditableFieldName;
}

export type ProviderEditableField =
  | (ProviderEditableFieldBase & Readonly<{
      endpoint_policy?: "bailian-chat" | "bailian-media" | "https-or-loopback" | "single-label-https-suffix" | undefined;
      hostname_suffixes?: readonly string[] | undefined;
      kind: "origin";
      options?: readonly string[] | undefined;
      placeholder?: string | undefined;
    }>)
  | (ProviderEditableFieldBase & Readonly<{
      kind: "model-id";
      placeholder?: string | undefined;
    }>)
  | (ProviderEditableFieldBase & Readonly<{ default?: boolean; kind: "boolean" }>)
  | (ProviderEditableFieldBase & Readonly<{
      default?: number;
      kind: "integer";
      maximum?: number;
      minimum?: number;
    }>)
  | (ProviderEditableFieldBase & Readonly<{
      default?: string;
      kind: "single-line";
      maximum?: number;
      minimum?: number;
      placeholder?: string | undefined;
    }>)
  | (ProviderEditableFieldBase & Readonly<{
      default?: string;
      kind: "enum";
      options: readonly string[];
    }>);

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
  default: safeEditableTextSchema.optional(),
  kind: z.literal("single-line"),
  maximum: z.number().int().safe().positive().optional(),
  minimum: z.number().int().safe().nonnegative().optional(),
  placeholder: safeEditableTextSchema.optional(),
}).strict().superRefine((value, context) => {
  rejectCredentialBearingTextFieldName(value, context);
  if (
    value.placeholder !== undefined && value.default !== value.placeholder
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable placeholder must be the declared default",
      path: ["placeholder"],
    });
  }
  if (
    value.default !== undefined &&
    closedResourceIdentifierNames.has(value.name) &&
    !isClosedResourceIdentifier(value.default)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider resource identifier default is invalid",
      path: ["default"],
    });
  }
  if (value.minimum !== undefined && value.maximum !== undefined && value.minimum > value.maximum) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable single-line maximum must not be less than minimum",
      path: ["maximum"],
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
  default: safeEditableTextSchema.optional(),
  kind: z.literal("enum"),
  options: z.array(safeEditableTextSchema).min(1),
}).strict().superRefine((value, context) => {
  rejectCredentialBearingTextFieldName(value, context);
  if (value.name === "base_path") {
    for (const [index, option] of value.options.entries()) {
      const parsed = providerBasePathSchema.safeParse(option);
      if (!parsed.success || parsed.data !== option) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Provider base path option must be canonical",
          path: ["options", index],
        });
      }
    }
  } else if (value.options.some((option) => option.length === 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Editable enum options must not be empty",
      path: ["options"],
    });
  }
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

const hostnameSuffixSchema = z.string().max(253).refine((value) =>
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value) &&
  !value.split(".").some((label) => label.startsWith("xn--"))
);

function hasStrictlySortedUniqueStrings(values: readonly string[]): boolean {
  let previous: string | undefined;
  for (const value of values) {
    if (previous !== undefined && previous >= value) return false;
    previous = value;
  }
  return true;
}

const originEditableFieldSchema = editableFieldBaseSchema.extend({
  endpoint_policy: z.enum([
    "bailian-chat",
    "bailian-media",
    "https-or-loopback",
    "single-label-https-suffix",
  ]).optional(),
  hostname_suffixes: z.array(hostnameSuffixSchema).min(1).max(4).optional(),
  kind: z.literal("origin"),
  options: z.array(z.string().refine(isExactHttpsOrigin)).min(1).optional(),
  placeholder: z.string().refine(isExactHttpsOrigin).optional(),
}).strict().superRefine((value, context) => {
  if (value.endpoint_policy !== undefined && value.options !== undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Closed origin options cannot use a variable endpoint policy",
      path: ["options"],
    });
  }
  if (
    (value.endpoint_policy === "single-label-https-suffix") !==
      (value.hostname_suffixes !== undefined)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Single-label HTTPS suffix policy requires closed hostname suffixes",
      path: ["hostname_suffixes"],
    });
  }
  if (
    value.hostname_suffixes !== undefined &&
    !hasStrictlySortedUniqueStrings(value.hostname_suffixes)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Closed hostname suffixes must be unique and sorted",
      path: ["hostname_suffixes"],
    });
  }
  if (
    value.options !== undefined &&
    new Set(value.options).size !== value.options.length
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Closed origin options must be unique",
      path: ["options"],
    });
  }
});

export const providerEditableFieldSchema: z.ZodType<ProviderEditableField> = z.discriminatedUnion("kind", [
  originEditableFieldSchema,
  editableFieldBaseSchema.extend({
    kind: z.literal("model-id"),
    placeholder: safeEditableTextSchema.min(1).max(256).optional(),
  }).strict(),
  editableFieldBaseSchema.extend({
    default: z.boolean().optional(),
    kind: z.literal("boolean"),
  }).strict(),
  integerEditableFieldSchema,
  singleLineEditableFieldSchema,
  enumEditableFieldSchema,
]) as z.ZodType<ProviderEditableField>;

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

export function isExactSingleLabelHttpsOrigin(
  value: unknown,
  suffixesValue: unknown,
): boolean {
  try {
    if (typeof value !== "string") return false;
    const suffixes = snapshotHostnameSuffixes(suffixesValue);
    if (suffixes === undefined || !isExactHttpsOrigin(value)) return false;
    const url = new URL(value);
    if (url.port !== "") return false;
    return suffixes.some((suffix) => {
      const suffixWithDot = `.${suffix}`;
      if (!url.hostname.endsWith(suffixWithDot)) return false;
      const label = url.hostname.slice(0, -suffixWithDot.length);
      return /^(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label);
    });
  } catch {
    return false;
  }
}

function snapshotHostnameSuffixes(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return undefined;
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const lengthValue = lengthDescriptor !== undefined && "value" in lengthDescriptor
    ? lengthDescriptor.value
    : undefined;
  if (
    typeof lengthValue !== "number" ||
    !Number.isSafeInteger(lengthValue) ||
    lengthValue < 1 ||
    lengthValue > 4
  ) {
    return undefined;
  }
  const length = lengthValue;
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== length + 1 ||
    !keys.includes("length") ||
    keys.some((key) =>
      typeof key !== "string" ||
      (key !== "length" && !/^(?:0|[1-9][0-9]*)$/u.test(key))
    )
  ) {
    return undefined;
  }
  const suffixes: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      typeof descriptor.value !== "string" ||
      !hostnameSuffixSchema.safeParse(descriptor.value).success
    ) {
      return undefined;
    }
    suffixes.push(descriptor.value);
  }
  if (
    !hasStrictlySortedUniqueStrings(suffixes)
  ) {
    return undefined;
  }
  return Object.freeze(suffixes);
}

const exactHttpsOriginSchema = z.string().refine(
  isExactHttpsOrigin,
  "Expected an exact HTTPS origin",
);

export interface ProviderTemplateProfileDefaults {
  readonly adapter: AdapterIdentity;
  readonly credential_kind: ProviderCredentialKind;
  readonly credential_required?: false | undefined;
  readonly enabled: boolean;
  readonly endpoint: ProviderEndpoint;
  readonly limits: ProviderExecutionLimits;
  readonly models: readonly ModelDescriptor[];
  readonly result_origins: readonly string[];
}

export const providerTemplateProfileDefaultsSchema: z.ZodType<ProviderTemplateProfileDefaults> = z.object({
  adapter: adapterIdentitySchema,
  credential_kind: providerCredentialKindSchema,
  credential_required: z.literal(false).optional(),
  enabled: z.boolean(),
  endpoint: providerEndpointSchema,
  limits: providerExecutionLimitsSchema,
  models: z.array(modelDescriptorSchema).min(1),
  result_origins: z.array(exactHttpsOriginSchema).max(8),
}).strict().superRefine((value, context) => {
  if (value.credential_required === false && value.credential_kind !== "bearer") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Only Bearer provider templates may make credentials optional",
      path: ["credential_required"],
    });
  }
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
  if (
    value.endpoint.kind !== "https" &&
    value.endpoint.kind !== "local-http" &&
    value.credential_kind !== "none"
  ) {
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
}) as z.ZodType<ProviderTemplateProfileDefaults>;

function deepFreeze<Value>(value: Value): Value {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

const providerModelCatalogSchema = z.object({
  descriptor_source: z.enum(["provider", "pinned"]).optional(),
  max_models: z.literal(10_000),
  mode: z.enum(["refreshable", "manual"]),
}).strict().refine((catalog) => catalog.mode !== "manual" || catalog.descriptor_source === "pinned", {
  message: "Manual model catalogs require pinned descriptors",
});

export { providerInvocationScopeSchema };
export type { ProviderInvocationScope };

const providerTemplateObjectSchema = z.object({
  capabilities: z.array(providerCapabilitySchema).min(1),
  display_name: z.string().min(1).max(128),
  editable_fields: z.array(providerEditableFieldSchema),
  invocation_scopes: z.array(providerInvocationScopeSchema).min(1),
  model_catalog: providerModelCatalogSchema.optional(),
  profile_defaults: providerTemplateProfileDefaultsSchema,
  provider_id: providerIdSchema,
  template_id: providerTemplateIdSchema,
  template_version: z.number().int().positive(),
}).strict().superRefine((value, context) => {
  if (
    Object.prototype.hasOwnProperty.call(value, "model_catalog") &&
    value.model_catalog === undefined
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Model catalog metadata must be absent or complete",
      path: ["model_catalog"],
    });
  }
  if (new Set(value.capabilities).size !== value.capabilities.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider template capabilities must be unique",
      path: ["capabilities"],
    });
  }
  if (
    new Set(value.invocation_scopes).size !== value.invocation_scopes.length ||
    value.invocation_scopes.some((scope, index) =>
      index > 0 && value.invocation_scopes[index - 1]!.localeCompare(scope, "en") >= 0
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provider invocation scopes must be unique and sorted",
      path: ["invocation_scopes"],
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
  for (const [index, field] of value.editable_fields.entries()) {
    if (
      field.kind === "origin" &&
      field.endpoint_policy === "https-or-loopback" &&
      (value.profile_defaults.endpoint.kind !== "https" &&
        value.profile_defaults.endpoint.kind !== "local-http" ||
        value.profile_defaults.endpoint.proxy !== null ||
        value.profile_defaults.result_origins.length !== 0)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "HTTPS-or-loopback origins require a proxy-free self-hosted endpoint",
        path: ["editable_fields", index, "endpoint_policy"],
      });
    }
    if (
      field.kind === "origin" &&
      field.placeholder !== undefined &&
      (value.profile_defaults.endpoint.kind !== "https" ||
        value.profile_defaults.endpoint.origin !== field.placeholder)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Origin placeholder must equal the template endpoint default",
        path: ["editable_fields", index, "placeholder"],
      });
    }
    if (
      field.kind === "model-id" &&
      field.placeholder !== undefined &&
      (value.profile_defaults.models.length !== 1 ||
        value.profile_defaults.models[0]?.model_id !== field.placeholder)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Model placeholder must equal the template model default",
        path: ["editable_fields", index, "placeholder"],
      });
    }
    if (
      field.kind === "origin" &&
      field.endpoint_policy === "single-label-https-suffix" &&
      (value.profile_defaults.endpoint.kind !== "https" ||
        value.profile_defaults.endpoint.proxy !== null ||
        !isExactSingleLabelHttpsOrigin(
          value.profile_defaults.endpoint.origin,
          field.hostname_suffixes,
        ))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Single-label HTTPS suffix origins require an exact resource hostname",
        path: ["editable_fields", index, "endpoint_policy"],
      });
    }
    if (
      field.kind === "origin" &&
      field.options !== undefined &&
      (value.profile_defaults.endpoint.kind !== "https" ||
        !field.options.includes(value.profile_defaults.endpoint.origin))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Closed origin options must include the template default",
        path: ["editable_fields", index, "options"],
      });
    }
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
    if (!model.capabilities.every(capability => value.capabilities.includes(capability))) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Template model capabilities must be declared by its template",
        path: ["profile_defaults", "models", index, "capabilities"],
      });
    }
  }
  if (
    value.model_catalog !== undefined &&
    value.model_catalog.descriptor_source !== "pinned" &&
    (value.profile_defaults.models.length === 0 ||
      (value.model_catalog.descriptor_source === "provider" && value.profile_defaults.models.length !== 1) ||
      !value.editable_fields.some((field) =>
        field.kind === "model-id" && field.name === "model_id"
      ))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Refreshable model catalogs require an editable model field and canonical model defaults",
      path: ["model_catalog"],
    });
  }
});

export interface ProviderTemplate {
  readonly capabilities: readonly ProviderCapability[];
  readonly display_name: string;
  readonly editable_fields: readonly ProviderEditableField[];
  readonly invocation_scopes: readonly ProviderInvocationScope[];
  readonly model_catalog?: Readonly<{
    readonly descriptor_source?: "provider" | "pinned";
    readonly max_models: 10_000;
    readonly mode: "refreshable" | "manual";
  }>;
  readonly profile_defaults: ProviderTemplateProfileDefaults;
  readonly provider_id: string;
  readonly template_id: ProviderTemplateId;
  readonly template_version: number;
}

export function providerTemplateHasEditableModelList(
  template: Pick<ProviderTemplate, "editable_fields" | "model_catalog">,
): boolean {
  return template.editable_fields.some((field) => field.kind === "model-id" && field.name === "model_id") ||
    template.model_catalog?.descriptor_source !== undefined;
}

const proxyCapableAdapters: ReadonlySet<string> = new Set([
  "dashscope-media",
  "direct-tts",
  "kling-video",
  "llm-text",
  "openai-compatible",
  "openai-image",
  "runninghub",
  "volcengine-ark-media",
  "wavespeed-avatar",
]);

/** The adapter can proxy provider requests when this template uses an HTTPS endpoint. */
export function providerTemplateSupportsProxy(
  template: Pick<ProviderTemplate, "profile_defaults" | "editable_fields">,
): boolean {
  const { adapter, endpoint } = template.profile_defaults;
  if (!proxyCapableAdapters.has(adapter.id)) return false;
  if (endpoint.kind === "https") return true;
  return adapter.id === "llm-text" && endpoint.kind === "local-http" &&
    template.editable_fields.some((field) => field.kind === "origin" &&
      field.name === "origin" && field.endpoint_policy === "https-or-loopback");
}

export const providerTemplateSchema: z.ZodType<ProviderTemplate> = providerTemplateObjectSchema
  .transform((value) => deepFreeze(value) as ProviderTemplate) as z.ZodType<ProviderTemplate>;
