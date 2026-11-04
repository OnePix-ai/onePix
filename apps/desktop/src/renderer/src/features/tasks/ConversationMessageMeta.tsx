import { useEffect, useState } from "react";
import { useI18n } from "../../localization/LocaleProvider.js";

/** Update only while timing an active response. */
export function useConversationClock(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function ConversationSentTime({timestamp}:{readonly timestamp?:string|undefined}):React.JSX.Element|null {
  const {locale,t}=useI18n();
  if(timestamp===undefined)return null;
  const sent=new Date(timestamp);
  if(!Number.isFinite(sent.getTime()))return null;
  const today=new Date(),yesterday=new Date(today);
  yesterday.setDate(today.getDate()-1);
  const sameDay=(other:Date)=>sent.getFullYear()===other.getFullYear()&&sent.getMonth()===other.getMonth()&&sent.getDate()===other.getDate();
  const day=sameDay(today)?t("taskSession.timing.today"):sameDay(yesterday)?t("taskSession.timing.yesterday"):new Intl.DateTimeFormat(locale,{year:"numeric",month:"short",day:"numeric"}).format(sent);
  const time=new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(sent);
  return <time className="conversation-sent-time" dateTime={timestamp} title={new Intl.DateTimeFormat(locale,{dateStyle:"full",timeStyle:"long"}).format(sent)}>{day} {time}</time>;
}

export function ConversationElapsed({durationMs,live=false}:{readonly durationMs?:number|undefined;readonly live?:boolean|undefined}):React.JSX.Element|null {
  const {t}=useI18n();
  if(durationMs===undefined||!Number.isFinite(durationMs))return null;
  const seconds=Math.floor(Math.max(0,durationMs)/1000),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60);
  const duration=[...(hours?[`${hours}h`]:[]),...(hours||minutes?[`${minutes}m`]:[]),`${seconds%60}s`].join(" ");
  return <div aria-live="off" className="conversation-elapsed" role="timer">{t(live?"taskSession.timing.running":"taskSession.timing.elapsed",{duration})}</div>;
}
