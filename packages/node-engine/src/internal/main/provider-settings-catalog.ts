import {
  providerCapabilitySchema,
  providerConfigSnapshotBodySchema,
  type ProviderConfigSnapshotBody,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesProviderTemplate,
  normalizeModelCapabilityEvidence,
  normalizeTokenPlanModelParameterSchemas,
  providerTemplateById,
  providerTemplateConfigFields,
} from "@onepix/provider-adapters";

type TemplateLookup = (templateId: string) => ProviderTemplate;

export function loadProviderSettingsCatalog(
  value: unknown,
  templateById: TemplateLookup = providerTemplateById,
): ProviderConfigSnapshotBody {
  const current = parsePersistedCatalog(projectPersistedCatalog(value, templateById));
  return cloneAndFreeze(templateConsistentBody(
    current,
    templateById,
  ));
}

// Settings are editable. Project their known fields before validation, leaving
// pinned provider snapshots and recognized field values subject to strict checks.
function projectPersistedCatalog(value: unknown, templateById: TemplateLookup): unknown {
  if (!isRecord(value) || !Array.isArray(value.profiles)) return value;
  const profiles = value.profiles.map(value => {
    if (!isRecord(value)) return value;
    const profile = { ...value };
    if (typeof profile.template_id === "string") {
      const names = new Set(providerTemplateConfigFields(templateById(profile.template_id)).map(({ name }) => name));
      if (isRecord(profile.config)) profile.config = Object.fromEntries(Object.entries(profile.config).filter(([name]) => names.has(name)));
    }
    if (Array.isArray(profile.models)) profile.models = profile.models.flatMap(value => {
      if (!isRecord(value) || !Array.isArray(value.capabilities) || !value.capabilities.length) return [value];
      const capabilities = value.capabilities.filter(capability =>
        typeof capability !== "string" || providerCapabilitySchema.safeParse(capability).success);
      return capabilities.length ? [{ ...value, capabilities }] : [];
    });
    return profile;
  });
  return { ...value, profiles };
}

function parsePersistedCatalog(value: unknown): ProviderConfigSnapshotBody {
  const parsed = providerConfigSnapshotBodySchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const extraFields = parsed.error.issues.filter(issue => issue.code === "unrecognized_keys");
  if (!extraFields.length) throw parsed.error;
  const projected = structuredClone(value);
  for (const { path, keys } of extraFields) {
    let target = projected;
    for (const key of path) {
      target = target !== null && typeof target === "object" && Object.hasOwn(target, key)
        ? Reflect.get(target, key)
        : undefined;
    }
    if (target !== null && typeof target === "object") {
      for (const key of keys) Reflect.deleteProperty(target, key);
    }
  }
  return providerConfigSnapshotBodySchema.parse(projected);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function templateConsistentBody(
  body: ProviderConfigSnapshotBody,
  templateById: TemplateLookup,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles: body.profiles.map(value => normalizeModelCapabilityEvidence(
      normalizeTokenPlanModelParameterSchemas(loadProfile(value, templateById(value.template_id))),
    )),
  }) as ProviderConfigSnapshotBody;
}

function loadProfile(profile: SafeProviderProfileV4, template: ProviderTemplate): SafeProviderProfileV4 {
  const validated = assertProfileMatchesProviderTemplate(profile, template);
  if (template.template_id !== "volcengine-agent-plan") return validated;
  const reviewed = new Map(template.profile_defaults.models.map((model) => [model.model_id, model]));
  return {
    ...validated,
    models: validated.models.map((model) =>
      model.catalog_status === "pending" ? reviewed.get(model.model_id) ?? model : model),
  };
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
