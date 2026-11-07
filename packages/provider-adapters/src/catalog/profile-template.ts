import {
  isExactSingleLabelHttpsOrigin,
  providerAliasSchema,
  providerProfileIdSchema,
  providerTemplateSchema,
  safeProviderProfileV4Schema,
  type ProviderEndpoint,


  type ProviderTemplate,
  type ProviderTemplateId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import {

  providerTemplateById,
} from "./provider-templates.js";
import { ARK_AGENT_PLAN_CATALOG_VERSION } from "../ark-agent-plan/catalog.js";

export interface CreateProfileFromTemplateInput {
  readonly alias: string;
  readonly profile_id: string;
  readonly template_id: ProviderTemplateId | string;
}

export function createProfileFromTemplate(
  input: CreateProfileFromTemplateInput,
): SafeProviderProfileV4 {
  const template = providerTemplateById(input.template_id);
  return createProfileFromProviderTemplate(input, template);
}

export function createProfileFromProviderTemplate(
  input: CreateProfileFromTemplateInput,
  template: ProviderTemplate,
): SafeProviderProfileV4 {
  if (input.template_id !== template.template_id) throw profileMismatch();
  const config = Object.fromEntries(template.editable_fields.flatMap((field) =>
    field.kind !== "origin" &&
      field.kind !== "model-id" &&
      !(field.kind === "enum" && field.name === "progress") &&
      !(field.kind === "integer" && executionLimitNames.has(field.name)) &&
      field.default !== undefined
      ? [[field.name, field.default] as const]
      : []
  ));
  const parsed = safeProviderProfileV4Schema.parse({
    ...template.profile_defaults,
    limits: canonicalProviderTemplateLimits(template.profile_defaults.limits, template),
    alias: providerAliasSchema.parse(input.alias),
    config,
    display_name: template.display_name,
    enabled: false,
    profile_id: providerProfileIdSchema.parse(input.profile_id),
    provider_id: template.provider_id,
    template_id: template.template_id,
    template_version: template.template_version,
  }) as SafeProviderProfileV4;
  return cloneAndFreeze(parsed);
}

export function assertProfileMatchesTemplate(
  profile: SafeProviderProfileV4,
): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    const template = providerTemplateById(parsed.template_id);
    return assertProfileMatchesProviderTemplate(parsed, template);
  } catch {
    throw profileMismatch();
  }
}

export function assertProfileMatchesProviderTemplate(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): SafeProviderProfileV4 {
  try {
    const parsed = safeProviderProfileV4Schema.parse(profile) as SafeProviderProfileV4;
    const parsedTemplate = providerTemplateSchema.parse(template);
    const configured = materializeMissingTemplateConfigDefaults(parsed, parsedTemplate);
    const normalized = { ...configured, limits: canonicalProviderTemplateLimits(configured.limits, parsedTemplate) };
    if (!matchesTemplateAuthority(normalized, parsedTemplate)) throw profileMismatch();
    return cloneAndFreeze(normalized);
  } catch {
    throw profileMismatch();
  }
}


function matchesTemplateAuthority(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): boolean {
  return profile.template_version === template.template_version &&
    profile.provider_id === template.provider_id &&
    profile.display_name === template.display_name &&
    sameAdapter(profile.adapter, template.profile_defaults.adapter) &&
    profile.credential_kind === template.profile_defaults.credential_kind &&
    profile.credential_required === template.profile_defaults.credential_required &&
    (!profile.enabled || !hasUnresolvedTemplatePlaceholder(profile, template)) &&
    matchesTemplateConfig(profile.config, template) &&
    matchesTemplateEndpoint(profile.endpoint, template) &&
    matchesTemplateLimits(profile.limits, template) &&
    matchesTemplateModels(profile.models, template) &&
    matchesTemplateResultOrigins(profile, template);
}

function hasUnresolvedTemplatePlaceholder(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): boolean {
  return template.editable_fields.some((field) => {
    if (!("placeholder" in field) || field.placeholder === undefined) {
      return false;
    }
    if (field.kind === "origin") {
      return profile.endpoint.origin === field.placeholder;
    }
    if (field.kind === "model-id") {
      return profile.models.some(({ model_id }) => model_id === field.placeholder);
    }
    if (field.kind === "single-line") {
      return profile.config[field.name] === field.placeholder;
    }
    return false;
  });
}

