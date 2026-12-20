import { bailianPartnerVideo, bailianPartnerVideoIds, isDashScopeWan3Selection } from "@onepix/domain";
import {
  providerCapabilitySchema,
  isProviderModelAvailableForScope,
  type ProviderCapability,
  type ModelDescriptor,
  type ProviderInvocationScope,
  type GenerationCapabilitySelection,
  providerConfigSnapshotBodySchema,
  type ProviderConfigSnapshotBody,
  type ProviderTemplate,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  assertProfileMatchesProviderTemplate,
  listTokenPlanReviewedModelDescriptors,
  normalizeTokenPlanModelParameterSchemas,
  tokenPlanManualModelDescriptor,
  isHappyWanModelId,
  isArkAgentPlanVisionModel,
  promoteArkAgentPlanModel,
  providerTemplateById,
  providerTemplateConfigFields,
} from "@onepix/provider-adapters";

import { normalizeEditableModelCapabilities } from "./provider-model-capabilities.js";

type TemplateLookup = (templateId: string) => ProviderTemplate;

const tokenPlanVisionModels = new Map(listTokenPlanReviewedModelDescriptors()
  .filter(model => model.capabilities.includes("vision"))
  .map(model => [model.model_id, model]));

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
  const profiles = body.profiles.map(value => normalizeEditableModelCapabilities(
    normalizeTokenPlanModelParameterSchemas(loadProfile(value, templateById(value.template_id))),
  ));
  // Editable defaults may refer to capabilities assigned manually before these models were reviewed.
  const obsoleteDefault = (selection: GenerationCapabilitySelection | undefined, capability: string, scope: ProviderInvocationScope): boolean => {
    if (!selection || selection.workflow_id) return false;
    const updated = capability === "vision" || (selection.provider_id === "dashscope" && (capability === "speech" || capability === "transcription")) ||
      bailianPartnerVideo(selection) || isDashScopeWan3Selection(selection) || (selection.provider_id === "aliyun-token-plan" || selection.provider_id === "dashscope") && isHappyWanModelId(selection.model_id) ||
      (selection.provider_id === "aliyun-token-plan" && tokenPlanVisionModels.has(selection.model_id)) ||
      (selection.provider_id === "volcengine-agent-plan" && isArkAgentPlanVisionModel(selection.model_id));
    if (!updated) return false;
    const profile = profiles.find(row => row.profile_id === selection.profile_id && row.provider_id === selection.provider_id);
    const model = profile?.models.find(row => row.model_id === selection.model_id);
    return !profile || !model?.capabilities.includes(capability as ProviderCapability) ||
      !isProviderModelAvailableForScope(profile, selection.model_id, scope);
  };
  const { planning, managed_tools, ...agentSettings } = body.agent_defaults;
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles,
    defaults: Object.fromEntries(Object.entries(body.defaults).filter(([capability, selection]) => !obsoleteDefault(selection, capability, "direct"))),
    agent_defaults: obsoleteDefault(planning, "text", "agent-interactive") ? agentSettings : body.agent_defaults,
  }) as ProviderConfigSnapshotBody;
}

// An earlier /models refresh could infer text-only from an image-capable model ID.
// Only upgrade saved rows so user removals survive a restart.
function upgradeTokenPlanModel(model: ModelDescriptor, profile: SafeProviderProfileV4): ModelDescriptor {
  if (model.adapter.id !== "aliyun-token-plan" || model.adapter.version !== profile.adapter.version ||
      model.provider_id !== profile.provider_id) return model;
  if (isHappyWanModelId(model.model_id)) {
    const reviewed = tokenPlanManualModelDescriptor(model.model_id);
    return reviewed.version === model.version ? reviewed : model;
  }
  const reviewed = tokenPlanVisionModels.get(model.model_id);
  if (!reviewed || reviewed.version !== model.version ||
      (model.catalog_status === undefined && model.capabilities.includes("vision") && model.input_modalities.includes("image"))) return model;
  if (!model.capabilities.includes("text")) return reviewed;
  return {
    ...reviewed,
    ...(model.vision_override === undefined ? {} : {vision_override: model.vision_override}),
    ...(model.listed_image_input === undefined ? {} : {listed_image_input: model.listed_image_input}),
    ...(model.context_window_tokens === undefined ? {} : { context_window_tokens: model.context_window_tokens }),
    ...(model.reasoning_capability === undefined ? {} : { reasoning_capability: model.reasoning_capability }),
    ...(model.capability_observations === undefined ? {} : { capability_observations: model.capability_observations }),
  };
}

