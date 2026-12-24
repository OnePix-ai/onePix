import { conversationTrace, type ConversationReceipt, type ConversationTrace, type TaskResourceUsageV1 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useWorkspaceClient } from "../../workspace-client.js";
import { DetailDialog } from "./ConversationDetails.js";
import { CreationStageCard } from "./CreationStageCard.js";
import type { TaskConversationTurn } from "./task-conversation-turns.js";
import "./conversation-trace.css";

export function useConversationTrace(detail: TaskSessionDetailViewV1, history: OnePixApi["history"]) {
  const run = detail.runs.find(item => item.selected) ?? detail.runs.at(-1);
  const task = run?.task_id;
  const [stored, setStored] = useState<{task_id:string; usage:TaskResourceUsageV1}>();
  useEffect(() => {
    let disposed = false;
    if (task && history?.resourceUsage) {
      void history.resourceUsage(task).then(usage => {
        if (!disposed) setStored(usage ? {task_id:task, usage} : undefined);
      }, () => { if (!disposed) setStored(undefined); });
    }
    return () => { disposed = true; };
  }, [history, task, run?.updated_at, run?.status]);
  return useMemo(() => conversationTrace(detail, stored?.task_id === task ? stored : undefined),
    [detail, stored, task]);
}

function Copy({text, label, showLabel=false}: {text:string; label:string; showLabel?:boolean}) {
  const {t} = useI18n();
  const Chat = useWorkspaceClient().chat;
  const {copied,onCopy} = Chat.useClipboardCopy(text);
  const name = copied ? t("conversation.trace.copied") : label;
  return <Chat.Button size="sm" title={name} aria-label={name} onClick={onCopy}
    icon={copied ? <Chat.Copied /> : <Chat.Copy />}>{showLabel ? name : null}</Chat.Button>;
}

function InputUsage({trace}: {trace:ConversationTrace}) {
  const {t,locale} = useI18n();
  const {Database} = useWorkspaceClient().chat;
  if (trace.estimated_input_tokens === undefined) return null;
  const hint = t("conversation.trace.inputHint", {measured:trace.measured_requests ?? 0, total:trace.model_requests});
  return <span title={hint}><Database />{t("conversation.trace.input", {tokens:trace.estimated_input_tokens.toLocaleString(locale)})}</span>;
}

export function ConversationMetrics({trace}: {trace:ConversationTrace}) {
  const {t,locale} = useI18n();
  const {Gauge,Database} = useWorkspaceClient().chat;
  const {context,selected_run:run} = trace;
  const usage = run?.usage;
  const percent = context && Math.round(context.input_tokens * 100 / context.input_budget_tokens);
  const tokens = usage && usage.input_tokens !== null && usage.output_tokens !== null
    ? usage.input_tokens + usage.output_tokens : undefined;
  const runHint = usage && run && [run.task_id, t("workspace.resource.inputTokens") + " " + (usage.input_tokens ?? "—"),
    t("workspace.resource.outputTokens") + " " + (usage.output_tokens ?? "—")].join(" · ");
  return <div role="group" aria-label={t("conversation.trace.metrics")} className="conversation-metrics">
    {trace.partial && <span>{t("conversation.trace.partial")}</span>}
    <span title={t("conversation.trace.calls",{models:trace.model_requests,tools:trace.tools})}>
      <Gauge />{t("conversation.trace.counts",{turns:trace.turns,steps:trace.steps})}
    </span>
    <InputUsage trace={trace} />
    {tokens !== undefined && Number.isSafeInteger(tokens) && <span title={runHint}>
      <Database />{t("conversation.trace.runTokens",{tokens:(usage?.token_reporting === "partial" ? "≥ " : "") + tokens.toLocaleString(locale)})}
    </span>}
    {usage && usage.cache_hits !== null && !!usage.cache_eligible_lookups && <span title={run?.task_id}>
      {t("workspace.resource.cacheRate")} {Math.round(100 * usage.cache_hits / usage.cache_eligible_lookups)}%
    </span>}
    {context && percent !== undefined && <span title={t("conversation.trace.context",{
      used:context.input_tokens.toLocaleString(locale),max:context.input_budget_tokens.toLocaleString(locale)})}>
      <svg aria-hidden="true" viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5">
        <circle cx="9" cy="9" r="7" opacity=".22"/>
        <circle cx="9" cy="9" r="7" pathLength="100" strokeDasharray={Math.min(100, percent) + " 100"} transform="rotate(-90 9 9)" />
      </svg>{percent}%
    </span>}
  </div>;
}

function isIssue(event: ConversationReceipt) {
  return event.type === "assistant.failure" || event.type === "system.notice" ||
    ("status" in event && ["unknown","failed","cancelled","yielded"].includes(event.status)) ||
    (event.type === "creation.stage" && !!event.summary?.disposition);
}

