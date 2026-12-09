import {
  rendererCapabilityCatalogValueSchema,
} from "@onepix/contracts";
import { isProviderModelAvailableForScope } from "@onepix/model-ports";
import type {
  ProviderCapability,
  ProviderConfigSnapshot,
  ProviderTemplate,
  WorkflowCatalogEntry,
} from "@onepix/model-ports";
import {
  directTtsProtocolBindingForProfile,
  providerTemplateById,
  resolveModelCapability,
  type DirectTtsProtocolBinding,
} from "@onepix/provider-adapters";

const directCapabilities = new Set<ProviderCapability>([
  "image",
  "speech",
  "text",
  "transcription",
  "video",
  "vision",
]);

export function projectRendererCapabilityCatalog(
  snapshot: ProviderConfigSnapshot,
  workflows: readonly WorkflowCatalogEntry[],
  templateById: (templateId: string) => ProviderTemplate = providerTemplateById,
) {
  const entries: Record<string, unknown>[] = [];
  const directProfiles = snapshot.profiles.filter((profile) =>
    templateById(profile.template_id).invocation_scopes.includes("direct")
  );
  const profilesById = new Map(directProfiles.map(profile => [profile.profile_id, profile]));
  for (const profile of directProfiles) {
    const directTts = directTtsBinding(profile);
    for (const model of profile.models) {
      if (!isProviderModelAvailableForScope(profile, model.model_id, "direct")) continue;
      if (model.capabilities.includes("workflow") || model.catalog_status === "pending") continue;
      const planningCapability = model.capabilities.includes("text")
        ? resolveModelCapability(profile, model, "json_object")
        : undefined;
      for (const capability of model.capabilities) {
        if (!directCapabilities.has(capability)) continue;
        entries.push({
          alias: profile.alias,
          capability,
          ...(capability === "text" ? {
            planning_capability: planningCapability,
            supports_structured_json: planningCapability === "supported",
          } : {}),
          enabled: profile.enabled,
          model_display_name: model.model_id,
          model_id: model.model_id,
          profile_id: profile.profile_id,
          provider_display_name: profile.display_name,
          provider_id: profile.provider_id,
          verified: model.verified,
          ...(capability === "speech" && directTts !== undefined
            ? { voice_catalog: "profile-scoped" as const }
            : {}),
          ...(capability === "speech" &&
              directTts?.request_codec === "dashscope-token-plan-binary"
            ? {
                speech_speed: {
                  default: 1,
                  maximum: 1,
                  minimum: 1,
                },
              }
            : {}),
        });
      }
    }
    for (const workflow of workflows) {
      if (workflow.availability !== "ready") continue;
      const descriptor = workflow.descriptor;
      const model = profile.models.find((candidate) =>
        candidate.model_id === descriptor.model_id &&
        candidate.provider_id === descriptor.provider_id &&
        candidate.adapter.id === descriptor.adapter.id &&
        candidate.adapter.version === descriptor.adapter.version &&
        candidate.capabilities.includes("workflow")
      );
      if (model === undefined) continue;
      for (const capability of descriptor.capabilities) {
        entries.push({
          alias: profile.alias,
          capability,
          enabled: profile.enabled,
          model_display_name: descriptor.model_id,
          model_id: descriptor.model_id,
          profile_id: profile.profile_id,
          provider_display_name: profile.display_name,
          provider_id: profile.provider_id,
          verified: model.verified,
          workflow_display_name: descriptor.display_name,
          workflow_id: descriptor.workflow_id,
        });
      }
    }
  }
  entries.sort((left, right) => catalogSortKey(left).localeCompare(
    catalogSortKey(right),
    "en",
  ));
  return freeze(rendererCapabilityCatalogValueSchema.parse({
    defaults: Object.fromEntries(Object.entries(snapshot.defaults).filter(
      ([, selection]) => {
        const profile = selection && profilesById.get(selection.profile_id);
        return profile !== undefined && selection !== undefined && isProviderModelAvailableForScope(profile, selection.model_id, "direct");
      },
    )),
    entries,
  }));
}

function directTtsBinding(
  profile: ProviderConfigSnapshot["profiles"][number],
): DirectTtsProtocolBinding | undefined {
  try {
    const binding = directTtsProtocolBindingForProfile(profile);
    return binding.provider_id === profile.provider_id ? binding : undefined;
  } catch {
    return undefined;
  }
}

export function createE2eRendererCapabilityCatalog(
  snapshot?: ProviderConfigSnapshot,
) {
  const profile0 = "provider_profile_00000000000000000000000000";
  const profile1 = "provider_profile_00000000000000000000000001";
  const profile2 = "provider_profile_00000000000000000000000002";
  const profile5 = "provider_profile_00000000000000000000000005";
  const selection = (
    model_id: string,
    profile_id: string,
    provider_id: string,
  ) => ({ model_id, profile_id, provider_id });
  const entry = (
    alias: string,
    capability: ProviderCapability,
    model_id: string,
    profile_id: string,
    provider_display_name: string,
    provider_id: string,
  ) => ({
    alias,
    capability,
    ...(capability === "text" ? { planning_capability: "supported", supports_structured_json: true } : {}),
    enabled: true,
    model_display_name: model_id,
    model_id,
    profile_id,
    provider_display_name,
    provider_id,
    verified: true,
  });
  const offline = rendererCapabilityCatalogValueSchema.parse({
    defaults: {
      image: selection("wan2.7-image", profile1, "dashscope"),
      speech: selection("fixture", profile0, "deterministic"),
      text: selection("fixture", profile0, "deterministic"),
      video: selection("wan2.7-r2v-2026-06-12", profile2, "dashscope"),
      vision: selection("fixture", profile0, "deterministic"),
    },
    entries: [
      entry("Production", "image", "fixture", profile0, "Deterministic", "deterministic"),
      entry("Production", "speech", "fixture", profile0, "Deterministic", "deterministic"),
      entry("Production", "text", "fixture", profile0, "Deterministic", "deterministic"),
      entry("Production", "video", "fixture", profile0, "Deterministic", "deterministic"),
      entry("Production", "vision", "fixture", profile0, "Deterministic", "deterministic"),
      entry("Offline presenter", "image", "wan2.7-image", profile1, "DashScope", "dashscope"),
      entry("Offline animation", "video", "wan2.7-r2v-2026-06-12", profile2, "DashScope", "dashscope"),
      entry("Offline Image-to-Video", "video", "fixture-i2v", "provider_profile_00000000000000000000000003", "Fixture", "fixture"),
      entry("Offline Action Transfer", "video", "fixture-action-transfer", "provider_profile_00000000000000000000000004", "Fixture", "fixture"),
      entry("Staging", "speech", "fixture", profile5, "Deterministic", "deterministic"),
      entry("Staging", "text", "fixture", profile5, "Deterministic", "deterministic"),
    ],
  });
  if (snapshot === undefined) return freeze(offline);
  const configured = projectRendererCapabilityCatalog(snapshot, []);
  return freeze(rendererCapabilityCatalogValueSchema.parse({
    defaults: { ...offline.defaults, ...configured.defaults },
    entries: [...offline.entries, ...configured.entries],
  }));
}

function catalogSortKey(entry: Record<string, unknown>): string {
  return JSON.stringify([
    entry.profile_id,
    entry.capability,
    entry.model_id,
    entry.workflow_id ?? null,
  ]);
}

function freeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}
