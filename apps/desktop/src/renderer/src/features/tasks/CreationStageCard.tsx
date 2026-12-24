import type {CreationStage, TaskConversationEventV1} from "@onepix/domain";
import type {MessageKey} from "../../localization/catalogs.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {useWorkspaceClient} from "../../workspace-client.js";
type Payload=Extract<TaskConversationEventV1["payload"],{type:"creation.stage"}>;

const labels: Readonly<Record<string, MessageKey>> = {
 "Action started":"creation.process.action.started","Action completed":"creation.process.action.completed",
 "Action failed":"creation.process.action.failed","Action result unknown":"creation.process.action.unknown","Action running":"creation.process.action.running",
 "Model request started":"creation.process.model.started","Model request failed":"creation.process.model.failed",
 "Model result unknown":"creation.process.model.unknown","Model request retried":"creation.process.model.retried",
 "Creation continued":"creation.process.flow.continued","Creation cancelled":"creation.process.flow.cancelled",
 "Creation paused":"creation.process.flow.paused","Creation failed":"creation.process.flow.failed","Creation finished":"creation.process.flow.finished",
 "Review submitted":"creation.process.flow.review","Automatic recovery paused after no progress":"creation.process.flow.recoveryExhausted",
 "Creation paused: repeated successful operations made no work progress":"creation.process.flow.noProgress",
 "Creation paused: original operation requires attention":"creation.process.flow.attention",
};

export function OperationAttempts({events}:{readonly events?:readonly TaskConversationEventV1[]|undefined}):React.JSX.Element|null {
 const {t,locale}=useI18n();
 const {Disclosure}=useWorkspaceClient().chat;
 if(!events||events.length<2)return null;
 const clock=new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit",second:"2-digit"});
 return <Disclosure className="creation-operation-attempts" state="idle" title={t("creation.process.history",{count:events.length})}>
  <ol>{events.map(event=>{
   const stage=event.payload.type==="creation.stage"?event.payload:undefined;
   const description=stage?.summary?.disposition?t(`creation.process.disposition.${stage.summary.disposition}`):t(`creation.process.status.${stage?.status??"completed"}`);
   return <li key={event.event_id}><time dateTime={event.timestamp}>{clock.format(new Date(event.timestamp))}</time>{" · "}{description}</li>;
  })}</ol>
 </Disclosure>;
}

export function CreationStageCard({payload,stage,revision,attempts,partialSeriesAudio,historical}:{readonly payload:Payload;readonly stage?:CreationStage|undefined;readonly revision?:number|undefined;readonly attempts?:readonly TaskConversationEventV1[]|undefined;readonly partialSeriesAudio?:boolean;readonly historical?:boolean}):React.JSX.Element{
 const {t,locale}=useI18n(),summary=payload.summary;
 const {Tool}=useWorkspaceClient().chat;
 const format=new Intl.NumberFormat(locale,{maximumFractionDigits:1});
 const lead=summary?.tool??(summary?.operation==="revise_document"?t("creation.process.editDocument"):undefined);
 const facts=summary?.facts.slice(0,lead&&!historical?2:3).map(fact=>{
  if(fact.kind==="outcome")return t(`creation.process.outcome.${fact.value}`);
  if(fact.kind==="error")return t(`creation.process.error.${fact.value}`);
  return t(`creation.process.${fact.kind}`,{value:format.format(fact.kind==="elapsed_ms"?fact.value/1000:fact.value)});
 })??[];
 const text=[lead,...facts].filter(Boolean).join(" · ");
 const budget=summary?.context_budget;
 const contextText=budget?t("creation.process.contextBudget",{
  budget:format.format(budget.input_budget_tokens),source:t(`contextBudget.source.${budget.source}`),
 }):undefined;
 const label=Object.hasOwn(labels,payload.label)?labels[payload.label]:undefined;
 const title=partialSeriesAudio&&payload.label==="Creation finished"?t("creation.series.delivery.audioPending"):
  summary?.disposition?t(`creation.process.disposition.${summary.disposition}`):label?t(label):payload.label;
 return <section className="creation-stage-card creation-process-card" data-stage-status={payload.status}>
  <Tool title={title} state={payload.status==="failed"?"error":payload.status==="running"?(historical?"idle":"ongoing"):
   payload.status==="completed"?"done":"warning"}>
   <small>{[stage&&t(`skill.stage.${stage}`),revision!==undefined&&t("creation.process.revision",{value:revision}),t(`creation.process.status.${payload.status}`)].filter(Boolean).join(" · ")}</small>
   {text||contextText?<p className="creation-process-summary" aria-label={t("creation.process.summary")} title={[text,contextText].filter(Boolean).join(" · ")}>
    {text}{text&&contextText?<br/>:null}{contextText}
   </p>:null}
   <OperationAttempts events={attempts}/>
  </Tool>
 </section>;
}
