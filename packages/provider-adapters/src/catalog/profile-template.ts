import {
  providerAliasSchema,
  providerProfileIdSchema,
  safeProviderProfileV4Schema,
  type ProviderProfileV3,
  type ProviderSnapshotMigrationCatalog,
  type ProviderTemplate,
  type ProviderTemplateId,
  type SafeProviderProfileV4,
} from "@onepix/model-ports";

import {
  listProviderTemplates,
  providerTemplateById,
} from "./provider-templates.js";

export interface CreateProfileFromTemplateInput {
  readonly alias: string;
  readonly profile_id: string;
  readonly template_id: ProviderTemplateId | string;
}

export function createProfileFromTemplate(
  input: CreateProfileFromTemplateInput,
): SafeProviderProfileV4 {
  const template = providerTemplateById(input.template_id);
  const parsed = safeProviderProfileV4Schema.parse({
    ...template.profile_defaults,
    alias: providerAliasSchema.parse(input.alias),
    config: {},
    display_name: template.display_name,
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
    if (!matchesTemplateIdentity(parsed, template)) throw profileMismatch();
    return cloneAndFreeze(parsed);
  } catch {
    throw profileMismatch();
  }
}

export const providerSnapshotMigrationCatalog: ProviderSnapshotMigrationCatalog =
  Object.freeze({
    resolve(profile: ProviderProfileV3) {
      const providerMatches = listProviderTemplates().filter(
        (template) => template.provider_id === profile.provider_id,
      );
      const adapterMatches = listProviderTemplates().filter((template) =>
        sameAdapter(template.profile_defaults.adapter, profile.adapter)
      );
      const matches = providerMatches.filter((template) =>
        adapterMatches.includes(template) &&
        template.profile_defaults.credential_kind === profile.credential_kind &&
        template.profile_defaults.endpoint.kind === profile.endpoint.kind
      );
      if (matches.length === 1) return migrationIdentity(matches[0]!);
      const partialMatches = new Set([...providerMatches, ...adapterMatches]);
      if (partialMatches.size > 1) {
        throw new TypeError("Ambiguous legacy provider identity");
      }
      throw new TypeError("Unknown legacy provider identity");
    },
  });

function matchesTemplateIdentity(
  profile: SafeProviderProfileV4,
  template: ProviderTemplate,
): boolean {
  return profile.template_version === template.template_version &&
    profile.provider_id === template.provider_id &&
    profile.display_name === template.display_name &&
    sameAdapter(profile.adapter, template.profile_defaults.adapter) &&
    profile.credential_kind === template.profile_defaults.credential_kind &&
    profile.endpoint.kind === template.profile_defaults.endpoint.kind;
}

function sameAdapter(
  left: Readonly<{ id: string; version: string }>,
  right: Readonly<{ id: string; version: string }>,
): boolean {
  return left.id === right.id && left.version === right.version;
}

function migrationIdentity(template: ProviderTemplate): Readonly<{
  display_name: string;
  template_id: ProviderTemplateId;
  template_version: number;
}> {
  return Object.freeze({
    display_name: template.display_name,
    template_id: template.template_id,
    template_version: template.template_version,
  });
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
