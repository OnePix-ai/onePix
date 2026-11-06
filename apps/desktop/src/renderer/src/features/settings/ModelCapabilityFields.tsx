import { effectiveInputTokenBudget, resolveAgentContextBudget, type ContextBudgetV1 } from "@onepix/agent-contracts";
import { modelTextSettingsSchema, type ModelTextSettings, type ModelReasoningCapabilityV1 } from "@onepix/model-ports";
import { useI18n } from "../../localization/LocaleProvider.js";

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

export function ModelCapabilityFields({ values, disabled, onChange }: {
  readonly values: readonly ModelTextSettings[];
  readonly disabled: boolean;
  readonly onChange: (values: readonly ModelTextSettings[]) => void;
}): React.JSX.Element | null {
  const { t } = useI18n();
  if (values.length === 0) return null;
  const update = (model_id: string, patch: Partial<ModelTextSettings>) => onChange(values.map(value => value.model_id === model_id ? { ...value, ...patch } : value));
  const setCapability = (value: ModelTextSettings, patch: Partial<ModelReasoningCapabilityV1>) => {
    const next = modelTextSettingsSchema.safeParse({ ...value, reasoning_capability: { ...value.reasoning_capability, ...patch } });
    if (next.success) update(value.model_id, next.data);
  };
  return (
    <details className="provider-models">
      <summary className="provider-models__label">{t("reasoning.advanced")}</summary>
      <p className="quiet-text">{t("reasoning.declarationNotice")}</p>
      {values.map(value => (
        <fieldset className="provider-managed-tools" disabled={disabled} key={value.model_id}>
          <legend className="provider-models__label">{value.model_id}</legend>
          <div className="provider-editor__fields">
            <label className="field-label">
              <span>{t("reasoning.contextWindow")}</span>
              <input type="number" min={1} max={2097152} value={value.context_window_tokens ?? ""} placeholder={t("reasoning.contextDefault")} onChange={event => { const raw = event.currentTarget.value; update(value.model_id, { context_window_tokens: raw === "" ? null : Number(raw) }); }} />
            </label>
            <label className="field-label">
              <span>{t("reasoning.interface")}</span>
              <select value={value.reasoning_capability?.dialect ?? "unknown"} onChange={event => {
                const dialect = event.currentTarget.value;
                update(value.model_id, { reasoning_capability: dialect === "unknown" ? null : dialect === "reasoning-effort" ? { schema_version: 1, dialect, json_mode: "unknown", efforts: ["low", "high"] } : dialect === "thinking-budget" ? { schema_version: 1, dialect, json_mode: "unknown", minimum_budget_tokens: 1024, maximum_budget_tokens: 8192 } : { schema_version: 1, dialect: "enable-thinking", json_mode: "unknown" } });
              }}>
                <option value="unknown">{t("reasoning.providerDefault")}</option>
                <option value="reasoning-effort">reasoning_effort / reasoning.effort</option>
                <option value="enable-thinking">enable_thinking</option>
                <option value="thinking-budget">thinking.budget_tokens</option>
              </select>
            </label>
            {!value.reasoning_capability ? null : <>
              <label className="field-label">
                <span>{t("reasoning.jsonCompatibility")}</span>
                <select value={value.reasoning_capability.json_mode} onChange={event => setCapability(value, { json_mode: event.currentTarget.value as "unknown" | "supported" | "requires-disabled" })}>
                  <option value="unknown">{t("reasoning.unknown")}</option>
                  <option value="supported">{t("reasoning.compatible")}</option>
                  <option value="requires-disabled">{t("reasoning.requiresDisabled")}</option>
                </select>
              </label>
              {value.reasoning_capability.dialect === "reasoning-effort" ? <div className="provider-models">
                <span className="provider-models__label">{t("reasoning.supportedEfforts")}</span>
                <div className="provider-managed-tools__choices">
                  {(["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const).map(effort => <label className="provider-checkbox" key={effort}>
                    <input type="checkbox" checked={value.reasoning_capability?.dialect === "reasoning-effort" && value.reasoning_capability.efforts.includes(effort)} onChange={event => {
                      if (value.reasoning_capability?.dialect !== "reasoning-effort") return;
                      const efforts = event.currentTarget.checked ? [...value.reasoning_capability.efforts, effort] : value.reasoning_capability.efforts.filter(item => item !== effort);
                      if (efforts.length) setCapability(value, { efforts });
                    }} />
                    <span>{effort}</span>
                  </label>)}
                </div>
              </div> : null}
              {value.reasoning_capability.dialect === "thinking-budget" ? (['minimum_budget_tokens', 'maximum_budget_tokens'] as const).map(name => <label className="field-label" key={name}>
                <span>{t(name === "minimum_budget_tokens" ? "reasoning.minimumBudget" : "reasoning.maximumBudget")}</span>
                <input type="number" min={1} max={32767} value={value.reasoning_capability?.dialect === "thinking-budget" ? value.reasoning_capability[name] : ""} onChange={event => setCapability(value, { [name]: Number(event.currentTarget.value) })} />
              </label>) : null}
            </>}
          </div>
          <ContextBudgetPreview windowTokens={value.context_window_tokens ?? undefined} />
        </fieldset>
      ))}
    </details>
  );
}
