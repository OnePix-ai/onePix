import {useEffect,useState} from "react";
import {DEFAULT_TASK_CONFIGURATION,type TaskConfigurationV2} from "@onepix/contracts/settings";
import {useI18n} from "../../localization/LocaleProvider.js";
import {useTaskConfiguration} from "../../settings/useTaskConfiguration.js";

export function TaskConfigurationSettings():React.JSX.Element {
  const {t}=useI18n();
  const settings=useTaskConfiguration(),configuration=settings.configuration;
  const [calls,setCalls]=useState("8"),[cost,setCost]=useState("1"),[invalid,setInvalid]=useState(false);
  const [toolCalls,setToolCalls]=useState("30"),[retries,setRetries]=useState("2");
  const configKey=JSON.stringify(configuration);
  useEffect(()=>{
    if(configuration?.max_calls!=null)setCalls(String(configuration.max_calls));
    if(configuration?.max_tool_calls!=null)setToolCalls(String(configuration.max_tool_calls));
    if(configuration?.max_no_progress_retries)setRetries(String(configuration.max_no_progress_retries));
    if(configuration?.cost_policy.kind==="bounded")setCost(String(configuration.cost_policy.max_cost_microunits/1_000_000));
    setInvalid(false);
  },[configKey]);
  const update=(next:TaskConfigurationV2)=>void settings.patch({task_configuration:next});
  const disabled=!settings.ready;
  return <section className="task-configuration-settings" aria-labelledby="task-configuration-heading">
    <div className="section-heading"><div><h3 id="task-configuration-heading">{t("settings.task.heading")}</h3><p className="quiet-text">{t("settings.task.description")}</p></div></div>
    <div className="task-configuration-settings__limits">
      <div>
        <label className="creation-checkbox"><input type="checkbox" disabled={disabled} checked={configuration?.max_calls!=null} onChange={event=>{if(configuration)update({...configuration,max_calls:event.currentTarget.checked?8:null});}}/>{t("settings.task.limitCalls")}</label>
        {configuration?.max_calls!=null?<label className="field-label"><span>{t("creation.maxCalls")}</span><input aria-label={t("creation.maxCalls")} type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} disabled={disabled} value={calls} onChange={event=>{const text=event.currentTarget.value;setCalls(text);const count=Number(text),valid=text!==""&&Number.isSafeInteger(count)&&count>0;setInvalid(!valid);if(valid)update({...configuration,max_calls:count});}}/></label>:null}
      </div>
      <div>
        <label className="creation-checkbox"><input type="checkbox" disabled={disabled} checked={configuration?.max_tool_calls!=null} onChange={event=>{if(configuration)update({...configuration,max_tool_calls:event.currentTarget.checked?30:null});}}/>{t("settings.task.limitTools")}</label>
        {configuration?.max_tool_calls!=null?<label className="field-label"><span>{t("settings.task.maxTools")}</span><input aria-label={t("settings.task.maxTools")} type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} disabled={disabled} value={toolCalls} onChange={event=>{const text=event.currentTarget.value;setToolCalls(text);const count=Number(text),valid=text!==""&&Number.isSafeInteger(count)&&count>0;setInvalid(!valid);if(valid)update({...configuration,max_tool_calls:count});}}/></label>:null}
      </div>
      <div>
        <label className="creation-checkbox"><input type="checkbox" disabled={disabled} checked={configuration?.cost_policy.kind==="bounded"} onChange={event=>{if(configuration)update({...configuration,cost_policy:event.currentTarget.checked?{kind:"bounded",max_cost_microunits:1_000_000}:{kind:"unknown_allowed"}});}}/>{t("creation.limitCost")}</label>
        {configuration?.cost_policy.kind==="bounded"?<label className="field-label"><span>{t("creation.maxCost")}</span><input aria-label={t("creation.maxCost")} type="number" min={0} max={1_000_000} step={0.01} disabled={disabled} value={cost} onChange={event=>{const text=event.currentTarget.value;setCost(text);const amount=Number(text),valid=text!==""&&Number.isFinite(amount)&&amount>=0&&amount<=1_000_000;setInvalid(!valid);if(valid)update({...configuration,cost_policy:{kind:"bounded",max_cost_microunits:Math.round(amount*1_000_000)}});}}/><small>{t("creation.boundedHint")}</small></label>:null}
      </div>
      <div>
        <label className="creation-checkbox"><input type="checkbox" disabled={disabled} checked={(configuration?.max_no_progress_retries??0)>0} onChange={event=>{if(configuration)update({...configuration,max_no_progress_retries:event.currentTarget.checked?2:0});}}/>{t("settings.task.autoRecover")}</label>
        {configuration&&configuration.max_no_progress_retries>0?<label className="field-label"><span>{t("settings.task.recoveryAttempts")}</span><input aria-label={t("settings.task.recoveryAttempts")} type="number" min={1} max={10} step={1} disabled={disabled} value={retries} onChange={event=>{const text=event.currentTarget.value;setRetries(text);const count=Number(text),valid=text!==""&&Number.isInteger(count)&&count>=1&&count<=10;setInvalid(!valid);if(valid)update({...configuration,max_no_progress_retries:count});}}/><small>{t("settings.task.recoveryHint")}</small></label>:null}
      </div>
    </div>
    {invalid||settings.state==="ready"&&!configuration?<p role="alert" className="error-text">{t("settings.task.invalid")}</p>:null}
    {settings.state==="ready"&&!configuration?<button className="secondary-button" type="button" onClick={()=>update(DEFAULT_TASK_CONFIGURATION)}>{t("settings.task.reset")}</button>:null}
    {settings.error?<p role="alert" className="error-text">{t(settings.error==="load"?"settings.language.loadError":"settings.language.error")}</p>:null}
  </section>;
}
