import {
  modelDescriptorSchema,
  isRetiredArkEmbeddingDescriptor,
  providerConfigSnapshotBodySchema,
  providerProfileIdSchema,
  type ProviderConfigSnapshotBody,
} from "@onepix/model-ports";
import { z } from "zod";
import {
  assertProfileMatchesTemplate,
  normalizeModelCapabilityEvidence,
  normalizeTokenPlanModelParameterSchemas,
} from "@onepix/provider-adapters";

type ProfileAuthority = (
  profile: ProviderConfigSnapshotBody["profiles"][number],
) => ProviderConfigSnapshotBody["profiles"][number];

export function loadProviderSettingsCatalog(
  value: unknown,
  assertProfile: ProfileAuthority = assertProfileMatchesTemplate,
): ProviderConfigSnapshotBody {
  const current = providerConfigSnapshotBodySchema.parse(
    retireUnusedArkEmbedding(value),
  ) as ProviderConfigSnapshotBody;
  return cloneAndFreeze(templateConsistentBody(
    current,
    assertProfile,
  ));
}

const retiredEmbeddingDefault = z.object({
  provider_id: z.literal("volcengine-agent-plan"),
  profile_id: providerProfileIdSchema,
  model_id: z.literal("doubao-embedding-vision"),
}).strict();

/** Retire only the unused descriptor shipped in the prior catalog, before strict current-schema parsing. */
function retireUnusedArkEmbedding(value: unknown): unknown {
  if (!record(value) || value.schema_version !== 6 || !Array.isArray(value.profiles)) return value;
  const retiredProfiles = new Set<string>();
  const profiles = value.profiles.map(profile => {
    if (!record(profile) || profile.provider_id !== "volcengine-agent-plan" ||
      profile.template_id !== "volcengine-agent-plan" || !Array.isArray(profile.models)) return profile;
    if (profile.models.filter(model => record(model) && model.model_id === "doubao-embedding-vision").length !== 1) return profile;
    const models = profile.models.filter(model => {
      if (!record(model) || model.model_id !== "doubao-embedding-vision") return true;
      // Validate all other descriptor fields and reject unknown keys instead of hiding malformed saved data.
      const checked = modelDescriptorSchema.safeParse(model);
      if (!checked.success || !isRetiredArkEmbeddingDescriptor(checked.data)) return true;
      const profileId = providerProfileIdSchema.safeParse(profile.profile_id);
      if (!profileId.success) return true;
      retiredProfiles.add(profileId.data);
      return false;
    });
    return models.length === profile.models.length ? profile : { ...profile, models };
  });
  if (retiredProfiles.size === 0) return value;
  const defaults = record(value.defaults) ? value.defaults : undefined;
  const selected = retiredEmbeddingDefault.safeParse(defaults?.embedding);
  if (!defaults || !selected.success || !retiredProfiles.has(selected.data.profile_id)) return { ...value, profiles };
  const { embedding: _retired, ...remainingDefaults } = defaults;
  return { ...value, profiles, defaults: remainingDefaults };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function templateConsistentBody(
  body: ProviderConfigSnapshotBody,
  assertProfile: ProfileAuthority,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles: body.profiles.map(value => normalizeModelCapabilityEvidence(
      normalizeTokenPlanModelParameterSchemas(assertProfile(value)),
    )),
  }) as ProviderConfigSnapshotBody;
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
