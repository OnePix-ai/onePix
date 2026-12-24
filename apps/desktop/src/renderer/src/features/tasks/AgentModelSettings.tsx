import { textOutputTokenAllowance } from "@onepix/model-ports/text-reasoning";
import { ReasoningModeSelect } from "../settings/ReasoningModeSelect.js";
import type {
  AgentAvailabilityV1,
} from "@onepix/contracts";
import {
  agentModelOverridesV2Schema,
  type AgentCapability,
  type AgentExactModelSelectionV1,
  type AgentModelOverrides,
} from "@onepix/agent-contracts";
import { usePlanningModelVerification, type PlanningVerificationApi } from "../../hooks/usePlanningModelVerification.js";
import { PlanningVerificationStatus } from "../settings/PlanningVerificationStatus.js";
import { ComposerPopover } from "./ComposerPopover.js";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  buildAgentModelOptionGroups,
  decodeAgentModelSelection,
  encodeAgentModelSelection,
  findAgentModelCatalogEntry,
  isAgentModelSelectionAvailable,
  isAgentModelSelectionCandidate,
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
  readonly providers?: PlanningVerificationApi | undefined;
  readonly onPlanningVerified?: (() => void | Promise<void>) | undefined;
  readonly disabled?: boolean;
  readonly pinned?: boolean;
  readonly compact?: boolean;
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
  const mode = modelOverrides?.reasoning_mode ?? availability.reasoning_default ?? "auto";
  availability = { ...availability, capability_catalog: availability.capability_catalog.map(entry => ({ ...entry, ...(entry.planning_configurations?.[mode] ? { planning_capability: entry.planning_configurations[mode].state } : {}) })) };
  const selection = effectivePlanningSelection(availability, modelOverrides);
  // Unknown evidence permits a runtime attempt. Only a missing/ineligible
  // selection or an observed incompatibility can reject the draft here.
  const canAttemptPlanning = (candidate: AgentExactModelSelectionV1): boolean =>
    isAgentModelSelectionCandidate(availability.capability_catalog, candidate, "text", true) &&
    findAgentModelCatalogEntry(availability.capability_catalog, candidate)?.planning_capability !== "unsupported";
  if (selection === undefined) {
    return buildAgentModelOptionGroups(
      availability.capability_catalog,
      "text",
      true,
    ).some(({ options }) => options.some(({ selection }) => canAttemptPlanning(selection)));
  }
  return canAttemptPlanning(selection);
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

export function reconcileAgentModelOverrides(
  availability: AvailableAgent,
  stored: AgentModelOverrides | undefined,
): AgentModelOverrides | undefined {
  let reconciled = stored;
  const catalog = availability.capability_catalog;
  if (stored?.planning && !isAgentModelSelectionCandidate(catalog, stored.planning, "text", true)) {
    const automatic = updateModelOverrides(reconciled, "text", null, true);
    if (isEffectivePlanningSelectionValid(availability, automatic)) reconciled = automatic;
  }
  for (const capability of executionCapabilities) {
    const selection = stored?.execution?.[capability];
    if (!selection || isAgentModelSelectionCandidate(catalog, selection, capability)) continue;
    if (catalog.some((entry) => entry.capabilities.includes(capability))) {
      reconciled = updateModelOverrides(reconciled, capability, null, false);
    }
  }
  return reconciled;
}

