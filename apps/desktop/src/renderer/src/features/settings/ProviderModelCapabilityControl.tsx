import { useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

interface ModelChoice {
  readonly model_id: string;
  readonly planning_capability?: "unknown" | "supported" | "unsupported" | undefined;
}

export function ProviderModelCapabilityControl({ disabled, models, onVerify }: {
  readonly disabled: boolean;
  readonly models: readonly ModelChoice[];
  readonly onVerify: (modelId: string) => void;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const [selection, setSelection] = useState("");
  const model = models.find((entry) => entry.model_id === selection) ?? models[0];
  if (model === undefined) return null;
  const state = model.planning_capability ?? "unknown";
  return <details className="provider-planning-diagnostics"><summary>{t("providers.planningDiagnostics")}</summary><div className="provider-models provider-capability-control">
    <label className="field-label">
      <span>{t("providers.capabilityModel")}</span>
      <select disabled={disabled} value={model.model_id} onChange={(event) => setSelection(event.currentTarget.value)}>
        {models.map((entry) => <option key={entry.model_id} value={entry.model_id}>{entry.model_id}</option>)}
      </select>
    </label>
    <span role="status">{t(state === "supported" ? "providers.planningSupported" : state === "unsupported" ? "providers.planningUnsupported" : "providers.pendingVerification")}</span>
    <small>{t("providers.capabilityProbeNotice")}</small>
    <button className="secondary-button" disabled={disabled} type="button" onClick={() => onVerify(model.model_id)}>{t("providers.verifyPlanning")}</button>
  </div></details>;
}
