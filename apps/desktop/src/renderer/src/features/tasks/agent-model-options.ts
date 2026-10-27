import {
  agentExactModelSelectionSchema,
  type AgentCapability,
  type AgentCapabilityCatalogEntryV1,
  type AgentCapabilityCatalogV1,
  type AgentExactModelSelectionV1,
} from "@onepix/agent-contracts";
import type { AppLocale } from "../../localization/core.js";
import { localizedProviderAlias } from "../../localization/provider-names.js";

export interface AgentModelOption {
  readonly label: string;
  readonly selection: AgentExactModelSelectionV1;
  readonly value: string;
}

export interface AgentModelOptionGroup {
  readonly label: string;
  readonly options: readonly AgentModelOption[];
}

export function encodeAgentModelSelection(
  selection: AgentExactModelSelectionV1,
): string {
  return JSON.stringify(agentExactModelSelectionSchema.parse(selection));
}

export function decodeAgentModelSelection(value: string): AgentExactModelSelectionV1 | undefined {
  try {
    const parsed = agentExactModelSelectionSchema.safeParse(JSON.parse(value) as unknown);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function buildAgentModelOptionGroups(
  catalog: AgentCapabilityCatalogV1,
  capability: AgentCapability,
  planning = false,
  locale: AppLocale = "en-US",
): readonly AgentModelOptionGroup[] {
  const groups = new Map<string, AgentModelOption[]>();
  for (const entry of catalog) {
    if (!entry.capabilities.includes(capability) || (planning && entry.workflow !== undefined)) {
      continue;
    }
    const groupLabel = localizedProviderAlias({ ...entry, display_name: entry.provider_display_name }, locale);
    const options = groups.get(groupLabel) ?? [];
    const selection = selectionForEntry(entry);
    options.push({
      label: entry.workflow === undefined
        ? entry.model_display_name
        : `${entry.model_display_name} · ${entry.workflow.display_name}`,
      selection,
      value: encodeAgentModelSelection(selection),
    });
    groups.set(groupLabel, options);
  }
  return [...groups.entries()].map(([label, options]) => ({
    label,
    options: Object.freeze(options),
  }));
}

export function isAgentModelSelectionAvailable(
  catalog: AgentCapabilityCatalogV1,
  selection: AgentExactModelSelectionV1 | undefined,
  capability: AgentCapability,
  planning = false,
): boolean {
  if (selection === undefined) return false;
  return catalog.some((entry) =>
    entry.profile_id === selection.profile_id &&
    entry.provider_id === selection.provider_id &&
    entry.model_id === selection.model_id &&
    entry.workflow?.workflow_id === selection.workflow_id &&
    entry.capabilities.includes(capability) &&
    (!planning || entry.workflow === undefined && entry.planning_capability === "supported")
  );
}

export function isAgentModelSelectionCandidate(
  catalog: AgentCapabilityCatalogV1,
  selection: AgentExactModelSelectionV1 | undefined,
  capability: AgentCapability,
  planning = false,
): boolean {
  const entry = findAgentModelCatalogEntry(catalog, selection);
  return entry !== undefined && entry.capabilities.includes(capability) &&
    (!planning || entry.workflow === undefined);
}

export function findAgentModelCatalogEntry(
  catalog: AgentCapabilityCatalogV1,
  selection: AgentExactModelSelectionV1 | undefined,
): AgentCapabilityCatalogEntryV1 | undefined {
  if (selection === undefined) return undefined;
  return catalog.find((entry) =>
    entry.profile_id === selection.profile_id &&
    entry.provider_id === selection.provider_id &&
    entry.model_id === selection.model_id &&
    entry.workflow?.workflow_id === selection.workflow_id
  );
}

function selectionForEntry(entry: AgentCapabilityCatalogEntryV1): AgentExactModelSelectionV1 {
  return agentExactModelSelectionSchema.parse({
    model_id: entry.model_id,
    profile_id: entry.profile_id,
    provider_id: entry.provider_id,
    ...(entry.workflow === undefined ? {} : { workflow_id: entry.workflow.workflow_id }),
  });
}