export function AgentModelSettings({
  availability,
  providers,
  onPlanningVerified,
  disabled = false,
  modelOverrides,
  onChange,
  pinned = false,
  compact = false,
}: AgentModelSettingsProps): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const mode = modelOverrides?.reasoning_mode ?? availability.reasoning_default ?? "auto";
  availability = { ...availability, capability_catalog: availability.capability_catalog.map(entry => ({ ...entry, ...(entry.planning_configurations?.[mode] ? { planning_capability: entry.planning_configurations[mode].state, planning_verification_key: entry.planning_configurations[mode].execution_fingerprint } : {}) })) };
  const chips = modelSelectionChips(availability, modelOverrides, t, pinned);
  const planningSelection = effectivePlanningSelection(availability, modelOverrides);
  const candidateIdentity = JSON.stringify(availability.capability_catalog
    .filter(entry => entry.workflow === undefined && entry.capabilities.includes("text"))
    .map(entry => [entry.provider_id, entry.profile_id, entry.model_id]));
  const planningIntent = JSON.stringify([planningSelection ?? null, mode]);
  // Keep one Automatic candidate for this selection intent. Failed proof must
  // stay visible rather than triggering a paid scan through the model catalog.
  const automaticCandidate = useMemo(() => availability.capability_catalog
    .filter(entry => entry.workflow === undefined && entry.capabilities.includes("text") && entry.planning_capability !== "unsupported")
    .sort((a, b) => Number(b.planning_capability === "supported") - Number(a.planning_capability === "supported"))[0],
  [candidateIdentity, planningIntent]);
  const selected = planningSelection ?? automaticCandidate;
  const entry = findAgentModelCatalogEntry(availability.capability_catalog, selected);
  const outputAllowance = textOutputTokenAllowance(32768, entry?.context_window_tokens);
  const verification = usePlanningModelVerification({
    api: providers, selection: entry?.workflow === undefined && entry?.capabilities.includes("text") ? entry : undefined,
    executionConfig: mode === "auto" && outputAllowance === 32768 ? undefined : { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode, effort: "high" }, max_output_tokens: outputAllowance },
    capability: entry?.planning_capability, imageCapability: entry?.image_probe_state,
    rejectionReason: entry?.planning_configurations?.[mode].rejection_reason,
    bindingKey: entry?.planning_verification_key, disabled: disabled || !open, onVerified: onPlanningVerified,
  });

  const fields = (
      <div
        className="agent-model-settings__fields collapsible-settings__panel"
        hidden={!open}
        id={compact ? undefined : panelId}
      >
        <div className="field-label" role="group" aria-label={t("agent.modelSettings.planning")}>
          <AgentModelSelect
            availability={availability}
            capability="text"
            disabled={disabled}
            label={t("agent.modelSettings.planning")}
            modelOverrides={modelOverrides}
            onChange={onChange}
            pinned={pinned}
            planning
          />
          {verification.status ? <div>
            {planningSelection === undefined && entry ? <><span className="quiet-text">{optionLabel(entry)}</span>{" · "}</> : null}
            <PlanningVerificationStatus status={verification.status} onRetry={providers ? verification.retry : undefined} disabled={disabled} />
          </div> : null}
        </div>
        {executionCapabilities.map((capability) => (
          <AgentModelSelect
            availability={availability}
            capability={capability}
            disabled={disabled}
            key={capability}
            label={t(`agent.modelSettings.${capability}`)}
            modelOverrides={modelOverrides}
            onChange={onChange}
            pinned={pinned}
          />
        ))}
        <ReasoningModeSelect
          automaticModel={planningSelection === undefined}
          capability={entry?.reasoning_capability}
          effective={entry?.planning_configurations?.[mode]?.reasoning_effective}
          value={mode}
          disabled={disabled}
          onChange={reasoning_mode => onChange(agentModelOverridesV2Schema.parse({ ...modelOverrides, schema_version: 2, reasoning_mode }))}
        />
      </div>
  );
  if (compact) {
    const title = t("agent.modelSettings.label");
    const current = !planningSelection ? t("agent.modelSettings.automatic")
      : entry ? optionLabel(entry) : pinned ? planningSelection.model_id : t("agent.modelSettings.unavailable");
    return <div className="agent-model-settings composer-models">
      <button ref={anchor} type="button" aria-expanded={open} aria-label={title} title={chips.join("\n")}
        aria-haspopup="dialog" aria-controls={panelId} onClick={() => setOpen(!open)}>
        <SlidersHorizontal aria-hidden size={15}/>
        <span>{current}</span>
        <ChevronDown aria-hidden size={14}/>
      </button>
      <ComposerPopover kind="models" id={panelId} anchor={anchor} label={title} open={open} onClose={setOpen}>
        {fields}
      </ComposerPopover>
    </div>;
  }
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
      {fields}
    </div>
  );
}