const executionLimitNames = new Set([
  "concurrency",
  "connect_timeout_ms",
  "first_byte_timeout_ms",
  "idle_timeout_ms",
  "max_attempts",
  "retry_base_delay_ms",
  "retry_max_delay_ms",
  "total_timeout_ms",
]);

/** A single timeout control owns hidden response timers; explicit phase timers remain independent. */
export function canonicalProviderTemplateLimits(
  limits: SafeProviderProfileV4["limits"],
  template: ProviderTemplate,
): SafeProviderProfileV4["limits"] {
  const timeouts = template.editable_fields.filter(field => field.kind === "integer" &&
    ["connect_timeout_ms", "first_byte_timeout_ms", "idle_timeout_ms", "total_timeout_ms"].includes(field.name));
  return timeouts.length === 1 && timeouts[0]!.name === "total_timeout_ms"
    ? { ...limits, first_byte_timeout_ms: limits.total_timeout_ms, idle_timeout_ms: limits.total_timeout_ms }
    : { ...limits };
}

export function providerTemplateConfigFields(template: ProviderTemplate) {
  return template.editable_fields.filter((field) =>
    field.kind !== "origin" &&
    field.kind !== "model-id" &&
    !(field.kind === "enum" && field.name === "progress") &&
    !(field.kind === "integer" && executionLimitNames.has(field.name))
  );
}

function matchesTemplateConfig(
  config: SafeProviderProfileV4["config"],
  template: ProviderTemplate,
): boolean {
  const fields = new Map(providerTemplateConfigFields(template).map(field => [field.name, field]));
  return Object.keys(config).length === fields.size &&
    Object.entries(config).every(([name, value]) => {
    const field = fields.get(name);
    return field !== undefined && editableValueMatches(field, value);
  });
}

function matchesTemplateLimits(
  limits: SafeProviderProfileV4["limits"],
  template: ProviderTemplate,
): boolean {
  const canonical = {
    ...canonicalProviderTemplateLimits({ ...template.profile_defaults.limits, total_timeout_ms: limits.total_timeout_ms }, template),
    total_timeout_ms: template.profile_defaults.limits.total_timeout_ms,
  };
  return Object.entries(limits).every(([name, value]) => {
    const canonicalValue = canonical[name as keyof typeof canonical];
    if (value === canonicalValue) return true;
    const field = template.editable_fields.find((candidate) =>
      candidate.kind === "integer" && candidate.name === name
    );
    return field !== undefined && editableValueMatches(field, value);
  });
}

function editableValueMatches(
  field: ProviderTemplate["editable_fields"][number],
  value: unknown,
): boolean {
  switch (field.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        (field.minimum === undefined || value >= field.minimum) &&
        (field.maximum === undefined || value <= field.maximum);
    case "single-line":
      return typeof value === "string" &&
        !/[\r\n\p{Cc}\p{Cf}]/u.test(value) &&
        (!closedResourceIdentifierNames.has(field.name) ||
          isClosedResourceIdentifier(value)) &&
        (field.minimum === undefined || [...value].length >= field.minimum) &&
        (field.maximum === undefined || [...value].length <= field.maximum);
    case "enum":
      return typeof value === "string" && field.options.includes(value);
    case "model-id":
    case "origin":
      return false;
  }
}

const closedResourceIdentifierNames = new Set(["account_id"]);

function isClosedResourceIdentifier(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/u.test(value);
}

function sameAdapter(
  left: Readonly<{ id: string; version: string }>,
  right: Readonly<{ id: string; version: string }>,
): boolean {
  return left.id === right.id && left.version === right.version;
}


function materializeMissingTemplateConfigDefaults(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): SafeProviderProfileV4 {
  const defaults = templateConfigDefaults(template);
  const missing = Object.entries(defaults).filter(([name]) =>
    (template.template_id === "openai-compatible" && name === "base_path" || template.template_id === "volcengine-agent-plan" && name === "model_catalog_edition") &&
    !Object.hasOwn(profile.config, name)
  );
  if (missing.length === 0) return profile;
  return safeProviderProfileV4Schema.parse({
    ...profile,
    config: { ...profile.config, ...Object.fromEntries(missing) },
  }) as SafeProviderProfileV4;
}

