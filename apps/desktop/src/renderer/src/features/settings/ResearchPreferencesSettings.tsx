import { useState } from "react";
import { researchPreferences, researchPreferencesSchema, type ResearchPreferences } from "@onepix/contracts/settings";
import { ManagementInput } from "@onepix/dsh-integration/client";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useSettings } from "../../settings/SettingsProvider.js";

const limits = [
  { field:"max_operations", unit:1 },
  { field:"max_network_requests", unit:1 },
  { field:"max_bytes", unit:1024 * 1024 },
  { field:"max_time_ms", unit:1000 },
] as const;

function ResearchLimit({ limit, value, disabled, save }: {
  limit: typeof limits[number];
  value: number | null;
  disabled: boolean;
  save: (value:number | null)=>void;
}) {
  const {t} = useI18n();
  const {field, unit} = limit;
  const ceiling = researchPreferencesSchema.shape.budget.unwrap().shape[field].unwrap().maxValue;
  const max = Math.floor((ceiling ?? Number.MAX_SAFE_INTEGER) / unit);
  const [draft, setDraft] = useState<string>();
  const amount = draft?.trim();
  const invalid = !!amount && (!/^\d+$/u.test(amount) || Number(amount) < 1 || Number(amount) > max);
  const label = t(`settings.research.${field}`);
  const errorId = "research-error-" + field;
  function commit() {
    if (disabled || draft === undefined || invalid) return;
    const next = amount ? Number(amount) * unit : null;
    setDraft(undefined);
    if (next !== value) save(next);
  }
  return <label className="field-label">
    {label}
    <ManagementInput aria-label={label} inputMode="numeric" disabled={disabled}
      placeholder={t("settings.task.unlimited")} aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
      value={draft ?? (value === null ? "" : String(value / unit))}
      onChange={event=>setDraft(event.currentTarget.value)} onBlur={commit}
      onKeyDown={event=>{
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") setDraft(undefined);
      }}/>
    {invalid && <span id={errorId} className="error-text" role="alert">{t("settings.research.invalid",{max})}</span>}
  </label>;
}

export function ResearchPreferencesSettings() {
  const {t} = useI18n();
  const settings = useSettings();
  const prefs = researchPreferences(settings.snapshot);
  const disabled = settings.state !== "ready";
  const update = (research:ResearchPreferences) => void settings.patch({ research });
  return <div className="research-preferences">
    <div className="conversation-preference">
      <div><strong>{t("settings.research.scope")}</strong><p>{t(`settings.research.${prefs.scope}.hint`)}</p></div>
      <select value={prefs.scope} disabled={disabled} aria-label={t("settings.research.scope")}
        onChange={event => update({...prefs, scope:researchPreferencesSchema.shape.scope.parse(event.currentTarget.value)})}>
        {researchPreferencesSchema.shape.scope.options.map(scope =>
          <option key={scope} value={scope}>{t(`settings.research.${scope}`)}</option>)}
      </select>
    </div>
    {prefs.scope !== "off" && <>
      <p className="quiet-text">{t("settings.research.boundaries")}</p>
      <div className="research-preferences__limits">
        {limits.map(limit => <ResearchLimit key={limit.field} limit={limit} value={prefs.budget[limit.field]}
          disabled={disabled} save={value=>update({...prefs, budget:{...prefs.budget,[limit.field]:value}})}/>)}
      </div>
      <p className="quiet-text">{t("settings.research.limits")}</p>
    </>}
    {settings.error && <p role="alert" className="error-text">{t(settings.error === "load" ? "settings.language.loadError" : "settings.language.error")}</p>}
  </div>;
}
