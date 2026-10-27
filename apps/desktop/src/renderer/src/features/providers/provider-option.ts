import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "@onepix/application";
import type { RendererCapabilityCatalogEntry } from "@onepix/contracts";
import type { ProviderCapability } from "@onepix/model-ports";
import type { AppLocale } from "../../localization/core.js";
import { localizedProviderAlias } from "../../localization/provider-names.js";

export type { RendererCapabilityCatalogEntry } from "@onepix/contracts";

export function providerOptionKey(selection: CapabilitySelection): string {
  const parsed = capabilitySelectionSchema.parse(selection);
  return JSON.stringify([
    parsed.profile_id,
    parsed.provider_id,
    parsed.model_id,
    parsed.workflow_id ?? null,
  ]);
}

export function providerOptionSelection(
  entry: RendererCapabilityCatalogEntry,
): CapabilitySelection {
  return capabilitySelectionSchema.parse({
    model_id: entry.model_id,
    profile_id: entry.profile_id,
    provider_id: entry.provider_id,
    ...(entry.workflow_id === undefined
      ? {}
      : { workflow_id: entry.workflow_id }),
  });
}

export function providerOptionGroupLabel(
  entry: RendererCapabilityCatalogEntry,
  locale: AppLocale = "en-US",
): string {
  return localizedProviderAlias({ ...entry, display_name: entry.provider_display_name }, locale);
}

export function providerOptionModelLabel(
  entry: RendererCapabilityCatalogEntry,
): string {
  return [entry.model_display_name, entry.workflow_display_name]
    .filter((value): value is string => value !== undefined)
    .join(" · ");
}

export function eligibleProviderOptions(
  entries: readonly RendererCapabilityCatalogEntry[],
  capability: ProviderCapability | readonly ProviderCapability[],
): readonly RendererCapabilityCatalogEntry[] {
  const capabilities = Array.isArray(capability) ? capability : [capability];
  const eligible = entries.filter((entry) =>
    capabilities.includes(entry.capability) && entry.enabled && (entry.verified || entry.capability === "text")
  );
  const unique = new Map<string, RendererCapabilityCatalogEntry>();
  for (const entry of eligible) {
    const key = providerOptionKey(providerOptionSelection(entry));
    if (!unique.has(key)) unique.set(key, entry);
  }
  return [...unique.values()];
}

export interface ProviderOptionGroup {
  readonly key: string;
  readonly label: string;
  readonly options: readonly RendererCapabilityCatalogEntry[];
}

export function groupEligibleProviderOptions(
  entries: readonly RendererCapabilityCatalogEntry[],
  capability: ProviderCapability | readonly ProviderCapability[],
  locale: AppLocale = "en-US",
): readonly ProviderOptionGroup[] {
  const groups = new Map<string, {
    label: string;
    options: RendererCapabilityCatalogEntry[];
  }>();
  for (const entry of eligibleProviderOptions(entries, capability)) {
    const current = groups.get(entry.profile_id);
    if (current === undefined) {
      groups.set(entry.profile_id, {
        label: providerOptionGroupLabel(entry, locale),
        options: [entry],
      });
    } else {
      current.options.push(entry);
    }
  }
  return [...groups.entries()].map(([key, group]) => ({
    key,
    label: group.label,
    options: group.options,
  }));
}

export function assertProviderSelectionAvailable(
  entries: readonly RendererCapabilityCatalogEntry[],
  selection: Pick<
    CapabilitySelection,
    "model_id" | "profile_id" | "provider_id" | "workflow_id"
  >,
  capabilities: readonly ProviderCapability[],
): CapabilitySelection {
  const parsed = capabilitySelectionSchema.parse({
    model_id: selection.model_id,
    profile_id: selection.profile_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  });
  const key = providerOptionKey(parsed);
  const matches = entries.filter((entry) =>
    capabilities.includes(entry.capability) &&
    entry.enabled &&
    entry.verified &&
    providerOptionKey(providerOptionSelection(entry)) === key
  );
  if (matches.length === 0) {
    throw new TypeError("Provider selection is unavailable");
  }
  return parsed;
}

export function isProfileScopedVoiceSelection(
  entries: readonly RendererCapabilityCatalogEntry[],
  selection: CapabilitySelection | undefined,
): boolean {
  if (selection === undefined) return false;
  const key = providerOptionKey(selection);
  const matches = entries.filter((entry) =>
    entry.capability === "speech" &&
    entry.enabled &&
    entry.verified &&
    providerOptionKey(providerOptionSelection(entry)) === key
  );
  return matches.length === 1 && matches[0]?.voice_catalog === "profile-scoped";
}

export function speechSpeedPolicyForSelection(
  entries: readonly RendererCapabilityCatalogEntry[],
  selection: CapabilitySelection | undefined,
): RendererCapabilityCatalogEntry["speech_speed"] {
  if (selection === undefined) return undefined;
  const key = providerOptionKey(selection);
  const matches = entries.filter((entry) =>
    entry.capability === "speech" &&
    entry.enabled &&
    entry.verified &&
    providerOptionKey(providerOptionSelection(entry)) === key
  );
  return matches.length === 1 ? matches[0]?.speech_speed : undefined;
}

export function resolveSpeechSpeedForSelection(
  entries: readonly RendererCapabilityCatalogEntry[],
  selection: CapabilitySelection | undefined,
  requested: number | undefined,
): number | undefined {
  const policy = speechSpeedPolicyForSelection(entries, selection);
  if (policy === undefined) return requested;
  return requested !== undefined &&
      requested >= policy.minimum && requested <= policy.maximum
    ? requested
    : policy.default;
}