function templateConfigDefaults(
  template: ProviderTemplate,
): SafeProviderProfileV4["config"] {
  return Object.fromEntries(template.editable_fields.flatMap((field) =>
    field.kind !== "origin" &&
      field.kind !== "model-id" &&
      !(field.kind === "enum" && field.name === "progress") &&
      !(field.kind === "integer" && executionLimitNames.has(field.name)) &&
      field.default !== undefined
      ? [[field.name, field.default] as const]
      : []
  ));
}

function matchesTemplateEndpoint(
  endpoint: ProviderEndpoint,
  template: ProviderTemplate,
): boolean {
  const canonical = template.profile_defaults.endpoint;
  const suffixPolicy = singleLabelHttpsSuffixPolicy(template);
  if (suffixPolicy !== undefined) {
    return endpoint.kind === "https" &&
      isExactSingleLabelHttpsOrigin(
        endpoint.origin,
        suffixPolicy.hostname_suffixes,
      ) &&
      endpoint.proxy === null;
  }
  if (hasHttpsOrLoopbackOrigin(template)) {
    return (
      endpoint.kind === "https" || endpoint.kind === "local-http"
    ) && endpoint.proxy === null;
  }
  if (endpoint.kind !== canonical.kind) return false;
  if (endpoint.kind === "https" && canonical.kind === "https") {
    return (
      endpoint.origin === canonical.origin ||
      matchesEditableOrigin(template, endpoint.origin)
    ) && sameJson(endpoint.proxy, canonical.proxy);
  }
  if (
    endpoint.kind === "comfyui-local" &&
    canonical.kind === "comfyui-local"
  ) {
    return (
      endpoint.origin === canonical.origin ||
      matchesEditableOrigin(template, endpoint.origin)
    ) && (
      endpoint.progress === canonical.progress ||
      editableEnumIncludes(template, "progress", endpoint.progress)
    ) && endpoint.proxy === canonical.proxy;
  }
  if (endpoint.kind === "local-http" && canonical.kind === "local-http") {
    return (
      endpoint.origin === canonical.origin ||
      matchesEditableOrigin(template, endpoint.origin)
    ) && endpoint.proxy === canonical.proxy;
  }
  return sameJson(endpoint, canonical);
}

function matchesEditableOrigin(
  template: ProviderTemplate,
  origin: string,
): boolean {
  const field = template.editable_fields.find((candidate) =>
    candidate.kind === "origin" && candidate.name === "origin"
  );
  return field?.kind === "origin" &&
    (field.options === undefined || field.options.includes(origin));
}

function hasHttpsOrLoopbackOrigin(template: ProviderTemplate): boolean {
  return hasOriginPolicy(template, "https-or-loopback");
}

function hasOriginPolicy(
  template: ProviderTemplate,
  policy: "https-or-loopback",
): boolean {
  return template.editable_fields.some((field) =>
    field.kind === "origin" &&
    field.name === "origin" &&
    field.endpoint_policy === policy
  );
}

function singleLabelHttpsSuffixPolicy(template: ProviderTemplate):
  | Extract<ProviderTemplate["editable_fields"][number], { kind: "origin" }>
  | undefined {
  const field = template.editable_fields.find((candidate) =>
    candidate.kind === "origin" &&
    candidate.name === "origin" &&
    candidate.endpoint_policy === "single-label-https-suffix"
  );
  return field?.kind === "origin" ? field : undefined;
}

