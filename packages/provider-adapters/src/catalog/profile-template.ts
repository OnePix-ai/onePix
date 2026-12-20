import { isBailianChatOrigin, isBailianMediaOrigin } from "@onepix/model-ports";
import {
  isExactSingleLabelHttpsOrigin,
  manualProviderModelTypeSchema,
  providerAliasSchema,
  providerProfileIdSchema,
  providerTemplateHasEditableModelList,
  providerTemplateSchema,
  providerTemplateSupportsProxy,
  safeProviderProfileV4Schema,
  type ProviderEndpoint,


  type ProviderTemplate,
  type ProviderTemplateId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import {

  providerTemplateById,
} from "./provider-templates.js";
import { resolveChatVisionModel } from "../capabilities/chat-vision.js";
import { arkAgentPlanManualModelDescriptor, arkAgentPlanPendingModelDescriptor, isArkAgentPlanVisionModel } from "../ark-agent-plan/catalog.js";
import {
  isReviewedTokenPlanVisionModel,
  tokenPlanManualModelDescriptor,
  tokenPlanUnreviewedModelDescriptor,
} from "../token-plan/catalog.js";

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
    // Only the built-in Qwen label changed. Retain credentials, aliases and profile identity.
    const named = parsed.template_id === "alibaba-qwen" && parsedTemplate.template_id === parsed.template_id &&
      parsed.display_name === "Alibaba Qwen" ? { ...parsed, display_name: parsedTemplate.display_name } : parsed;
    const configured = materializeMissingTemplateConfigDefaults(named, parsedTemplate);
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
    matchesTemplateModels(profile, template) &&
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
  if (endpoint.proxy !== null && !providerTemplateSupportsProxy(template)) return false;
  if (template.editable_fields.some(field => field.kind === "origin" && field.endpoint_policy === "bailian-chat")) {
    return endpoint.kind === "https" && isBailianChatOrigin(endpoint.origin);
  }
  if (template.editable_fields.some(field => field.kind === "origin" && field.endpoint_policy === "bailian-media")) {
    return endpoint.kind === "https" && isBailianMediaOrigin(endpoint.origin);
  }
  const canonical = template.profile_defaults.endpoint;
  const suffixPolicy = singleLabelHttpsSuffixPolicy(template);
  if (suffixPolicy !== undefined) {
    return endpoint.kind === "https" &&
      isExactSingleLabelHttpsOrigin(
        endpoint.origin,
        suffixPolicy.hostname_suffixes,
      );
  }
  if (hasHttpsOrLoopbackOrigin(template)) {
    return endpoint.kind === "https" || endpoint.kind === "local-http";
  }
  if (endpoint.kind !== canonical.kind) return false;
  if (endpoint.kind === "https" && canonical.kind === "https") {
    return endpoint.origin === canonical.origin || matchesEditableOrigin(template, endpoint.origin);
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
    );
  }
  if (endpoint.kind === "local-http" && canonical.kind === "local-http") {
    return endpoint.origin === canonical.origin || matchesEditableOrigin(template, endpoint.origin);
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
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): boolean {
  const { models } = profile;
  const canonical = template.profile_defaults.models;
  type Model = SafeProviderProfileV4["models"][number];
  function matchesModel(model: Model, preset: Model): boolean {
    const actual = withoutModelEvidence(model);
    if (sameJson(actual, withoutModelEvidence(preset))) return true;
    if (template.template_id === "dashscope-media" && preset.model_id === "happywan-prime") {
      // Retained tasks can predate the Prime-only output controls.
      const standard = canonical.find(row => row.model_id === "happywan");
      return !!standard && sameJson(actual, withoutModelEvidence({ ...preset, parameter_schema: standard.parameter_schema }));
    }
    if (template.template_id === "alibaba-qwen" && preset.capabilities.includes("vision") &&
        sameJson(actual, withoutModelEvidence({ ...preset, capabilities: ["text"], input_modalities: ["text"] }))) return true;
    if (!template.capabilities.includes("vision") || !preset.capabilities.includes("text")) return false;
    // Only the text/vision delta is editable. Compare every protocol field against its preset.
    const expected = resolveChatVisionModel(profile, {
      ...preset,
      ...(model.vision_override === undefined ? {} : {vision_override: model.vision_override}),
      ...(model.listed_image_input === undefined ? {} : {listed_image_input: model.listed_image_input}),
      ...(model.capability_observations === undefined ? {} : {capability_observations: model.capability_observations}),
      ...(model.context_window_tokens === undefined ? {} : {context_window_tokens: model.context_window_tokens}),
      ...(model.reasoning_capability === undefined ? {} : {reasoning_capability: model.reasoning_capability}),
    });
    if (sameJson(actual, withoutModelEvidence(expected))) return true;
    // Previously retained Ark snapshots may predate the review of the same text model.
    return template.template_id === "volcengine-agent-plan" && isArkAgentPlanVisionModel(preset.model_id) &&
      preset.version === "2026-10-27" && sameJson(actual, withoutModelEvidence({
        ...preset, capabilities: ["text"], input_modalities: ["text"],
      }));
  }
  if (!providerTemplateHasEditableModelList(template)) {
    return models.length === canonical.length && models.every((model, index) =>
      sameJson(withoutModelEvidence(model), withoutModelEvidence(canonical[index]!))
    );
  }
  if (models.length > (template.model_catalog?.max_models ?? 10_000) ||
      new Set(models.map(({ model_id }) => model_id)).size !== models.length) return false;

  if (template.model_catalog?.descriptor_source === "pinned") {
    const known = new Map(canonical.map((model) => [model.model_id, model]));
    return models.every((model) => {
      if (template.provider_id === "volcengine-agent-plan") {
        if (model.catalog_status === "pending") {
          return sameJson(model, arkAgentPlanPendingModelDescriptor(model.model_id));
        }
        if (model.catalog_status === "available") {
          const type = manualProviderModelTypeSchema.safeParse(model.capabilities[0]);
          return type.success && matchesModel(model, arkAgentPlanManualModelDescriptor(model.model_id, type.data));
        }
      }
      const expected = known.get(model.model_id);
      if (!expected) return false;
      const arkVideo = ["volcengine-ark", "volcengine-agent-plan"].includes(template.provider_id) &&
        expected.capabilities.includes("video") && expected.input_modalities.includes("video") && !model.input_modalities.includes("video");
      const pinned = arkVideo ? { ...expected, input_modalities: expected.input_modalities.filter(kind => kind !== "video") } : expected;
      return matchesModel(model, pinned);
    });
  }

  const prototype = canonical[0];
  if (prototype === undefined) return false;
  if (template.model_catalog?.descriptor_source === "provider") {
    if (canonical.length !== 1) return false;
    return models.every((model) => {
      if (!sameAdapter(model.adapter, prototype.adapter) || model.provider_id !== prototype.provider_id ||
          model.version !== prototype.version) return false;
      if (template.provider_id === "aliyun-token-plan" && model.catalog_status !== undefined) {
        if (sameJson(model, prototype)) return true;
        const type = manualProviderModelTypeSchema.safeParse(model.capabilities[0]);
        if (model.catalog_status === "available" && !type.success) return false;
        // Retained snapshots may contain a pending or text-only assignment made before review.
        const descriptor = isReviewedTokenPlanVisionModel(model.model_id) &&
          (type.data === "text" || model.capabilities.length === 0)
          ? tokenPlanUnreviewedModelDescriptor : tokenPlanManualModelDescriptor;
        const expected = descriptor(model.model_id, type.data, model.catalog_status === "available");
        return matchesModel(model, expected);
      }
      if (model.catalog_status === "pending") {
        return sameJson(model, prototype);
      }
      return model.verified && model.capabilities.every((capability) => template.capabilities.includes(capability));
    });
  }
  const known = new Map(canonical.map((model) => [model.model_id, model]));
  return models.every((model) => {
    const expected = known.get(model.model_id) ?? { ...prototype, model_id: model.model_id };
    return matchesModel(model, expected);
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
  const { capability_observations: _observations, vision_override: _vision, listed_image_input: _listed, reasoning_capability: _reasoning, context_window_tokens: _context, ...descriptor } = model;
  return descriptor;
}
