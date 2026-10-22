import type {CreationAuthorizationV1} from "@onepix/domain";
import {useI18n} from "../../localization/LocaleProvider.js";

export type TaskCreationMode=CreationAuthorizationV1["execution_policy"]["mode"];
/** Compact task choices share the existing source toolbar and wrap with its contents. */
export function TaskCreationControls({mode,understand,research,disabled,publishGlobalAssets,onGlobalAssetPublicationChange,onModeChange,onUnderstandChange,onResearchChange}:{
  mode:TaskCreationMode;understand:boolean;research:boolean;disabled:boolean;publishGlobalAssets?:boolean;onGlobalAssetPublicationChange?(checked:boolean):void;
  onModeChange(mode:TaskCreationMode):void;onUnderstandChange(checked:boolean):void;onResearchChange(checked:boolean):void;
}):React.JSX.Element {
 const {t}=useI18n();
 return <>
  <select className="task-creation-mode" aria-label={t("creation.mode")} disabled={disabled} value={mode} onChange={event=>onModeChange(event.currentTarget.value as TaskCreationMode)}>
   <option value="plan_review">{t("creation.planRecommended")}</option><option value="interactive">{t("creation.interactive")}</option><option value="direct">{t("creation.direct")}</option>
  </select>
  <label className="creation-checkbox task-creation-choice"><input type="checkbox" checked={understand} disabled={disabled} onChange={event=>onUnderstandChange(event.currentTarget.checked)}/>{t("creation.understandMaterials")}</label>
  <label className="creation-checkbox task-creation-choice"><input type="checkbox" checked={research} disabled={disabled} onChange={event=>onResearchChange(event.currentTarget.checked)}/>{t("research.allow")}</label>
  {onGlobalAssetPublicationChange?<label className="creation-checkbox task-creation-choice"><input type="checkbox" checked={publishGlobalAssets??false} disabled={disabled} onChange={event=>onGlobalAssetPublicationChange(event.currentTarget.checked)}/>{t("creation.publishGlobalAssets")}</label>:null}
 </>;
}
