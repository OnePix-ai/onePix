import { usePlanningModelVerification } from "../../hooks/usePlanningModelVerification.js";
import { PlanningVerificationStatus } from "./PlanningVerificationStatus.js";
import { Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import {
  globalModelChoiceByKey,
  globalModelChoices,
  globalModelSelectionKey,
  type GlobalModelCapability,
  type GlobalModelChoice,
  type GlobalModelSettings as GlobalModelSettingsValue,
  type ManagedToolName,
} from "./global-model-settings.js";
import type {
  RendererProviderProfile,
  RendererProviderTemplate,
} from "./provider-form-state.js";

type Api = Window["onePix"];

interface GlobalModelSettingsProps {
  api: Api;
  onSaved(settings: GlobalModelSettingsValue): void;
  onProfilesChanged?(profiles: readonly RendererProviderProfile[]): void;
  profiles: readonly RendererProviderProfile[];
  settings: GlobalModelSettingsValue;
  templates: readonly RendererProviderTemplate[];
}

const CAPABILITIES: readonly GlobalModelCapability[] = [
  "text",
  "vision",
  "image",
  "video",
  "speech",
  "transcription",
  "realtime-speech",
];

function choicesByAlias(
  choices: readonly GlobalModelChoice[],
): ReadonlyMap<string, readonly GlobalModelChoice[]> {
  const groups = new Map<string, GlobalModelChoice[]>();
  for (const choice of choices) {
    const group = groups.get(choice.alias) ?? [];
    group.push(choice);
    groups.set(choice.alias, group);
  }
  return groups;
}

function ModelSelect({
  choices,
  disabled,
  label,
  onChange,
  value,
  children,
}: {
  choices: readonly GlobalModelChoice[];
  disabled: boolean;
  label: string;
  onChange(value: string): void;
  value: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="field-label global-model-settings__field">
      <label className="field-label">
      <span>{label}</span>
      <select
        aria-label={label}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
        value={value}
      >
        <option value="">{t("providers.globalModels.automatic")}</option>
        {[...choicesByAlias(choices)].map(([alias, group]) => (
          <optgroup key={alias} label={alias}>
            {group.map((choice) => (
              <option key={choice.key} value={choice.key}>{choice.label}{choice.planning_capability !== "unsupported" ? "" : ` · ${t(choice.planning_capability === "unsupported"
                  ? "providers.globalModels.planningUnsupported"
                  : "providers.globalModels.pendingVerification")}`}</option>
            ))}
          </optgroup>
        ))}
      </select>
      </label>
      {children}
    </div>
  );
}

function withoutCapability(
  settings: GlobalModelSettingsValue,
  capability: GlobalModelCapability,
): GlobalModelSettingsValue {
  const defaults = { ...settings.defaults };
  delete defaults[capability];
  return { ...settings, defaults };
}

export function GlobalModelSettings({
  api,
  onSaved,
  onProfilesChanged,
  profiles,
  settings,
  templates,
}: GlobalModelSettingsProps): React.JSX.Element {
  const { t } = useI18n();
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<
    { readonly kind: "error" | "success"; readonly message: MessageKey } | undefined
  >();

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const planningChoices = useMemo(
    () => globalModelChoices(profiles, templates, "planning"),
    [profiles, templates],
  );
  const capabilityChoices = useMemo(() => Object.fromEntries(
    CAPABILITIES.map((capability) => [
      capability,
      globalModelChoices(profiles, templates, capability),
    ]),
  ) as Readonly<Record<GlobalModelCapability, readonly GlobalModelChoice[]>>,
  [profiles, templates]);
  const planningKey = globalModelSelectionKey(draft.agent_defaults.planning);
  const planningChoice = globalModelChoiceByKey(planningChoices, planningKey);
  const verification = usePlanningModelVerification({
    api: api.providers,
    selection: planningChoice?.selection,
    capability: planningChoice?.planning_capability,
    bindingKey: planningChoice?.planning_verification_key,
    onVerified: async () => {
      const loaded = await api.providers.settings();
      onProfilesChanged?.(loaded.profiles);
    },
  });
  const availableManagedTools = planningChoice?.managed_tools ?? [];
  const selectedManagedTools = draft.agent_defaults.managed_tools?.tools ?? [];
  const managedToolBudget = draft.agent_defaults.managed_tools?.max_calls ?? 1;

  const selectPlanning = (key: string): void => {
    const choice = globalModelChoiceByKey(planningChoices, key);
    setDraft((current) => ({
      ...current,
      agent_defaults: choice === undefined ? {} : { planning: choice.selection },
    }));
    setStatus(undefined);
  };

  const selectCapability = (
    capability: GlobalModelCapability,
    key: string,
  ): void => {
    const choice = globalModelChoiceByKey(capabilityChoices[capability], key);
    setDraft((current) => choice === undefined
      ? withoutCapability(current, capability)
      : {
          ...current,
          defaults: { ...current.defaults, [capability]: choice.selection },
        });
    setStatus(undefined);
  };

  const toggleManagedTool = (tool: ManagedToolName): void => {
    setDraft((current) => {
      const selected = new Set(current.agent_defaults.managed_tools?.tools ?? []);
      if (selected.has(tool)) {
        selected.delete(tool);
        if (tool === "web_search") selected.delete("web_extractor");
      } else {
        selected.add(tool);
        if (tool === "web_extractor" && availableManagedTools.includes("web_search")) {
          selected.add("web_search");
        }
      }
      const tools = availableManagedTools.filter((candidate) => selected.has(candidate));
      return {
        ...current,
        agent_defaults: {
          planning: current.agent_defaults.planning,
          ...(tools.length === 0
            ? {}
            : {
                managed_tools: {
                  max_calls: current.agent_defaults.managed_tools?.max_calls ?? 1,
                  tools,
                },
              }),
        },
      };
    });
  };

  const setManagedToolBudget = (maxCalls: number): void => {
    if (selectedManagedTools.length === 0) return;
    setDraft((current) => ({
      ...current,
      agent_defaults: {
        ...current.agent_defaults,
        managed_tools: { max_calls: maxCalls, tools: selectedManagedTools },
      },
    }));
  };

  const save = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setStatus(undefined);
    try {
      const committed = await api.providers.setGlobalModelSettings(draft);
      setDraft(committed);
      onSaved(committed);
      setStatus({ kind: "success", message: "providers.globalModels.saved" });
    } catch {
      setStatus({ kind: "error", message: "providers.globalModels.saveFailed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="global-model-settings-title" className="global-model-settings">
      <div className="global-model-settings__heading">
        <div>
          <h4 id="global-model-settings-title">{t("providers.globalModels.heading")}</h4>
          <p className="quiet-text">{t("providers.globalModels.notice")}</p>
        </div>
        <button
          className="action-button"
          disabled={saving || profiles.length === 0}
          onClick={() => void save()}
          type="button"
        >
          <Save aria-hidden="true" size={17} />
          {t(saving ? "providers.globalModels.saving" : "providers.globalModels.save")}
        </button>
      </div>
      <div className="global-model-settings__grid">
        <ModelSelect
          choices={planningChoices}
          disabled={saving}
          label={t("providers.globalModels.planning")}
          onChange={selectPlanning}
          value={planningKey}
        >
          <small className="quiet-text">{t("providers.planningAutoVerifyNotice")}</small>
          <PlanningVerificationStatus status={verification.status} onRetry={verification.retry} disabled={saving} />
        </ModelSelect>
        {CAPABILITIES.map((capability) => (
          <ModelSelect
            choices={capabilityChoices[capability]}
            disabled={saving}
            key={capability}
            label={t(`providers.globalModels.${capability}`)}
            onChange={(value) => selectCapability(capability, value)}
            value={globalModelSelectionKey(draft.defaults[capability])}
          />
        ))}
      </div>
      {availableManagedTools.length === 0 ? null : (
        <fieldset
          aria-label={t("agent.managedTools.group")}
          className="provider-managed-tools global-model-settings__managed-tools"
          disabled={saving}
        >
          <legend>{t("agent.managedTools.group")}</legend>
          <p className="quiet-text">{t("agent.managedTools.notice")}</p>
          <div className="provider-managed-tools__choices">
            {availableManagedTools.map((tool) => (
              <label key={tool}>
                <input
                  checked={selectedManagedTools.includes(tool)}
                  onChange={() => toggleManagedTool(tool)}
                  type="checkbox"
                />
                <span>{t(`agent.managedTools.${tool}`)}</span>
              </label>
            ))}
          </div>
          <label className="field-label">
            <span>{t("agent.managedTools.budget")}</span>
            <select
              disabled={selectedManagedTools.length === 0}
              onChange={(event) => setManagedToolBudget(Number(event.currentTarget.value))}
              value={managedToolBudget}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
        </fieldset>
      )}
      {status === undefined ? null : (
        <p className={status.kind === "error" ? "error-text" : "success-text"}
          role={status.kind === "error" ? "alert" : "status"}>
          {t(status.message)}
        </p>
      )}
    </section>
  );
}
