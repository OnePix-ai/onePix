import { ManagementAction, ManagementInput, ManagementCheckbox } from "@onepix/dsh-integration/client";
import { effectiveInputTokenBudget, resolveAgentContextBudget, type ContextBudgetV1 } from "@onepix/agent-contracts";
import { modelTextSettingsSchema, type ModelTextSettings, type ModelReasoningCapabilityV1, type ModelCapabilityState } from "@onepix/model-ports";
import { useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

const reasoningInterfaceDefaults = {
  auto: null,
  "provider-default": { schema_version: 1, dialect: "provider-default" },
  "reasoning-effort": { schema_version: 1, dialect: "reasoning-effort", json_mode: "unknown", efforts: ["low", "high"] },
  "enable-thinking": { schema_version: 1, dialect: "enable-thinking", json_mode: "unknown" },
  "thinking-budget": { schema_version: 1, dialect: "thinking-budget", json_mode: "unknown", minimum_budget_tokens: 1024, maximum_budget_tokens: 8192 },
} as const satisfies Record<string, ModelReasoningCapabilityV1 | null>;

function ContextBudgetPreview({ windowTokens }: { readonly windowTokens: number | undefined }): React.JSX.Element | null {
  const { t, locale } = useI18n();
  let budget: ContextBudgetV1;
  try {
    budget = resolveAgentContextBudget(32_768, windowTokens);
  } catch {
    // The input can contain an invalid draft while the user edits it.
    return null;
  }
  const format = new Intl.NumberFormat(locale);
  return <p className="quiet-text">{t("reasoning.contextBudget", {
    window: format.format(budget.context_window_tokens),
    budget: format.format(effectiveInputTokenBudget(budget)),
    source: t(windowTokens === undefined ? "contextBudget.source.fallback" : "contextBudget.source.declared"),
  })}</p>;
}

export type ModelCapabilityChanges = Omit<ModelTextSettings, "model_id">;

export interface ModelImageInput {
  readonly supported: boolean;
  readonly probeState: ModelCapabilityState | undefined;
  readonly check?: () => Promise<void>;
}

function ImageInputFields({ input, override, onChange }: {
  readonly input: ModelImageInput;
  readonly override: ModelTextSettings["vision_override"];
  readonly onChange: (changes: ModelCapabilityChanges) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [status, setStatus] = useState<"checking" | "failed">();
  const check = async () => {
    if (!input.check || status === "checking") return;
    setStatus("checking");
    try {
      await input.check();
      setStatus(undefined);
    } catch {
      setStatus("failed");
    }
  };
  return <div className="provider-model-dialog__vision">
    <label className="field-label">
      <span>{t("providers.imageInput")}</span>
      <select value={override == null ? "auto" : override ? "supported" : "unsupported"}
        onChange={event => {
          const mode = event.currentTarget.value;
          onChange({ vision_override: mode === "auto" ? null : mode === "supported" });
        }}>
        <option value="auto">{t("providers.globalModels.automatic")}</option>
        <option value="supported">{t("providers.imageInput.enabled")}</option>
        <option value="unsupported">{t("providers.imageInput.disabled")}</option>
      </select>
    </label>
    <small className="quiet-text" role="status">
      {t(status === "checking" ? "providers.imageInput.checking"
        : status === "failed" ? "providers.imageInput.failed"
        : input.probeState === "supported" ? "providers.imageInput.verified"
        : input.probeState === "unsupported" ? "providers.imageInput.rejected"
        : input.supported ? "providers.imageInput.listed" : "providers.imageInput.unchecked")}
    </small>
    {input.check ? <>
      <ManagementAction disabled={status === "checking"} onClick={() => void check()} type="button">
        {t("providers.imageInput.check")}
      </ManagementAction>
      <small className="quiet-text">{t("providers.imageInput.cost")}</small>
    </> : null}
  </div>;
}

export function ModelCapabilityFields({ value, disabled, imageInput, onChange }: {
  readonly value: ModelTextSettings;
  readonly disabled: boolean;
  readonly imageInput?: ModelImageInput | undefined;
  readonly onChange: (changes: ModelCapabilityChanges) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const capability = value.reasoning_capability;
  const manualCapability = capability?.dialect === "provider-default" ? undefined : capability;
  const setCapability = (patch: Partial<ModelReasoningCapabilityV1>) => {
    const next = modelTextSettingsSchema.shape.reasoning_capability.safeParse({ ...capability, ...patch });
    if (next.success) onChange({ reasoning_capability: next.data });
  };
  return (
    <fieldset className="provider-managed-tools provider-model-dialog__capabilities" disabled={disabled}>
      <div className="provider-editor__fields">
        <label className="field-label">
          <span>{t("reasoning.contextWindow")}</span>
          <ManagementInput
            type="number" min={1} max={2097152}
            value={value.context_window_tokens ?? ""}
            placeholder={t("reasoning.contextDefault")}
            onChange={event => {
              const raw = event.currentTarget.value;
              onChange({ context_window_tokens: raw === "" ? null : Number(raw) });
            }}
          />
        </label>
        <label className="field-label">
          <span>{t("reasoning.interface")}</span>
          <select value={capability?.dialect ?? "auto"} onChange={event => {
            const mode = event.currentTarget.value as keyof typeof reasoningInterfaceDefaults;
            onChange({ reasoning_capability: reasoningInterfaceDefaults[mode] });
          }}>
            <option value="auto">{t("reasoning.automaticAdaptation")}</option>
            <option value="provider-default">{t("reasoning.providerDefault")}</option>
            <option value="reasoning-effort">reasoning_effort / reasoning.effort</option>
            <option value="enable-thinking">enable_thinking</option>
            <option value="thinking-budget">thinking.budget_tokens</option>
          </select>
        </label>
        {manualCapability ? <label className="field-label">
          <span>{t("reasoning.jsonCompatibility")}</span>
          <select value={manualCapability.json_mode} onChange={event => setCapability({ json_mode: event.currentTarget.value as typeof manualCapability.json_mode })}>
            <option value="unknown">{t("reasoning.unknown")}</option>
            <option value="supported">{t("reasoning.compatible")}</option>
            <option value="requires-disabled">{t("reasoning.requiresDisabled")}</option>
          </select>
        </label> : null}
        {manualCapability?.dialect === "reasoning-effort" ? <div className="provider-models">
          <span className="provider-models__label">{t("reasoning.supportedEfforts")}</span>
          <div className="provider-managed-tools__choices">
            {(["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const).map(effort => <ManagementCheckbox
              key={effort} label={effort} checked={manualCapability.efforts.includes(effort)}
              onChange={checked => {
                const efforts = checked ? [...manualCapability.efforts, effort] : manualCapability.efforts.filter(item => item !== effort);
                if (efforts.length) setCapability({ efforts });
              }}
            />)}
          </div>
        </div> : null}
        {manualCapability?.dialect === "thinking-budget" ? (["minimum_budget_tokens", "maximum_budget_tokens"] as const).map(name => <label className="field-label" key={name}>
          <span>{t(name === "minimum_budget_tokens" ? "reasoning.minimumBudget" : "reasoning.maximumBudget")}</span>
          <ManagementInput type="number" min={1} max={32767} value={manualCapability[name]} onChange={event => setCapability({ [name]: Number(event.currentTarget.value) })} />
        </label>) : null}
      </div>
      {imageInput && <ImageInputFields key={value.model_id} input={imageInput} override={value.vision_override} onChange={onChange} />}
      <p className="quiet-text">{t("reasoning.declarationNotice")}</p>
      <ContextBudgetPreview windowTokens={value.context_window_tokens ?? undefined} />
    </fieldset>
  );
}