function Receipt({event}: {event: ConversationReceipt}) {
  const {t} = useI18n();
  switch (event.type) {
    case "creation.stage":
      return <CreationStageCard payload={{type:event.type,status:event.status,label:event.label ?? t("conversation.trace.event"),
        review:false,summary:event.summary}} stage={event.stage} revision={event.document_revision} historical/>;
    case "process.activity":
      return <>{t(`taskSession.process.${event.kind}`)} · {t(`taskSession.process.status.${event.status}`)} · {event.item_count}</>;
    case "resource.activity": return <>{t("conversation.trace.resources")} · {event.actions.join(", ")}</>;
    case "run.linked": return <>{t("conversation.trace.run")} · <code>{event.task_id}</code></>;
    case "plan.linked": return <>{t("conversation.trace.plan")} · #{event.request_sequence}</>;
    case "assistant.failure": return <>{event.failure_stage} · <code>{event.code}</code></>;
    case "system.notice": return <>{t(`taskSession.notice.${event.notice}`)} {event.code && <code>{event.code}</code>}</>;
  }
}

function TraceDialog({trace, turn=false, close}: {trace:ConversationTrace; turn?:boolean; close:()=>void}) {
  const {t,locale} = useI18n();
  const [filter,setFilter] = useState("");
  const [issues,setIssues] = useState(false);
  const query = filter.trim().toLowerCase();
  const events = trace.events.filter(item => (!issues || isIssue(item)) &&
    (!query || JSON.stringify(item).toLowerCase().includes(query)));
  const clock = new Intl.DateTimeFormat(locale, {hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  return <DetailDialog title={t(turn ? "conversation.trace.turnTitle" : "conversation.trace.title")} onClose={close}>
    <div className="conversation-trace">
      <div className="conversation-trace-controls">
        <input type="search" aria-label={t("conversation.trace.search")} placeholder={t("conversation.trace.search")}
          value={filter} onChange={event=>setFilter(event.target.value)}/>
        <label><input type="checkbox" checked={issues} onChange={event=>setIssues(event.target.checked)}/>{t("conversation.trace.filter")}</label>
        <Copy showLabel text={JSON.stringify({...trace,events},null,2)} label={t("conversation.trace.copy")}/>
      </div>
      <p>{trace.partial && !turn && t("conversation.trace.partial")} {t("conversation.trace.diagnostic")}</p>
      <p>{t("conversation.trace.calls",{models:trace.model_requests,tools:trace.tools})}</p>
      {events.length === 0 && <p>{t("conversation.trace.empty")}</p>}
      <ol>{events.map(item=><li key={item.event_id} data-issue={isIssue(item)}>
        <div><span>#{item.sequence}</span> <time dateTime={item.timestamp} title={item.timestamp}>{clock.format(new Date(item.timestamp))}</time></div>
        <div><Receipt event={item}/>
          <small>{item.event_id}{item.action_event_id && " · " + item.action_event_id}</small>
        </div>
      </li>)}</ol>
    </div>
  </DetailDialog>;
}

export function ConversationTraceButton({trace, host}: {
  trace: ConversationTrace;
  host: HTMLElement | null | undefined;
}) {
  const {t} = useI18n();
  const {Button, Inspect} = useWorkspaceClient().chat;
  const [open,setOpen] = useState(false);
  // Embedded composers have no task header. A null host is still mounting.
  if (host === null) return null;
  const action = <div className="conversation-trace-action">
    <Button aria-haspopup="dialog" size="sm" icon={<Inspect />} onClick={()=>setOpen(true)}>
      {t("conversation.trace.open")}
    </Button>
    {open && <TraceDialog trace={trace} close={()=>setOpen(false)}/>}
  </div>;
  return host ? createPortal(action, host) : action;
}

export function TurnActions({turn,session}: {turn:TaskConversationTurn; session:string}) {
  const {t,locale} = useI18n();
  const Chat = useWorkspaceClient().chat;
  const [open,setOpen] = useState(false);
  const trace = useMemo(()=>conversationTrace({task_session_id:session,conversation:turn.items}),[session,turn.items]);
  const messages = turn.items.flatMap(({payload})=>payload.type==="assistant.reply" ? [payload.message] : []);
  const sent = turn.items.findLast(item=>item.payload.type==="assistant.reply")?.timestamp;
  const inspect = t("conversation.trace.openTurn");
  if (!messages.length && !trace.events.length) return null;
  return <div className="conversation-turn-actions">
    {!!messages.length && <Copy text={messages.join("\n\n")} label={t("conversation.trace.copyReply")}/>}
    {!!trace.events.length && <Chat.Button icon={<Chat.Inspect/>} size="sm" aria-haspopup="dialog"
      aria-label={inspect} title={inspect} onClick={()=>setOpen(true)}/>}
    <InputUsage trace={trace}/>
    {sent && <span title={sent}>{new Date(sent).toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"})}</span>}
    {open && <TraceDialog turn trace={trace} close={()=>setOpen(false)}/>}
  </div>;
}
