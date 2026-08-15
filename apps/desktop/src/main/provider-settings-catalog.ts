import {
  migrateProviderSnapshotBody,
  providerConfigSnapshotBodySchema,
  type ProviderConfigSnapshotBody,
} from "@onepix/model-ports";
import {
  assertProfileMatchesTemplate,
  providerSnapshotMigrationCatalog,
} from "@onepix/provider-adapters";

export interface LoadedProviderSettingsCatalog {
  readonly body: ProviderConfigSnapshotBody;
  readonly changed: boolean;
}

type ProfileAuthority = (
  profile: ProviderConfigSnapshotBody["profiles"][number],
) => ProviderConfigSnapshotBody["profiles"][number];

export function loadProviderSettingsCatalog(
  value: unknown,
  assertProfile: ProfileAuthority = assertProfileMatchesTemplate,
): LoadedProviderSettingsCatalog {
  const canonical = providerConfigSnapshotBodySchema.safeParse(value);
  if (canonical.success) {
    return cloneAndFreeze({
      body: templateConsistentBody(
        canonical.data as ProviderConfigSnapshotBody,
        assertProfile,
      ),
      changed: false,
    });
  }
  return cloneAndFreeze({
    body: templateConsistentBody(
      migrateProviderSnapshotBody(value, providerSnapshotMigrationCatalog),
      assertProfile,
    ),
    changed: true,
  });
}

function templateConsistentBody(
  body: ProviderConfigSnapshotBody,
  assertProfile: ProfileAuthority,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles: body.profiles.map(assertProfile),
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
