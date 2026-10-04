import type { CapabilitySelection } from "@onepix/application";
import type {
  RendererCapabilityCatalog,
  TaskCreationConfigurationV1,
  TaskCreationPresetV1,
  TaskCreationWarning,
} from "@onepix/contracts";
import type { ProviderCapability } from "@onepix/model-ports";

import {
  eligibleProviderOptions,
  providerOptionKey,
  providerOptionSelection,
} from "../providers/provider-option.js";

interface CapabilityRequirement {
  readonly capabilities: readonly ProviderCapability[];
  readonly selection: CapabilitySelection;
  readonly slot: TaskCreationSelectionSlot;
}

export type TaskCreationSelectionSlot =
  | "assets.analysis"
  | "assets.animation"
  | "assets.speech"
  | "assets.text"
  | "avatar.presenter"
  | "avatar.speech"
  | "avatar.text"
  | "avatar.video"
  | "motion.video"
  | "script.speech"
  | "script.text"
  | "script.visual"
  | "transfer.video";

export interface ResolvedTaskCreationPreset {
  readonly configuration: TaskCreationConfigurationV1 | undefined;
  readonly omittedSelections: readonly TaskCreationSelectionSlot[];
  readonly warnings: readonly TaskCreationWarning[];
}

export function resolveTaskCreationPreset(
  preset: TaskCreationPresetV1,
  catalog: RendererCapabilityCatalog,
): ResolvedTaskCreationPreset {
  const omittedSelections = requirements(preset.configuration).flatMap((requirement) => {
    const expected = providerOptionKey(requirement.selection);
    return eligibleProviderOptions(catalog.entries, requirement.capabilities)
      .some((entry) => providerOptionKey(providerOptionSelection(entry)) === expected)
      ? []
      : [requirement.slot];
  });
  if (omittedSelections.length === 0) {
    return Object.freeze({
      configuration: preset.configuration,
      omittedSelections: Object.freeze([]),
      warnings: Object.freeze([...preset.warnings]),
    });
  }
  const warnings = preset.warnings.includes("stale_capability_omitted")
    ? [...preset.warnings]
    : [...preset.warnings, "stale_capability_omitted" as const];
  return Object.freeze({
    configuration: sanitizeNestedSelections(preset.configuration, omittedSelections),
    omittedSelections: Object.freeze(omittedSelections),
    warnings: Object.freeze(warnings),
  });
}

export function resolveTaskCreationSelection({
  configured,
  fallback,
  omittedSelections,
  slot,
}: {
  readonly configured: CapabilitySelection | undefined;
  readonly fallback: CapabilitySelection | undefined;
  readonly omittedSelections: readonly TaskCreationSelectionSlot[];
  readonly slot: TaskCreationSelectionSlot;
}): CapabilitySelection | undefined {
  return omittedSelections.includes(slot) ? undefined : configured ?? fallback;
}

export function resolveTaskCreationParameters<T>({
  configured,
  current,
  parameters,
}: {
  readonly configured: CapabilitySelection;
  readonly current: CapabilitySelection | undefined;
  readonly parameters: T;
}): T | undefined {
  return current !== undefined &&
      providerOptionKey(current) === providerOptionKey(configured)
    ? parameters
    : undefined;
}

function requirements(
  configuration: TaskCreationConfigurationV1,
): readonly CapabilityRequirement[] {
  switch (configuration.kind) {
    case "script":
      return [
        { capabilities: ["text"], selection: configuration.text_selection, slot: "script.text" },
        ...(configuration.speech ? [{ capabilities: ["speech" as const], selection: configuration.speech.selection, slot: "script.speech" as const }] : []),
        ...(configuration.visual.mode === "provider"
          ? [{
            capabilities: ["image", "video"] as const,
            selection: configuration.visual.selection,
            slot: "script.visual" as const,
          }]
          : []),
      ];
    case "assets":
      return [
        { capabilities: ["vision"], selection: configuration.analysis_selection, slot: "assets.analysis" },
        { capabilities: ["text"], selection: configuration.text_selection, slot: "assets.text" },
        ...(configuration.speech ? [{ capabilities: ["speech" as const], selection: configuration.speech.selection, slot: "assets.speech" as const }] : []),
        ...(configuration.animation.mode === "provider"
          ? [{ capabilities: ["video"] as const, selection: configuration.animation.selection, slot: "assets.animation" as const }]
          : []),
      ];
    case "avatar":
      return [
        { capabilities: ["text"], selection: configuration.text_selection, slot: "avatar.text" },
        { capabilities: ["speech"], selection: configuration.speech.selection, slot: "avatar.speech" },
        { capabilities: ["video"], selection: configuration.video.selection, slot: "avatar.video" },
        ...(configuration.presenter === undefined
          ? []
          : [{ capabilities: ["image"] as const, selection: configuration.presenter.selection, slot: "avatar.presenter" as const }]),
      ];
    case "motion":
      return [{ capabilities: ["video"], selection: configuration.selection, slot: "motion.video" }];
    case "transfer":
      return [{ capabilities: ["video"], selection: configuration.selection, slot: "transfer.video" }];
  }
}

function sanitizeNestedSelections(
  configuration: TaskCreationConfigurationV1,
  omittedSelections: readonly TaskCreationSelectionSlot[],
): TaskCreationConfigurationV1 {
  if (
    configuration.kind === "script" &&
    configuration.visual.mode === "provider" &&
    omittedSelections.includes("script.visual")
  ) {
    const { max_prompt_words, min_prompt_words } = configuration.visual;
    return { ...configuration, visual: { max_prompt_words, min_prompt_words, mode: "none" } };
  }
  if (
    configuration.kind === "assets" &&
    configuration.animation.mode === "provider" &&
    omittedSelections.includes("assets.animation")
  ) {
    return { ...configuration, animation: { mode: "none" } };
  }
  if (
    configuration.kind === "avatar" &&
    omittedSelections.includes("avatar.presenter")
  ) {
    const { presenter: _presenter, ...rest } = configuration;
    return rest;
  }
  return configuration;
}
