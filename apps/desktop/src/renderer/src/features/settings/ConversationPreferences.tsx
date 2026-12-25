import { ShieldCheck } from "lucide-react";
import { conversationPreferences, type ConversationPreferences as Preferences } from "@onepix/contracts/settings";
import { sessionPermissionSchema, type SessionPermission } from "@onepix/domain";
import { useSettings } from "../../settings/SettingsProvider.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export function PermissionChoice({value,onChange,disabled,global=false}: {
  value: SessionPermission;
  onChange: (mode: SessionPermission)=>void;
  disabled: boolean;
  global?: boolean;
}) {
  const { t } = useI18n();
  const settings = useSettings();
  const prefs = conversationPreferences(settings.snapshot);
  return <label className={global ? "settings-access" : "composer-access"} title={t(`conversation.${value}.hint`)}>
    {!global && <ShieldCheck size={16} aria-hidden/>}
    <select aria-label={t(global?"conversation.permission":"conversation.current")} value={value}
      disabled={disabled || settings.state !== "ready" || settings.saving}
      onChange={e=>onChange(sessionPermissionSchema.parse(e.currentTarget.value))}>
      {sessionPermissionSchema.options.map(mode => mode !== "auto" || prefs.autoReview || mode === value ?
        <option key={mode} value={mode} disabled={mode === "auto" && !prefs.autoReview}>{t(`conversation.${mode}`)}</option> : null)}
    </select>
  </label>;
}

function Row({label, hint, children, choice}: {label:string; hint:string; children?:React.ReactNode; choice?:boolean}) {
  const Element = choice ? "label" : "div";
  return <Element className="conversation-preference">
    <span className="preference-copy"><strong>{label}</strong><span>{hint}</span></span>
    {children}
  </Element>;
}

export function ConversationPreferences({section}: {section:"general"|"plugins"|"presets"}) {
  const { t } = useI18n();
  const settings = useSettings();
  const prefs = conversationPreferences(settings.snapshot);
  const disabled = settings.state !== "ready" || settings.saving;
  const update = (patch: Partial<Preferences>) => void settings.patch({
    conversation: conversationPreferences({conversation:{...prefs,...patch}}),
  });
  if (section==="plugins") return <>{(["autoReview","sessionSearch","voiceInput"] as const).map(key =>
    <Row choice key={key} label={t(`conversation.${key}`)} hint={t(`conversation.${key}.hint`)}>
      <input className="conversation-switch" type="checkbox" role="switch" aria-label={t(`conversation.${key}`)}
        disabled={disabled} checked={prefs[key]} onChange={event=>update({[key]:event.currentTarget.checked})}/>
    </Row>)}</>;
  if(section==="presets") return <>{sessionPermissionSchema.options.map(mode =>
    mode === "auto" && !prefs.autoReview ? null : <Row choice key={mode} label={t(`conversation.${mode}`)} hint={t(`conversation.${mode}.hint`)}>
      <input type="radio" name="agent-preset" aria-label={t(`conversation.${mode}`)} checked={prefs.permission===mode}
        disabled={disabled} onChange={()=>update({permission:mode})}/>
    </Row>)}</>;
  return <>
    <Row label={t("conversation.permission")} hint={t("conversation.permissionHint")}>
      <PermissionChoice global value={prefs.permission} disabled={disabled} onChange={permission=>update({permission})}/>
    </Row>
    <Row label={t("conversation.font")} hint={t("conversation.fontHint")}>
      <select disabled={disabled} value={prefs.fontSize} aria-label={t("conversation.font")}
        onChange={event=>update({fontSize:Number(event.currentTarget.value)})}>
        {Array.from({length:13},(_,index)=>index+12).map(size =>
          <option key={size} value={size}>{t("creation.work.textSize", { size })}</option>)}
      </select>
    </Row>
    <Row label={t("conversation.keys")} hint={t("conversation.keysHint")}>
      <select disabled={disabled} value={prefs.sendKey} aria-label={t("conversation.keys")}
        onChange={event=>update({sendKey:event.currentTarget.value==="mod-enter"?"mod-enter":"enter"})}>
        <option value="enter">{t("conversation.keysEnter")}</option>
        <option value="mod-enter">{t("conversation.keysModEnter")}</option>
      </select>
    </Row>
  </>;
}