function modelSelectionChips(
  availability: AvailableAgent,
  modelOverrides: AgentModelOverrides | undefined,
  t: ReturnType<typeof useI18n>["t"],
  pinned: boolean,
): readonly string[] {
  const selections: ReadonlyArray<readonly [string, AgentExactModelSelectionV1 | null, AgentCapability, boolean]> = [
    [
      t("agent.modelSettings.planning"),
      selectedModelValue(modelOverrides?.planning, availability.planning_default),
      "text",
      true,
    ],
    ...executionCapabilities.map((capability) => [
      t(`agent.modelSettings.${capability}`),
      selectedModelValue(
        modelOverrides?.execution?.[capability],
        availability.capability_defaults[capability],
      ),
      capability,
      false,
    ] as const),
  ];
  return selections.flatMap(([label, selection, capability, planning]) => {
    if (selection === null) return [`${label} · ${t("agent.modelSettings.automatic")}`];
    const entry = findAgentModelCatalogEntry(availability.capability_catalog, selection);
    if (entry === undefined || !entry.capabilities.includes(capability)) {
      return [`${label} · ${pinned ? selection.model_id : t("agent.modelSettings.unavailable")}`];
    }
    return [`${label} · ${optionLabel(entry)}${planning ? planningStatusSuffix(entry, t) : ""}`];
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
  readonly pinned: boolean;
}

function AgentModelSelect({
  availability,
  capability,
  disabled,
  label,
  modelOverrides,
  onChange,
  planning = false,
  pinned,
}: AgentModelSelectProps): React.JSX.Element {
  const { t, locale } = useI18n();
  const explicit = planning
    ? modelOverrides?.planning
    : modelOverrides?.execution?.[capability];
  const fallback = planning
    ? availability.planning_default
    : availability.capability_defaults[capability];
  const fallbackAvailable = isAgentModelSelectionCandidate(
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
  const groups = buildAgentModelOptionGroups(availability.capability_catalog, capability, planning, locale);
  const errorId = `agent-model-${planning ? "planning" : capability}-error`;
  const effectiveEntry = findAgentModelCatalogEntry(availability.capability_catalog, effective ?? undefined);
  const planningPending = !pinned && planning && effectiveEntry !== undefined && effectiveEntry.workflow === undefined &&
    effectiveEntry.capabilities.includes("text") && effectiveEntry.planning_capability !== "supported" &&
    effectiveEntry.planning_capability !== "unsupported";
  const hintId = `${errorId}-hint`;
  const invalid = !pinned && !selectionValid && !planningPending;

  return (
    <label className="field-label">
      <span>{label}</span>
      <select
        aria-describedby={planningPending ? hintId : invalid ? errorId : undefined}
        aria-invalid={invalid || undefined}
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
        {effective !== null && !isAgentModelSelectionCandidate(availability.capability_catalog, effective, capability, planning) ? (
          <option disabled value={value}>{pinned ? effective.model_id : t("agent.modelSettings.unavailable")}</option>
        ) : null}
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value}>{option.label}{planning ? planningStatusSuffix(findAgentModelCatalogEntry(availability.capability_catalog, option.selection)!, t) : ""}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {planningPending ? (
        <span className="quiet-text" id={hintId}>{t("providers.planningAutoVerifyNotice")}</span>
      ) : null}
      {invalid ? (
        <span className="error-text" id={errorId} role="alert">
          {planning && effective === null
            ? t("agent.modelSettings.planningRequired")
            : planning && effective !== null && isAgentModelSelectionCandidate(availability.capability_catalog, effective, capability, true)
              ? t(findAgentModelCatalogEntry(availability.capability_catalog, effective)?.planning_capability === "unsupported"
                ? "agent.modelSettings.planningUnsupported"
                : "agent.modelSettings.pendingVerification")
              : t("agent.modelSettings.invalid")}
        </span>
      ) : null}
    </label>
  );
}

function planningStatusSuffix(
  entry: { readonly planning_capability?: "unknown" | "supported" | "unsupported" | undefined },
  t: ReturnType<typeof useI18n>["t"],
): string {
  if (entry.planning_capability !== "unsupported") return "";
  return ` · ${t(entry.planning_capability === "unsupported"
    ? "agent.modelSettings.planningUnsupported"
    : "agent.modelSettings.pendingVerification")}`;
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
      ...(current?.reasoning_mode === undefined ? {} : { reasoning_mode: current.reasoning_mode }),
      ...(selection === undefined ? {} : { planning: selection }),
      ...(current?.execution === undefined ? {} : { execution: current.execution }),
    };
    return candidate.planning === undefined && candidate.execution === undefined && candidate.reasoning_mode === undefined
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
    ...(current?.reasoning_mode === undefined ? {} : { reasoning_mode: current.reasoning_mode }),
    ...(current?.planning === undefined ? {} : { planning: current.planning }),
    ...(Object.keys(execution).length === 0 ? {} : { execution }),
  };
  return candidate.planning === undefined && candidate.execution === undefined && candidate.reasoning_mode === undefined
    ? undefined
    : agentModelOverridesV2Schema.parse(candidate);
}
