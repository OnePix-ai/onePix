import { DEFAULT_CREATION_ANALYSIS_LIMITS, creationResearchAuthorizationSchema, type CreationAuthorizationV1, type CreationResearchAuthorizationV1 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";
import { ResearchAuthorizationControls } from "./ResearchAuthorizationControls.js";

type Capability = CreationAuthorizationV1["capabilities"][number];
const mediaCapabilities = ["creation.compose", "standard", "asset-based", "digital-human", "image-to-video", "action-transfer", "audio-transcription"] as const;
export interface CreationIntentOptions {
  calls: number;
  boundedCost: boolean;
  cost: number;
  capabilities: CreationAuthorizationV1["capabilities"];
  research?: CreationResearchAuthorizationV1;
}
function originalOptions(detail: TaskSessionDetailViewV1): CreationIntentOptions {
  const budget = detail.creation_parent_allowance ?? detail.creation_budget;
  const policy = budget?.cost_policy;
  return { calls: budget?.max_calls ?? 8, boundedCost: policy?.kind === "bounded",
    cost: policy?.kind === "bounded" ? policy.max_cost_microunits / 1_000_000 : 0,
    capabilities: detail.creation_capabilities ?? ["creation.compose"] };
}
export function useCreationIntentOptions(detail: TaskSessionDetailViewV1) {
  const [value, setValue] = useState(() => originalOptions(detail));
  const [changed, setChanged] = useState(false);
  const original = JSON.stringify(originalOptions(detail));
  const owner = useRef(detail.task_session_id);
  useEffect(() => {
    const taskChanged = owner.current !== detail.task_session_id;
    owner.current = detail.task_session_id;
    if (taskChanged || !changed) setValue(JSON.parse(original) as CreationIntentOptions);
    if (taskChanged) setChanged(false);
  }, [detail.task_session_id, original, changed]);
  return { value, changed, update(next: CreationIntentOptions) { setValue(next); setChanged(true); },
    submitted() { setChanged(true); },
    committed() { setChanged(false); setValue(current => { const {research: _research, ...rest} = current; return rest; }); } };
}
export function creationIntentAuthorization(detail: TaskSessionDetailViewV1, value: CreationIntentOptions): CreationAuthorizationV1 {
  return { schema_version: 1, execution_policy: { mode: detail.creation?.current_mode ?? "interactive", ...(detail.creation?.current_mode === "interactive" && detail.creation.automatic_interval ? {auto_advance_through: detail.creation.automatic_interval} : {}) }, capabilities: value.capabilities,
    ...(value.capabilities.includes("asset.analysis") ? {analysis: detail.creation_analysis ?? {schema_version: 1, modes: ["vision", "transcription", "document", "video"], limits: DEFAULT_CREATION_ANALYSIS_LIMITS}} : {}),
    budget: { max_calls: value.calls, cost_policy: value.boundedCost ? {kind: "bounded", max_cost_microunits: Math.round(value.cost * 1_000_000)} : {kind: "unknown_allowed"} } };
}
export function validCreationIntentOptions(value: CreationIntentOptions): boolean {
  return Number.isSafeInteger(value.calls) && value.calls >= 1 && value.calls <= 1000 && value.capabilities.length > 0 &&
    (!value.boundedCost || Number.isFinite(value.cost) && value.cost >= 0 && value.cost <= 1_000_000) &&
    (!value.research || creationResearchAuthorizationSchema.safeParse(value.research).success);
}
/** Options for the existing submit action; model and source controls stay in their original single locations. */
export function CreationIntentSettings({detail, value, disabled, onChange, onExpandBudget}: {
  detail: TaskSessionDetailViewV1; value: CreationIntentOptions; disabled: boolean;
  onChange(value: CreationIntentOptions): void;
  onExpandBudget(): void;
}) {
  const {t} = useI18n();
  const toggle = (capability: Capability, checked: boolean) => onChange({...value, capabilities: checked ? [...value.capabilities, capability] : value.capabilities.filter(item => item !== capability)});
  const ceiling = detail.creation_parent_allowance;
  const expansion = ceiling && value.calls >= ceiling.max_calls &&
    (!value.boundedCost || ceiling.cost_policy?.kind !== "unknown_allowed" && value.cost * 1_000_000 >= ceiling.max_cost_microunits) &&
    (value.calls > ceiling.max_calls || !value.boundedCost && ceiling.cost_policy?.kind !== "unknown_allowed" || value.boundedCost && value.cost * 1_000_000 > ceiling.max_cost_microunits);
  return <div className="task-intent-settings">
    <div className="creation-parameter-row">
      <label className="field-label"><span>{t("creation.maxCalls")}</span><input type="number" min={1} max={1000} value={value.calls} disabled={disabled} onChange={event => onChange({...value, calls: Number(event.currentTarget.value)})}/></label>
      <label className="creation-checkbox"><input type="checkbox" checked={value.boundedCost} disabled={disabled} onChange={event => onChange({...value, boundedCost: event.currentTarget.checked})}/>{t("creation.limitCost")}</label>
      {value.boundedCost ? <label className="field-label"><span>{t("creation.maxCost")}</span><input aria-label={t("creation.maxCost")} type="number" min={0} max={1_000_000} step={0.01} value={value.cost} disabled={disabled} onChange={event => onChange({...value, cost: Number(event.currentTarget.value)})}/><small>{t("creation.boundedHint")}</small></label> : null}
    </div>
    <ResearchAuthorizationControls value={value.research} disabled={disabled} onChange={research => {const {research: _previous, ...rest} = value; onChange({...rest, ...(research ? {research} : {})});}}>
      <label className="creation-checkbox"><input type="checkbox" checked={value.capabilities.includes("asset.analysis")} disabled={disabled} onChange={event => toggle("asset.analysis", event.currentTarget.checked)}/>{t("creation.understandMaterials")}</label>
    </ResearchAuthorizationControls>
    <fieldset className="creation-intent-capabilities"><legend>{t("creation.intent.capabilities")}</legend>
      {mediaCapabilities.map(capability => <label key={capability}><input type="checkbox" checked={value.capabilities.includes(capability)} disabled={disabled} onChange={event => toggle(capability, event.currentTarget.checked)}/>{t(`creation.intent.${capability}`)}</label>)}
    </fieldset>
    {ceiling ? <><p className="quiet-text">{t("creation.intent.ceiling", {calls: ceiling.max_calls})}</p><button className="secondary-button" type="button" disabled={disabled || !expansion || !validCreationIntentOptions(value)} onClick={onExpandBudget}>{t("creation.intent.expandBudget")}</button></> : null}
  </div>;
}
