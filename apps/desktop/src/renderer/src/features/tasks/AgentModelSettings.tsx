import type {
  AgentAvailabilityV1,
} from "@onepix/contracts";
import {
  agentModelOverridesV1Schema,
  type AgentCapability,
  type AgentExactModelSelectionV1,
  type AgentModelOverridesV1,
} from "@onepix/agent-contracts";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  buildAgentModelOptionGroups,
  decodeAgentModelSelection,
  encodeAgentModelSelection,
  findAgentModelCatalogEntry,
  isAgentModelSelectionAvailable,
} from "./agent-model-options.js";

const executionCapabilities = [
  "text",
  "vision",
  "image",
  "video",
  "speech",
  "transcription",
] as const satisfies readonly AgentCapability[];

type AvailableAgent = Extract<AgentAvailabilityV1, { readonly available: true }>;

interface AgentModelSettingsProps {
  readonly availability: AvailableAgent;
  readonly disabled?: boolean;
  readonly modelOverrides?: AgentModelOverridesV1;
  readonly onChange: (modelOverrides: AgentModelOverridesV1 | undefined) => void;
}

export function effectivePlanningSelection(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverridesV1 | undefined,
): AgentExactModelSelectionV1 | undefined {
  return modelOverrides?.planning ?? availability.planning_default;
}

export function isEffectivePlanningSelectionValid(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverridesV1 | undefined,
): boolean {
  const selection = effectivePlanningSelection(availability, modelOverrides);
  if (selection === undefined) return false;
  return isAgentModelSelectionAvailable(
    availability.capability_catalog,
    selection,
    "text",
    true,
  );
}

export function areAgentModelSelectionsValid(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverridesV1 | undefined,
): boolean {
  if (!isEffectivePlanningSelectionValid(availability, modelOverrides)) return false;
  return executionCapabilities.every((capability) => {
    const explicit = modelOverrides?.execution?.[capability];
    return explicit === undefined || isAgentModelSelectionAvailable(
      availability.capability_catalog,
      explicit,
      capability,
      false,
    );
  });
}

export function AgentModelSettings({
  availability,
  disabled = false,
  modelOverrides,
  onChange,
}: AgentModelSettingsProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <details className="agent-model-settings">
      <summary>{t("agent.modelSettings.label")}</summary>
      <div className="agent-model-settings__fields">
        <AgentModelSelect
          availability={availability}
          capability="text"
          disabled={disabled}
          label={t("agent.modelSettings.planning")}
          modelOverrides={modelOverrides}
          onChange={onChange}
          planning
        />
        {executionCapabilities.map((capability) => (
          <AgentModelSelect
            availability={availability}
            capability={capability}
            disabled={disabled}
            key={capability}
            label={t(`agent.modelSettings.${capability}`)}
            modelOverrides={modelOverrides}
            onChange={onChange}
          />
        ))}
      </div>
    </details>
  );
}

interface AgentModelSelectProps {
  readonly availability: AvailableAgent;
  readonly capability: AgentCapability;
  readonly disabled: boolean;
  readonly label: string;
  readonly modelOverrides: AgentModelOverridesV1 | undefined;
  readonly onChange: (modelOverrides: AgentModelOverridesV1 | undefined) => void;
  readonly planning?: boolean;
}

function AgentModelSelect({
  availability,
  capability,
  disabled,
  label,
  modelOverrides,
  onChange,
  planning = false,
}: AgentModelSelectProps): React.JSX.Element {
  const { t } = useI18n();
  const explicit = planning
    ? modelOverrides?.planning
    : modelOverrides?.execution?.[capability];
  const fallback = planning
    ? availability.planning_default
    : availability.capability_defaults[capability];
  const explicitAvailable = explicit === undefined || isAgentModelSelectionAvailable(
    availability.capability_catalog,
    explicit,
    capability,
    planning,
  );
  const selectionValid = planning
    ? isEffectivePlanningSelectionValid(availability, modelOverrides)
    : explicitAvailable;
  const fallbackEntry = findAgentModelCatalogEntry(availability.capability_catalog, fallback);
  const emptyLabel = fallbackEntry !== undefined && isAgentModelSelectionAvailable(
    availability.capability_catalog,
    fallback,
    capability,
    planning,
  )
    ? t("agent.modelSettings.settingsDefault", { model: optionLabel(fallbackEntry) })
    : t("agent.modelSettings.noDefault");
  const value = explicit === undefined ? "" : encodeAgentModelSelection(explicit);
  const groups = buildAgentModelOptionGroups(availability.capability_catalog, capability, planning);
  const errorId = `agent-model-${planning ? "planning" : capability}-error`;

  return (
    <label className="field-label">
      <span>{label}</span>
      <select
        aria-describedby={selectionValid ? undefined : errorId}
        aria-invalid={!selectionValid || undefined}
        disabled={disabled}
        onChange={(event) => {
          const next = event.currentTarget.value.length === 0
            ? undefined
            : decodeAgentModelSelection(event.currentTarget.value);
          if (event.currentTarget.value.length > 0 && next === undefined) return;
          onChange(updateModelOverrides(modelOverrides, capability, next, planning));
        }}
        value={value}
      >
        <option value="">{emptyLabel}</option>
        {!explicitAvailable && explicit !== undefined ? (
          <option disabled value={value}>{t("agent.modelSettings.unavailable")}</option>
        ) : null}
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {!selectionValid ? (
        <span className="error-text" id={errorId} role="alert">
          {planning && explicit === undefined && fallback === undefined
            ? t("agent.modelSettings.planningRequired")
            : t("agent.modelSettings.invalid")}
        </span>
      ) : null}
    </label>
  );
}

function optionLabel(entry: {
  readonly model_display_name: string;
  readonly workflow?: { readonly display_name: string } | undefined;
}): string {
  return entry.workflow === undefined
    ? entry.model_display_name
    : `${entry.model_display_name} · ${entry.workflow.display_name}`;
}

function updateModelOverrides(
  current: AgentModelOverridesV1 | undefined,
  capability: AgentCapability,
  selection: AgentExactModelSelectionV1 | undefined,
  planning: boolean,
): AgentModelOverridesV1 | undefined {
  if (planning) {
    const candidate = {
      schema_version: 1 as const,
      ...(selection === undefined ? {} : { planning: selection }),
      ...(current?.execution === undefined ? {} : { execution: current.execution }),
    };
    return candidate.planning === undefined && candidate.execution === undefined
      ? undefined
      : agentModelOverridesV1Schema.parse(candidate);
  }
  const execution = { ...current?.execution };
  if (selection === undefined) delete execution[capability];
  else execution[capability] = selection;
  const candidate = {
    schema_version: 1 as const,
    ...(current?.planning === undefined ? {} : { planning: current.planning }),
    ...(Object.keys(execution).length === 0 ? {} : { execution }),
  };
  return candidate.planning === undefined && candidate.execution === undefined
    ? undefined
    : agentModelOverridesV1Schema.parse(candidate);
}