function matchesTemplateModels(
  models: SafeProviderProfileV4["models"],
  template: ProviderTemplate,
): boolean {
  const canonical = template.profile_defaults.models;
  if (template.model_catalog?.mode === "refreshable") {
    if (template.model_catalog.descriptor_source === "pinned") {
      const known = new Map(canonical.map(model => [model.model_id, model]));
      return models.length >= 1 && models.length <= template.model_catalog.max_models && new Set(models.map(model => model.model_id)).size === models.length && models.every(model => {
        const expected = known.get(model.model_id);
        if (expected) return sameJson(withoutModelEvidence(model), withoutModelEvidence(expected));
        return template.provider_id === "volcengine-agent-plan" && model.provider_id === template.provider_id && model.adapter.id === template.profile_defaults.adapter.id && model.adapter.version === template.profile_defaults.adapter.version && model.version === ARK_AGENT_PLAN_CATALOG_VERSION && model.catalog_status === "pending" && !model.verified && !model.capabilities.length && !model.input_modalities.length && !model.output_modalities.length;
      });
    }
    const expected = canonical[0];
    if (
      expected === undefined ||
      canonical.length !== 1 ||
      models.length < 1 ||
      models.length > template.model_catalog.max_models
    ) {
      return false;
    }
    if (template.model_catalog.descriptor_source === "provider") {
      let previous: string | undefined;
      for (const model of models) {
        if (previous !== undefined && previous >= model.model_id) return false;
        const pending = sameJson(withoutModelEvidence(model), withoutModelEvidence(expected));
        if (
          !pending &&
          (model.adapter.id !== expected.adapter.id ||
            model.adapter.version !== expected.adapter.version ||
            model.provider_id !== expected.provider_id ||
            model.version !== expected.version ||
            !model.verified ||
            !model.capabilities.every((capability) =>
              template.capabilities.includes(capability)
            ))
        ) {
          return false;
        }
        previous = model.model_id;
      }
      return true;
    }
    let previous: string | undefined;
    for (const model of models) {
      if (previous !== undefined && previous >= model.model_id) return false;
      if (!sameJson(withoutModelEvidence({ ...model, model_id: expected.model_id }), withoutModelEvidence(expected))) return false;
      previous = model.model_id;
    }
    return true;
  }
  if (models.length !== canonical.length) return false;
  const editableModelId = hasEditableField(template, "model-id", "model_id");
  if (editableModelId && canonical.length !== 1) return false;
  return models.every((model, index) => {
    const expected = canonical[index];
    if (expected === undefined) return false;
    return sameJson(
      withoutModelEvidence(editableModelId ? { ...model, model_id: expected.model_id } : model),
      withoutModelEvidence(expected),
    );
  });
}

function matchesTemplateResultOrigins(
  profile: Pick<SafeProviderProfileV4, "endpoint" | "result_origins">,
  template: ProviderTemplate,
): boolean {
  return sameJson(
    profile.result_origins,
    expectedResultOrigins(profile.endpoint, template),
  );
}

function expectedResultOrigins(
  endpoint: ProviderEndpoint,
  template: ProviderTemplate,
): readonly string[] {
  const canonical = template.profile_defaults;
  if (
    endpoint.kind === "https" &&
    canonical.endpoint.kind === "https" &&
    hasEditableField(template, "origin", "origin") &&
    canonical.result_origins.length === 1 &&
    canonical.result_origins[0] === canonical.endpoint.origin
  ) {
    return [endpoint.origin];
  }
  return canonical.result_origins;
}

function hasEditableField(
  template: ProviderTemplate,
  kind: ProviderTemplate["editable_fields"][number]["kind"],
  name: string,
): boolean {
  return template.editable_fields.some(
    (field) => field.kind === kind && field.name === name,
  );
}

function editableEnumIncludes(
  template: ProviderTemplate,
  name: string,
  value: string,
): boolean {
  return template.editable_fields.some((field) =>
    field.kind === "enum" &&
    field.name === name &&
    field.options.includes(value)
  );
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameJson(value, right[index]));
  }
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return sameJson(leftKeys, rightKeys) && leftKeys.every(
    (key) => sameJson(leftRecord[key], rightRecord[key]),
  );
}

function cloneAndFreeze<Value>(value: Value): Value {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(cloneAndFreeze)) as Value;
  }
  if (value !== null && typeof value === "object") {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneAndFreeze(nested)]),
    )) as Value;
  }
  return value;
}

function profileMismatch(): TypeError {
  return new TypeError("Provider profile does not match its template");
}

function withoutModelEvidence(model: SafeProviderProfileV4["models"][number]): Omit<SafeProviderProfileV4["models"][number], "capability_observations"> {
  const { capability_observations: _observations, reasoning_capability: _reasoning, context_window_tokens: _context, ...descriptor } = model;
  return descriptor;
}