function loadProfile(profile: SafeProviderProfileV4, template: ProviderTemplate): SafeProviderProfileV4 {
  const current = template.provider_id === "aliyun-token-plan" && profile.provider_id === template.provider_id
    ? { ...profile, models: profile.models.map(model => upgradeTokenPlanModel(model, profile)) }
    : profile;
  const validated = assertProfileMatchesProviderTemplate(current, template);
  if (template.template_id === "dashscope-media") {
    const addedVision = new Set(template.profile_defaults.models.filter(row =>
      row.capabilities.includes("vision") && !["qwen3.8-max", "qwen3.5-plus-2026-02-15"].includes(row.model_id),
    ).map(row => row.model_id));
    const newPresets = new Set([
      "qwen3.7-max-2026-06-08", "glm-5.4", "deepseek-v4.1-flash-1214",
      "qwen-image-3.0", "qwen-image-3.0-pro", "qwen-image-2.1-pro", "qwen-image-2.1-turbo",
      "wan3.0-video", "wan3.0-video-prime",
    ]);
    const prime = template.profile_defaults.models.find(row => row.model_id === "happywan-prime");
    const models = validated.models.map(row => prime && row.model_id === prime.model_id
      ? { ...row, parameter_schema: prime.parameter_schema } : row);
    const audio = new Set(template.profile_defaults.models.filter(row =>
      row.capabilities.includes("speech") || row.capabilities.includes("transcription"),
    ).map(row => row.model_id));
    const partner = (id: string) => bailianPartnerVideoIds.includes(id);
    const previous = addNewPresetsToFactoryList(models, template, partner);
    if (previous !== models) return { ...validated, models: previous };
    // Match earlier factory catalogs exactly, without restoring curated deletions.
    for (const added of [
      () => false,
      (id: string) => newPresets.has(id),
      (id: string) => newPresets.has(id) || isHappyWanModelId(id),
      (id: string) => newPresets.has(id) || addedVision.has(id),
      (id: string) => newPresets.has(id) || addedVision.has(id) || isHappyWanModelId(id),
      (id: string) => addedVision.has(id),
      isHappyWanModelId,
    ]) {
      const upgraded = addNewPresetsToFactoryList(models, template, id => partner(id) || audio.has(id) || added(id));
      if (upgraded !== models) return { ...validated, models: upgraded };
    }
    return { ...validated, models };
  }
  if (!["volcengine-ark-media", "volcengine-agent-plan"].includes(template.template_id)) return validated;
  const reviewed = new Map(template.profile_defaults.models.map((model) => [model.model_id, model]));
  const models = validated.models.map(model => {
    const preset = reviewed.get(model.model_id);
    if (!model.catalog_status && preset?.capabilities.includes("video") && preset.input_modalities.includes("video") &&
        !model.input_modalities.includes("video")) return { ...model, input_modalities: preset.input_modalities };
    if (!preset) return model;
    if (model.catalog_status === "pending") return preset;
    return template.template_id === "volcengine-agent-plan" &&
      isArkAgentPlanVisionModel(model.model_id) ? promoteArkAgentPlanModel(model, preset) : model;
  });
  if (template.template_id === "volcengine-ark-media") return { ...validated, models };
  // Compare with each shipped factory list, removing new presets in reverse release order.
  const additions = new Set<string>();
  for (const id of ["deepseek-v4.1-flash-1214", "minimax-m4", "glm-5.4"]) {
    additions.add(id);
    const upgraded = addNewPresetsToFactoryList(models, template, modelId => additions.has(modelId));
    if (upgraded !== models) return { ...validated, models: upgraded };
  }
  return { ...validated, models };
}

// Membership edits and refreshes sort the selected models. Only the original ordered factory list
// receives new presets, so reopening settings never restores a model removed in the editor.
function addNewPresetsToFactoryList(
  models: readonly ModelDescriptor[],
  template: ProviderTemplate,
  isNewPreset: (modelId: string) => boolean,
): readonly ModelDescriptor[] {
  const previous = template.profile_defaults.models.filter(row => !isNewPreset(row.model_id));
  if (models.length !== previous.length || !previous.every((row, index) => row.model_id === models[index]?.model_id)) return models;
  const configured = new Map(models.map(row => [row.model_id, row]));
  return template.profile_defaults.models.map(row => configured.get(row.model_id) ?? row);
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
