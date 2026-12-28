import type {CreationStage, TaskConversationEventV1} from "@onepix/domain";
import type {MessageKey} from "../../localization/catalogs.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {useWorkspaceClient} from "../../workspace-client.js";
import { formatModelRateLimit } from "./model-rate-limit.js";
import { formatCreationInterruption } from "./creation-interruption.js";
type Payload=Extract<TaskConversationEventV1["payload"],{type:"creation.stage"}>;

export const creationStageLabels: Readonly<Record<string, MessageKey>> = {
 "Model response received":"creation.process.model.received",
 "Context compaction started":"creation.process.compaction.started",
 "Context compaction completed":"creation.process.compaction.completed",
 "Context compaction failed":"creation.process.compaction.failed",
 "Action started":"creation.process.action.started","Action completed":"creation.process.action.completed",
 "Action failed":"creation.process.action.failed","Action result unknown":"creation.process.action.unknown","Action running":"creation.process.action.running",
 "Model request started":"creation.process.model.started","Model request failed":"creation.process.model.failed",
 "Model result unknown":"creation.process.model.unknown","Model request retried":"creation.process.model.retried",
 "Creation continued":"creation.process.flow.continued","Creation cancelled":"creation.process.flow.cancelled",
 "Creation interrupted":"creation.interruption.title",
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

export function CreationStageCard({payload,stage,revision,attempts,partialSeriesAudio,historical,compact,liveStep}:{readonly payload:Payload;readonly stage?:CreationStage|undefined;readonly revision?:number|undefined;readonly attempts?:readonly TaskConversationEventV1[]|undefined;readonly partialSeriesAudio?:boolean;readonly historical?:boolean;readonly compact?:boolean;readonly liveStep?:boolean}):React.JSX.Element{
 const {t,locale}=useI18n(),summary=payload.summary;
 const {Tool}=useWorkspaceClient().chat;
 if(payload.interruption){
  const interruption=formatCreationInterruption(payload.interruption,t,locale,stage,revision);
  return <div className={historical?"quiet-text":"task-session-turn-failure"} role={historical?undefined:"alert"}>
   <strong>{interruption.title}</strong>
   {interruption.details && <p>{interruption.details}</p>}
   <p>{interruption.dispatch}{!historical && <>{" "}{interruption.action}</>}</p>
  </div>;
 }
 const format=new Intl.NumberFormat(locale,{maximumFractionDigits:1});
 const lead=summary?.tool??(summary?.operation==="revise_document"?t("creation.process.editDocument"):undefined);
 const start=attempts?.[0]?.payload;
 const previous=compact && start?.type==="creation.stage" && start.summary?.operation===summary?.operation ? start.summary : undefined;
 const measures=[...summary?.facts??[],...(previous?.facts??[]).filter(fact=>!summary?.facts.some(item=>item.kind===fact.kind))];
 const facts=measures.slice(0,lead&&!historical?2:3).map(fact=>{
  if(fact.kind==="outcome")return t(`creation.process.outcome.${fact.value}`);
  if(fact.kind==="error")return t(`creation.process.error.${fact.value}`);
  return t(`creation.process.${fact.kind}`,{value:format.format(fact.kind==="elapsed_ms"?fact.value/1000:fact.value)});
 });
 const limit=payload.rate_limit && formatModelRateLimit(payload.rate_limit,t,locale,summary?.operation==="compaction");
 const text=limit?.details ?? [lead,...facts].filter(Boolean).join(" · ");
 const budget=summary?.context_budget??previous?.context_budget;
 const contextText=budget&&!limit?t("creation.process.contextBudget",{
  budget:format.format(budget.input_budget_tokens),source:t(`contextBudget.source.${budget.source}`),
 }):undefined;
 const label=Object.hasOwn(creationStageLabels,payload.label)?creationStageLabels[payload.label]:undefined;
 const failure=payload.workspace_failure ?? payload.history_failure;
 const title=limit?.title ?? (failure?t(`creation.failure.${failure}`):
  liveStep&&payload.label==="Model request started"?t("creation.process.model.thinking"):
  partialSeriesAudio&&payload.label==="Creation finished"?t("creation.series.delivery.audioPending"):
  summary?.disposition?t(`creation.process.disposition.${summary.disposition}`):label?t(label):payload.label);
 return <section className="creation-stage-card creation-process-card" data-stage-status={payload.status}>
  <Tool title={title} state={payload.status==="failed"?"error":payload.status==="running"?(historical?"idle":"ongoing"):
   payload.status==="completed"?"done":"warning"}>
   {!compact && <small>{[stage&&t(`skill.stage.${stage}`),revision!==undefined&&t("creation.process.revision",{value:revision}),t(`creation.process.status.${payload.status}`)].filter(Boolean).join(" · ")}</small>}
   {text||contextText?<p className="creation-process-summary" aria-label={t("creation.process.summary")} title={[text,contextText].filter(Boolean).join(" · ")}>
    {text}{text&&contextText?<br/>:null}{contextText}
   </p>:null}
   {(!compact || (attempts?.length??0)>2) && <OperationAttempts events={attempts}/>}
  </Tool>
 </section>;
}
