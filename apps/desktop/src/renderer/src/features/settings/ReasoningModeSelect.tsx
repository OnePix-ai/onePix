import {
  type ModelReasoningCapabilityV1,
  type TextReasoningMode,
  textReasoningModeSchema,
  selectTextReasoningEffort,
} from "@onepix/model-ports/text-reasoning";
import { useI18n } from "../../localization/LocaleProvider.js";

export function ReasoningModeSelect({ value, capability, disabled, onChange }: {
  readonly value: TextReasoningMode;
  readonly capability?: ModelReasoningCapabilityV1 | undefined;
  readonly disabled?: boolean;
  readonly onChange: (value: TextReasoningMode) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const notice = (): string => {
    if (!capability) return t("reasoning.effectiveDefault");
    if (capability.json_mode === "unknown") return t("reasoning.effectiveJSONUnknown");
    if (capability.json_mode === "requires-disabled") {
      return capability.dialect === "reasoning-effort" && !capability.efforts.includes("none")
        ? t("reasoning.effectiveDefault") : t("reasoning.effectiveJSONDisabled");
    }
    if (capability.dialect === "reasoning-effort") {
      return t("reasoning.effectiveEffort", { effort: selectTextReasoningEffort(capability, { mode: value, effort: "high" }) });
    }
    if (value === "fast") return t("reasoning.effectiveDisabled");
    if (capability.dialect === "enable-thinking") return t("reasoning.effectiveEnabled");
    return t("reasoning.effectiveBudget", {
      minimum: capability.minimum_budget_tokens,
      maximum: capability.maximum_budget_tokens,
    });
  };
  return (
    <label className="field-label global-model-settings__field">
      <span>{t("reasoning.label")}</span>
      <select aria-label={t("reasoning.label")} disabled={disabled} value={value}
        onChange={event => onChange(textReasoningModeSchema.parse(event.currentTarget.value))}>
        <option value="auto">{t("reasoning.auto")}</option>
        <option value="fast">{t("reasoning.fast")}</option>
        <option value="deep">{t("reasoning.deep")}</option>
      </select>
      <small className="quiet-text">{notice()}</small>
    </label>
  );
}
