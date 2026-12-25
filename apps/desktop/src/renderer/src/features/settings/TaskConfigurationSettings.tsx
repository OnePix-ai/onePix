import { ManagementAction, ManagementInput, ManagementCheckbox } from "@onepix/dsh-integration/client";
import {useState} from "react";
import {DEFAULT_TASK_CONFIGURATION,type TaskConfigurationV2} from "@onepix/contracts/settings";
import {useI18n} from "../../localization/LocaleProvider.js";
import {useTaskConfiguration} from "../../settings/useTaskConfiguration.js";

type Limit = "max_calls" | "max_tool_calls" | "max_no_progress_retries";

export function TaskConfigurationSettings():React.JSX.Element {
  const {t}=useI18n();
  const settings=useTaskConfiguration(),configuration=settings.configuration;
  const [drafts,setDrafts] = useState<Partial<Record<Limit, string | undefined>>>({});
  const invalid = Object.values(drafts).some(text => text !== undefined);
  const update=(next:TaskConfigurationV2)=>void settings.patch({task_configuration:next});
  function saveLimit(field: Limit, value: number | null) {
    if (!configuration) return;
    setDrafts(current => ({...current, [field]: undefined}));
    update({...configuration, [field]: value});
  }
  function editLimit(field: Limit, text: string) {
    const value = Number(text);
    const max = field === "max_no_progress_retries" ? 10 : Number.MAX_SAFE_INTEGER;
    if (Number.isSafeInteger(value) && value >= 1 && value <= max) {
      saveLimit(field, value);
    } else {
      setDrafts(current => ({...current, [field]: text}));
    }
  }
  const disabled=!settings.ready;
  return <div className="task-configuration-settings">
    <p className="quiet-text">{t("settings.task.description")}</p>
    <div className="task-configuration-settings__limits">
      <div>
        <ManagementCheckbox label={t("settings.task.limitCalls")} disabled={disabled} checked={configuration?.max_calls!=null} onChange={checked => saveLimit("max_calls", checked ? 8 : null)}/>
        {configuration?.max_calls!=null?<label className="task-limit-value"><ManagementInput aria-label={t("creation.maxCalls")} type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} disabled={disabled} value={drafts.max_calls ?? configuration.max_calls} onChange={event=>editLimit("max_calls",event.currentTarget.value)}/></label>:null}
      </div>
      <div>
        <ManagementCheckbox label={t("settings.task.limitTools")} disabled={disabled} checked={configuration?.max_tool_calls!=null} onChange={checked => saveLimit("max_tool_calls", checked ? 30 : null)}/>
        {configuration?.max_tool_calls!=null?<label className="task-limit-value"><ManagementInput aria-label={t("settings.task.maxTools")} type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} disabled={disabled} value={drafts.max_tool_calls ?? configuration.max_tool_calls} onChange={event=>editLimit("max_tool_calls",event.currentTarget.value)}/></label>:null}
      </div>
      <div>
        <ManagementCheckbox label={t("settings.task.autoRecover")} disabled={disabled} checked={(configuration?.max_no_progress_retries??0)>0} onChange={checked => saveLimit("max_no_progress_retries", checked ? 2 : 0)}/>
        {configuration&&configuration.max_no_progress_retries>0?<label className="task-limit-value" title={t("settings.task.recoveryHint")}><ManagementInput aria-label={t("settings.task.recoveryAttempts")} type="number" min={1} max={10} step={1} disabled={disabled} value={drafts.max_no_progress_retries ?? configuration.max_no_progress_retries} onChange={event=>editLimit("max_no_progress_retries",event.currentTarget.value)}/></label>:null}
      </div>
    </div>
    <div>
      <label className="creation-checkbox">
        <input
          aria-describedby="temporary-video-hosting-description"
          type="checkbox"
          checked={settings.snapshot.beacon_enabled === true}
          disabled={settings.state !== "ready" || settings.saving}
          onChange={event => void settings.patch({ beacon_enabled: event.currentTarget.checked })}
        />
        {t("settings.task.temporaryVideoHosting")}
      </label>
      <p className="quiet-text" id="temporary-video-hosting-description">{t("settings.task.temporaryVideoHostingDescription")}</p>
    </div>
    {invalid||settings.state==="ready"&&!configuration?<p role="alert" className="error-text">{t("settings.task.invalid")}</p>:null}
    {settings.state==="ready"&&!configuration?<ManagementAction type="button" onClick={()=>update(DEFAULT_TASK_CONFIGURATION)}>{t("settings.task.reset")}</ManagementAction>:null}
    {settings.error?<p role="alert" className="error-text">{t(settings.error==="load"?"settings.language.loadError":"settings.language.error")}</p>:null}
  </div>;
}
