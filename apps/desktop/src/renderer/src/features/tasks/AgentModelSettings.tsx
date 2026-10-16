import type {
  AgentAvailabilityV1,
} from "@onepix/contracts";
import {
  agentModelOverridesV2Schema,
  type AgentCapability,
  type AgentExactModelSelectionV1,
  type AgentModelOverrides,
} from "@onepix/agent-contracts";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useId, useState } from "react";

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
const AUTOMATIC_MODEL_VALUE = "__automatic__";

type AvailableAgent = Extract<AgentAvailabilityV1, { readonly available: true }>;

interface AgentModelSettingsProps {
  readonly availability: AvailableAgent;
  readonly disabled?: boolean;
  readonly modelOverrides?: AgentModelOverrides;
  readonly onChange: (modelOverrides: AgentModelOverrides | undefined) => void;
}

export function effectivePlanningSelection(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverrides | undefined,
): AgentExactModelSelectionV1 | undefined {
  return modelOverrides?.planning === null
    ? undefined
    : modelOverrides?.planning ?? availability.planning_default;
}

export function isEffectivePlanningSelectionValid(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverrides | undefined,
): boolean {
  const selection = effectivePlanningSelection(availability, modelOverrides);
  if (selection === undefined) {
    return buildAgentModelOptionGroups(
      availability.capability_catalog,
      "text",
      true,
    ).some(({ options }) => options.length > 0);
  }
  return isAgentModelSelectionAvailable(
    availability.capability_catalog,
    selection,
    "text",
    true,
  );
}

export function areAgentModelSelectionsValid(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverrides | undefined,
): boolean {
  if (!isEffectivePlanningSelectionValid(availability, modelOverrides)) return false;
  return executionCapabilities.every((capability) => {
    const explicit = modelOverrides?.execution?.[capability];
    if (capability === "text" && explicit === undefined && availability.capability_defaults.text !== undefined) {
      return isAgentModelSelectionAvailable(availability.capability_catalog, availability.capability_defaults.text, "text");
    }
    return explicit === undefined || explicit === null || isAgentModelSelectionAvailable(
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
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const chips = modelSelectionChips(availability, modelOverrides, t);

  return (
    <div className="agent-model-settings collapsible-settings">
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label={t("agent.modelSettings.label")}
        className="agent-model-settings__summary collapsible-settings__summary"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <span className="agent-model-settings__heading collapsible-settings__heading">
          <SlidersHorizontal aria-hidden="true" size={15} />
          {t("agent.modelSettings.label")}
        </span>
        <span className="agent-model-settings__chips collapsible-settings__chips">
          {chips.map((chip) => <span key={chip}>{chip}</span>)}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="agent-model-settings__chevron collapsible-settings__chevron"
          size={16}
        />
      </button>
      <div
        className="agent-model-settings__fields collapsible-settings__panel"
        hidden={!open}
        id={panelId}
      >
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
    </div>
  );
}

function modelSelectionChips(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverrides | undefined,
  t: ReturnType<typeof useI18n>["t"],
): readonly string[] {
  const selections: ReadonlyArray<readonly [string, AgentExactModelSelectionV1 | null, AgentCapability]> = [
    [
      t("agent.modelSettings.planning"),
      selectedModelValue(modelOverrides?.planning, availability.planning_default),
      "text",
    ],
    ...executionCapabilities.map((capability) => [
      t(`agent.modelSettings.${capability}`),
      selectedModelValue(
        modelOverrides?.execution?.[capability],
        availability.capability_defaults[capability],
      ),
      capability,
    ] as const),
  ];
  return selections.flatMap(([label, selection, capability]) => {
    if (selection === null) return [`${label} · ${t("agent.modelSettings.automatic")}`];
    const entry = findAgentModelCatalogEntry(availability.capability_catalog, selection);
    if (entry === undefined || capability === "text" && entry.supports_structured_json === false) return [`${label} · ${t("agent.modelSettings.unavailable")}`];
    return [`${label} · ${optionLabel(entry)}`];
  });
}

function selectedModelValue(
  explicit: AgentExactModelSelectionV1 | null | undefined,
  fallback: AgentExactModelSelectionV1 | undefined,
): AgentExactModelSelectionV1 | null {
  if (explicit === null) return null;
  return explicit ?? fallback ?? null;
}

interface AgentModelSelectProps {
  readonly availability: AvailableAgent;
  readonly capability: AgentCapability;
  readonly disabled: boolean;
  readonly label: string;
  readonly modelOverrides: AgentModelOverrides | undefined;
  readonly onChange: (modelOverrides: AgentModelOverrides | undefined) => void;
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
  const fallbackAvailable = isAgentModelSelectionAvailable(
    availability.capability_catalog,
    fallback,
    capability,
    planning,
  );
  const explicitAvailable = explicit === undefined || explicit === null ||
    isAgentModelSelectionAvailable(
    availability.capability_catalog,
    explicit ?? undefined,
    capability,
    planning,
  );
  const selectionValid = planning
    ? isEffectivePlanningSelectionValid(availability, modelOverrides)
    : explicitAvailable && (capability !== "text" || explicit !== undefined || fallback === undefined || fallbackAvailable);
  const effective = selectedModelValue(
    explicit,
    fallback,
  );
  const value = effective === null
    ? AUTOMATIC_MODEL_VALUE
    : encodeAgentModelSelection(effective);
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
          const automatic = event.currentTarget.value === AUTOMATIC_MODEL_VALUE;
          const selected = automatic
            ? null
            : decodeAgentModelSelection(event.currentTarget.value);
          if (!automatic && selected === undefined) return;
          const next = selected !== null && selected !== undefined &&
              fallbackAvailable && fallback !== undefined &&
              encodeAgentModelSelection(selected) === encodeAgentModelSelection(fallback)
            ? undefined
            : selected;
          onChange(updateModelOverrides(modelOverrides, capability, next, planning));
        }}
        value={value}
      >
        <option value={AUTOMATIC_MODEL_VALUE}>{t("agent.modelSettings.automatic")}</option>
        {effective !== null && !isAgentModelSelectionAvailable(availability.capability_catalog, effective, capability, planning) ? (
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
          {planning && effective === null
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
  current: AgentModelOverrides | undefined,
  capability: AgentCapability,
  selection: AgentExactModelSelectionV1 | null | undefined,
  planning: boolean,
): AgentModelOverrides | undefined {
  if (planning) {
    const candidate = {
      schema_version: 2 as const,
      ...(selection === undefined ? {} : { planning: selection }),
      ...(current?.execution === undefined ? {} : { execution: current.execution }),
    };
    return candidate.planning === undefined && candidate.execution === undefined
      ? undefined
      : agentModelOverridesV2Schema.parse(candidate);
  }
  const execution: Partial<
    Record<AgentCapability, AgentExactModelSelectionV1 | null>
  > = {};
  for (const existingCapability of executionCapabilities) {
    const existing = current?.execution?.[existingCapability];
    if (existing !== undefined) execution[existingCapability] = existing;
  }
  if (selection === undefined) delete execution[capability];
  else execution[capability] = selection;
  const candidate = {
    schema_version: 2 as const,
    ...(current?.planning === undefined ? {} : { planning: current.planning }),
    ...(Object.keys(execution).length === 0 ? {} : { execution }),
  };
  return candidate.planning === undefined && candidate.execution === undefined
    ? undefined
    : agentModelOverridesV2Schema.parse(candidate);
}
