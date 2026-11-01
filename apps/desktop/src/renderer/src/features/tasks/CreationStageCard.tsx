import type {TaskConversationEventV1} from "@onepix/domain";
import {useI18n} from "../../localization/LocaleProvider.js";
type Payload=Extract<TaskConversationEventV1["payload"],{type:"creation.stage"}>;

export function CreationStageCard({payload,stage,revision}:{readonly payload:Payload;readonly stage?:string|undefined;readonly revision?:number|undefined}):React.JSX.Element{
 const {t,locale}=useI18n(),summary=payload.summary;
 const format=new Intl.NumberFormat(locale,{maximumFractionDigits:1});
 const lead=summary?.tool??(summary?.operation==="revise_document"?t("creation.process.editDocument"):undefined);
 const facts=summary?.facts.slice(0,lead?2:3).map(fact=>{
  if(fact.kind==="outcome")return t(`creation.process.outcome.${fact.value}`);
  if(fact.kind==="error")return t(`creation.process.error.${fact.value}`);
  return t(`creation.process.${fact.kind}`,{value:format.format(fact.kind==="elapsed_ms"?fact.value/1000:fact.value)});
 })??[];
 const text=[lead,...facts].filter(Boolean).join(" · ");
 return <section className="creation-stage-card creation-process-card" data-stage-status={payload.status}>
  <small>{stage} · 第 {revision} 版 · {payload.status}</small>
  <p>{payload.label}</p>
  {text?<p className="creation-process-summary" aria-label={t("creation.process.summary")} title={text}>{text}</p>:null}
 </section>;
}
