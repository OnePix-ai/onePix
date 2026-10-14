import { creationResearchActionSchema, type CreationResearchAuthorizationV1 } from "@onepix/domain";
import type { ReactNode } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

const browserActions = creationResearchActionSchema.options.filter(action => action !== "web.search");
function browserChoice(): CreationResearchAuthorizationV1 {
  return {schema_version:1,allowed_actions:[...browserActions],connectors:[],network_policy:"public_only",
    budget:{max_operations:32,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:{kind:"bounded",max_cost_microunits:0}}};
}
/** User-owned input; connector availability never turns it on. */
export function ResearchAuthorizationControls({value,disabled,onChange,children}: {
  value:CreationResearchAuthorizationV1|undefined;
  disabled:boolean;
  onChange(value:CreationResearchAuthorizationV1|undefined):void;
  children?: ReactNode;
}) {
  const {t}=useI18n();
  return <div className="creation-research-controls">
    <div className="creation-option-toggles">
      {children}
      <label className="creation-checkbox"><input type="checkbox" checked={value!==undefined} disabled={disabled} onChange={event=>onChange(event.target.checked?browserChoice():undefined)} />{t("research.allow")}</label>
    </div>
    {value ? <>
      <p className="quiet-text">{t("research.budget")}</p>
      <div className="creation-research-fields">
        <label className="field-label"><span>{t("research.operations")}</span><input type="number" min={1} max={1000} value={value.budget.max_operations} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,max_operations:Number(event.target.value)}})}/></label>
        <label className="field-label"><span>{t("research.requests")}</span><input type="number" min={1} max={10000} value={value.budget.max_network_requests} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,max_network_requests:Number(event.target.value)}})}/></label>
        <label className="field-label"><span>{t("research.bytes")}</span><input type="number" min={1} max={1024} value={value.budget.max_bytes/1048576} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,max_bytes:Number(event.target.value)*1048576}})}/></label>
        <label className="field-label"><span>{t("research.time")}</span><input type="number" min={1} max={3600} value={value.budget.max_time_ms/1000} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,max_time_ms:Number(event.target.value)*1000}})}/></label>
        {value.budget.cost_policy.kind==="bounded" ? <label className="field-label"><span>{t("research.costLimit")}</span><input type="number" min={0} max={1000000} step={0.01} value={value.budget.cost_policy.max_cost_microunits/1000000} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,cost_policy:{kind:"bounded",max_cost_microunits:Math.round(Number(event.target.value)*1000000)}}})}/></label> : null}
      </div>
      <div className="creation-option-toggles">
      {(["exa","tavily"] as const).map(id=><label className="creation-checkbox" key={id}><input type="checkbox" checked={value.connectors.includes(id)} disabled={disabled} onChange={event=>{
        const connectors=event.target.checked?[...value.connectors,id]:value.connectors.filter(candidate=>candidate!==id);
        onChange({...value,connectors,allowed_actions:connectors.length?["web.search",...browserActions]:[...browserActions]});
      }}/>{t(id==="exa"?"research.exa":"research.tavily")}</label>)}
      <label className="creation-checkbox"><input type="checkbox" checked={value.budget.cost_policy.kind==="unknown_allowed"} disabled={disabled} onChange={event=>onChange({...value,budget:{...value.budget,cost_policy:event.target.checked?{kind:"unknown_allowed"}:{kind:"bounded",max_cost_microunits:0}}})}/>{t("research.unknownCost")}</label>
      </div>
      <p className="quiet-text">{t("research.scope")}</p>
    </> : null}
  </div>;
}
