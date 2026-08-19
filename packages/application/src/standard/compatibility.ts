import type { ProviderProfileId } from "@onepix/domain";

import {
  capabilitySelectionSchema,
  type CapabilitySelection,
} from "../capability.js";
import { resolveLegacyCapabilitySelection } from "../capability-compatibility.js";
import { legacyStandardInputSchema } from "./legacy.js";
import { standardInputSchema, type StandardInputV2 } from "./contracts.js";

interface RetainedModel {
  readonly capabilities: readonly string[];
  readonly model_id: string;
  readonly verified: boolean;
}

interface RetainedProfile {
  readonly enabled: boolean;
  readonly models: readonly RetainedModel[];
  readonly profile_id: ProviderProfileId;
  readonly provider_id: string;
}

export interface StandardV1RetainedSnapshot {
  readonly defaults: {
    readonly image?: CapabilitySelection | undefined;
    readonly speech?: CapabilitySelection | undefined;
    readonly text?: CapabilitySelection | undefined;
    readonly video?: CapabilitySelection | undefined;
    readonly workflow?: CapabilitySelection | undefined;
  };
  readonly profiles: readonly RetainedProfile[];
}

interface RetainedWorkflowCatalogEntry {
  readonly profile_id: ProviderProfileId;
  readonly workflow: {
    readonly capabilities: readonly string[];
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id: string;
  };
}

export interface StandardV1VisualRecoveryContext {
  readonly category: "image" | "static" | "video";
  readonly media_workflow: string | null;
  readonly workflow_catalog: readonly RetainedWorkflowCatalogEntry[];
}

export function recoverStandardInputV1(
  value: unknown,
  snapshot: StandardV1RetainedSnapshot,
  visualContext?: StandardV1VisualRecoveryContext,
): StandardInputV2 {
  const legacy = legacyStandardInputSchema.parse(value);
  const textSelection = resolveDefault(snapshot, "text");
  const speechSelection = legacy.speech.mode === "workflow"
    ? resolveLegacyCapabilitySelection(legacy.speech.selection, snapshot, "speech")
    : resolveDefault(snapshot, "speech");
  const visualSelection = visualContext?.category === "static"
    ? { mode: "none" as const }
    : "provider_id" in legacy.visual
      ? resolveLegacyVisualSelection(
        legacy.visual,
        snapshot,
        visualContext?.category,
      )
      : resolvePromptOnlyVisual(snapshot, visualContext);
  const speech = {
    reference_audio: legacy.speech.reference_audio,
    selection: speechSelection,
    speed: legacy.speech.speed,
    voice_id: legacy.speech.voice_id,
    mode: legacy.speech.mode === "workflow"
      ? "workflow" as const
      : "direct" as const,
  };
  const recovered = standardInputSchema.parse({
    ...legacy,
    schema_version: 2,
    speech,
    text_selection: textSelection,
    visual: {
      ...visualSelection,
      max_prompt_words: legacy.visual.max_prompt_words,
      min_prompt_words: legacy.visual.min_prompt_words,
    },
  });
  return deepFreeze(recovered);
}

function resolveDefault(
  snapshot: StandardV1RetainedSnapshot,
  capability: "speech" | "text",
): CapabilitySelection {
  const selection = snapshot.defaults[capability];
  if (selection === undefined) throw new Error("UNRESOLVED_LEGACY_SELECTION");
  return resolveLegacyCapabilitySelection(
    legacySelection(selection),
    snapshot,
    capability,
  );
}

function resolvePromptOnlyVisual(
  snapshot: StandardV1RetainedSnapshot,
  context: StandardV1VisualRecoveryContext | undefined,
): CapabilitySelection {
  if (
    context === undefined ||
    context.category === "static" ||
    context.media_workflow === null
  ) {
    throw new Error("UNRESOLVED_LEGACY_SELECTION");
  }
  const matches = new Map<string, CapabilitySelection>();
  for (const entry of context.workflow_catalog) {
    const workflow = entry.workflow;
    if (
      workflow.workflow_id !== context.media_workflow ||
      !workflow.capabilities.includes(context.category)
    ) {
      continue;
    }
    const exact = resolveLegacyCapabilitySelection({
      model_id: workflow.model_id,
      provider_id: workflow.provider_id,
      workflow_id: workflow.workflow_id,
    }, snapshot, "workflow");
    if (exact.profile_id !== entry.profile_id) {
      throw new Error("UNRESOLVED_LEGACY_SELECTION");
    }
    matches.set(selectionKey(exact), exact);
  }
  if (matches.size === 0) throw new Error("UNRESOLVED_LEGACY_SELECTION");
  if (matches.size !== 1) throw new Error("AMBIGUOUS_LEGACY_SELECTION");
  return [...matches.values()][0]!;
}

function resolveLegacyVisualSelection(
  visual: {
    readonly model_id: string;
    readonly provider_id: string;
    readonly workflow_id?: string | undefined;
  },
  snapshot: StandardV1RetainedSnapshot,
  capability?: "image" | "static" | "video",
): CapabilitySelection {
  const selection = {
    model_id: visual.model_id,
    provider_id: visual.provider_id,
    ...(visual.workflow_id === undefined
      ? {}
      : { workflow_id: visual.workflow_id }),
  };
  if (visual.workflow_id !== undefined) {
    return resolveLegacyCapabilitySelection(selection, snapshot, "workflow");
  }
  if (capability === "static") {
    throw new Error("UNRESOLVED_LEGACY_SELECTION");
  }
  if (capability !== undefined) {
    return resolveLegacyCapabilitySelection(selection, snapshot, capability);
  }
  const matches = new Map<string, CapabilitySelection>();
  for (const capability of ["image", "video"] as const) {
    try {
      const exact = resolveLegacyCapabilitySelection(
        selection,
        snapshot,
        capability,
      );
      matches.set(selectionKey(exact), exact);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "UNRESOLVED_LEGACY_SELECTION"
      ) {
        continue;
      }
      throw error;
    }
  }
  if (matches.size === 0) throw new Error("UNRESOLVED_LEGACY_SELECTION");
  if (matches.size !== 1) throw new Error("AMBIGUOUS_LEGACY_SELECTION");
  return [...matches.values()][0]!;
}

function selectionKey(selection: CapabilitySelection): string {
  return JSON.stringify([
    selection.profile_id,
    selection.provider_id,
    selection.model_id,
    selection.workflow_id ?? null,
  ]);
}

function legacySelection(selectionValue: CapabilitySelection) {
  const selection = capabilitySelectionSchema.parse(selectionValue);
  return Object.freeze({
    model_id: selection.model_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}
