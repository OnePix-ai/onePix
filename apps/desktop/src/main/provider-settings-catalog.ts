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

export function loadProviderSettingsCatalog(
  value: unknown,
): LoadedProviderSettingsCatalog {
  const canonical = providerConfigSnapshotBodySchema.safeParse(value);
  if (canonical.success) {
    return cloneAndFreeze({
      body: templateConsistentBody(
        canonical.data as ProviderConfigSnapshotBody,
      ),
      changed: false,
    });
  }
  return cloneAndFreeze({
    body: templateConsistentBody(
      migrateProviderSnapshotBody(value, providerSnapshotMigrationCatalog),
    ),
    changed: true,
  });
}

function templateConsistentBody(
  body: ProviderConfigSnapshotBody,
): ProviderConfigSnapshotBody {
  return providerConfigSnapshotBodySchema.parse({
    ...body,
    profiles: body.profiles.map(assertProfileMatchesTemplate),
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
