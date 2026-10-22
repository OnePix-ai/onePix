import {
  providerConfigSnapshotBodySchema,
  type ProviderConfigSnapshotBody,
} from "@onepix/model-ports";
import { assertProfileMatchesTemplate, restoreReviewedTokenPlanJsonCapability } from "@onepix/provider-adapters";

type ProfileAuthority = (
  profile: ProviderConfigSnapshotBody["profiles"][number],
) => ProviderConfigSnapshotBody["profiles"][number];

export function loadProviderSettingsCatalog(
  value: unknown,
  assertProfile: ProfileAuthority = assertProfileMatchesTemplate,
): ProviderConfigSnapshotBody {
  const current = providerConfigSnapshotBodySchema.parse(value) as ProviderConfigSnapshotBody;
  return cloneAndFreeze(templateConsistentBody(
    current,
    assertProfile,
  ));
}

function templateConsistentBody(
  body: ProviderConfigSnapshotBody,
  assertProfile: ProfileAuthority,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles: body.profiles.map(value => {
      const profile = assertProfile(value);
      return profile.template_id === "aliyun-token-plan-personal"
        ? { ...profile, models: profile.models.map(restoreReviewedTokenPlanJsonCapability) }
        : profile;
    }),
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
