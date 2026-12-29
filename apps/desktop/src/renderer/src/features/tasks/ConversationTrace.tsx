import { conversationTrace, type ConversationReceipt, type ConversationTrace, type TaskResourceUsageV1 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useWorkspaceClient } from "../../workspace-client.js";
import { DetailDialog } from "./ConversationDetails.js";
import { TraceReceipt } from "./TraceReceipt.js";
import { creationStageLabels } from "./CreationStageCard.js";
import { formatModelRateLimit } from "./model-rate-limit.js";
import { formatCreationInterruption } from "./creation-interruption.js";
import { reportFacts, reportTitle } from "./CollaborationCard.js";
import { isFailureReceiptEcho, recoveryPause, type TaskConversationTurn } from "./task-conversation-turns.js";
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

function InputUsage({trace,turn=false,expanded=false}: {trace:ConversationTrace; turn?:boolean; expanded?:boolean}) {
  const {t,locale} = useI18n();
  const {Database} = useWorkspaceClient().chat;
  const {context,estimated_input_tokens:total} = trace;
  const hint = t("conversation.trace.inputHint", {measured:trace.measured_requests ?? 0, total:trace.model_requests});
  const details = context && t("conversation.trace.contextDetails", {
    percent:context.utilization_percent.toLocaleString(locale),
    used:context.input_tokens.toLocaleString(locale),max:context.input_budget_tokens.toLocaleString(locale),
  });
  return <>
    {total !== undefined && <span title={hint}>
      <Database />{t(turn ? "conversation.trace.turnInput" : "conversation.trace.input", {tokens:total.toLocaleString(locale)})}
    </span>}
    {context && <span title={details}>
      <svg aria-hidden="true" viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5">
        <circle cx="9" cy="9" r="7" opacity=".22"/>
        <circle cx="9" cy="9" r="7" pathLength="100" strokeDasharray={Math.min(100, context.utilization_percent) + " 100"} transform="rotate(-90 9 9)" />
      </svg>{expanded ? details : t("conversation.trace.context",{percent:context.utilization_percent.toLocaleString(locale)})}
    </span>}
  </>;
}

export function ConversationMetrics({trace}: {trace:ConversationTrace}) {
  const {t,locale} = useI18n();
  const {Gauge,Database} = useWorkspaceClient().chat;
  const {selected_run:run} = trace;
  const usage = run?.usage;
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
  </div>;
}

function isIssue(event: Entry) {
  if (event.type === "creation.stage" && event.collaboration)
    return ["failed","cancelled","interrupted"].includes(event.collaboration.status);
  return event.type === "assistant.failure" || event.type === "system.notice" ||
    ("status" in event && ["unknown","failed","cancelled","yielded"].includes(event.status)) ||
    (event.type === "creation.stage" && !!event.summary?.disposition);
}

type Boundary = ConversationTrace["boundaries"][number];
type Entry = Boundary | ConversationReceipt;
type Category = "all" | "model" | "tool" | "messages";
type T = ReturnType<typeof useI18n>["t"];

function describe(event: Entry,t:T) {
  switch (event.type) {
    case "user.message": return t("conversation.trace.user");
    case "assistant.reply": return t("conversation.trace.assistant");
    case "creation.stage": {
      if (event.collaboration) return reportTitle(event.collaboration,t);
      const failure = event.workspace_failure ?? event.history_failure;
      if (failure) return t(`creation.failure.${failure}`);
      const label=event.label && creationStageLabels[event.label];
      return label ? t(label) : t("conversation.trace.event");
    }
    case "process.activity": return t(`taskSession.process.${event.kind}`);
    case "resource.activity": return t("conversation.trace.resources");
    case "run.linked": return t("conversation.trace.run");
    case "plan.linked": return t("conversation.trace.plan");
    case "assistant.failure": return event.code;
    case "system.notice": return t(recoveryPause(event)?.title ?? `taskSession.notice.${event.notice}`);
  }
}

function category(event:Entry):Category|undefined {
  switch(event.type) {
    case "user.message": case "assistant.reply": return "messages";
    case "creation.stage":
      if (event.collaboration) return "model";
      if (event.label?.startsWith("Model ") || event.label?.startsWith("Context compaction ") || event.summary?.operation==="model") return "model";
      if (event.label?.startsWith("Action ") || event.summary?.operation==="command" || event.summary?.operation==="revise_document") return "tool";
      return undefined;
    case "resource.activity": case "process.activity": return "tool";
    default:return undefined;
  }
}

function reference(event:Entry) {
  if ("action_event_id" in event && event.action_event_id)
    return JSON.stringify(["action",event.stage,event.document_revision,event.action_event_id]);
  if ("request_event_id" in event && event.request_event_id)
    return JSON.stringify(["request",event.request_event_id]);
  return undefined;
}

function details(event:Entry,t:T,format:(n:number)=>string):string[] {
  switch(event.type) {
    case "user.message": case "assistant.reply":
      return event.attachments ? [t("conversation.trace.attachments",{value:event.attachments})] : [];
    case "creation.stage": {
      if (event.collaboration) return reportFacts(event.collaboration,t,format);
      const summary=event.summary;
      if (!summary) return [];
      const items:string[]=[];
      if (summary.disposition) items.push(t(`creation.process.disposition.${summary.disposition}`));
      if (summary.operation==="revise_document") items.push(t("creation.process.editDocument"));
      for (const fact of summary.facts) {
        if (fact.kind==="error") items.push(t(`creation.process.error.${fact.value}`));
        else if (fact.kind==="outcome") items.push(t(`creation.process.outcome.${fact.value}`));
        else if (fact.kind!=="elapsed_ms") items.push(t(`creation.process.${fact.kind}`,{value:format(fact.value)}));
      }
      if (summary.context_budget) items.push(t("creation.process.contextBudget",{
        budget:format(summary.context_budget.input_budget_tokens),source:t(`contextBudget.source.${summary.context_budget.source}`),
      }));
      return items;
    }
    case "assistant.failure": return [event.failure_stage];
    case "system.notice": return event.code ? [event.code] : [];
    case "process.activity": return [t(`taskSession.process.status.${event.status}`),t("creation.process.items",{value:format(event.item_count)})];
    case "resource.activity": return event.actions;
    case "run.linked": return [event.task_id];
    case "plan.linked": return ["#"+event.request_sequence];
  }
}

/** Chart spans come only from a measured elapsed_ms receipt. A pending call is a point. */
function projectRows(trace:ConversationTrace,t:T,locale:string) {
  const clock=new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const format=new Intl.NumberFormat(locale).format;
  return [...trace.events,...trace.boundaries].sort((a,b)=>a.sequence-b.sequence).map(event=>{
    const at=Date.parse(event.timestamp);
    const report=event.type==="creation.stage" ? event.collaboration : undefined;
    const timing="timing" in event ? event.timing : undefined;
    const gap=timing?.kind==="request_gap" ? format(timing.elapsed_ms)+" ms" : undefined;
    const elapsed=report?.elapsed_ms ?? (timing && timing.kind!=="request_gap" ? timing.elapsed_ms
      : event.type==="creation.stage" ? event.summary?.facts.find(fact=>fact.kind==="elapsed_ms")?.value : undefined);
    const duration=typeof elapsed==="number" ? format(elapsed)+" ms" : undefined;
    const compaction = event.type==="creation.stage" && event.summary?.operation==="compaction" ||
      event.type==="system.notice" && event.code==="context_compaction_failed";
    const limit = "rate_limit" in event && event.rate_limit ? formatModelRateLimit(event.rate_limit,t,locale,compaction) : undefined;
    const interruption=event.type==="creation.stage" && event.interruption
      ? formatCreationInterruption(event.interruption,t,locale) : undefined;
    const title=interruption?.title ?? limit?.title ?? describe(event,t);
    const tool=event.type==="creation.stage" ? event.summary?.tool : undefined;
    const note=interruption ? [interruption.details,interruption.dispatch,interruption.diagnostic].filter(Boolean).join(" · ")
      : limit?.details ?? details(event,t,format).join(" · ");
    const issue=!!limit || isIssue(event);
    const kind=limit ? "model" : category(event);
    const start=typeof elapsed==="number" ? at-elapsed : at;
    const time=clock.format(at);
    return {event,title,tool,note,issue,kind,start,at,time,duration,timing,gap,agent:report?.role,reference:reference(event)};
  });
}
type Row = ReturnType<typeof projectRows>[number];
type Range = readonly [number,number];

function agentRoles(rows:readonly Row[]) {
  return Array.from(new Set(rows.flatMap(row=>row.agent?[row.agent]:[])));
}

function Overview({rows,selected,onSelect,range,onRange}:{
  rows:readonly Row[];selected:Row|undefined;onSelect:(row:Row)=>void;
  range:Range|undefined;onRange:(range:Range|undefined)=>void;
}) {
  const {locale,t}=useI18n();
  const [drag,setDrag]=useState<Range>();
  const pressed=useRef<string|undefined>(undefined);
  const [first,last]=useMemo(()=>rows.reduce(([min,max],r)=>[Math.min(min,r.start),Math.max(max,r.at)],
    [Number.POSITIVE_INFINITY,Number.NEGATIVE_INFINITY] as [number,number]),[rows]);
  const lanes=useMemo(()=>agentRoles(rows),[rows]);
  if(!rows.length)return null;
  const x=(at:number)=>last===first ? 50 : 1+98*(at-first)/(last-first);
  const selection=drag??range;
  function value(node:SVGSVGElement,clientX:number) {
    const bounds=node.getBoundingClientRect();
    const ratio=(clientX-bounds.left)/Math.max(1,bounds.width);
    return first+(last-first)*Math.min(1,Math.max(0,(ratio-.01)/.98));
  }
  return <div className="trace-overview" role="group" aria-label={t("conversation.trace.timeline")}>
    <div className="trace-ruler"><span>{rows[0]!.time}</span>
      {(["model","tool"] as const).map(k=><span className="trace-legend" key={k}>
        <span className="trace-dot" data-type={k}/>{t(`conversation.trace.${k}`)}
      </span>)}
      {range ? <button type="button" onClick={()=>onRange(undefined)}>{t("conversation.trace.range")}</button>
      : <span>{t("conversation.trace.elapsed",{value:((last-first)/1000).toLocaleString(locale,{maximumFractionDigits:2})+" s"})}</span>}
      <span>{rows.at(-1)!.time}</span></div>
    <div className="trace-lanes">
    {!!lanes.length && <div className="trace-lane-names">
      <span>{t("conversation.trace.model")}</span><span>{t("conversation.trace.tool")}</span>
      <span>{t("conversation.trace.messages")}</span>
      {lanes.map(role=><span key={role}>{t(`conversation.collaboration.role.${role}`)}</span>)}
    </div>}
    <svg aria-hidden="true" height={40+lanes.length*13} width="100%" onPointerDown={e=>{
      if (e.button!==0) return;
      // The trailing receipt can cover the request's start marker. Preserve
      // which element was hit before pointer capture moves the target to the SVG.
      pressed.current=e.target instanceof Element ? e.target.closest("[data-marker]")?.getAttribute("data-marker")??undefined:undefined;
      const time=value(e.currentTarget,e.clientX);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag([time,time]);
    }} onPointerMove={e=>{if(drag)setDrag([drag[0],value(e.currentTarget,e.clientX)]);}}
      onPointerCancel={()=>setDrag(undefined)} onPointerUp={e=>{
        if (!drag) return;
        const a=drag[0],b=value(e.currentTarget,e.clientX);
        setDrag(undefined);
        if (Math.abs(x(a)-x(b))>0.65) {onRange([Math.min(a,b),Math.max(a,b)]);return;}
        const distance=(r:Row)=>Math.max(0,r.start-a,a-r.at);
        onSelect(rows.find(row=>row.event.event_id===pressed.current) ??
          rows.reduce((best,row)=>distance(row)<distance(best) ? row : best));
      }}>
      <title>{t("conversation.trace.rangeHint")}</title>
      {[6,19,32,...lanes.map((_,i)=>45+i*13)].map(y=><line key={y} x1="0%" x2="100%" y1={y} y2={y} stroke="currentColor" opacity=".13"/>)}
      {rows.map(row=>{
        const y=row.agent ? 41+lanes.indexOf(row.agent)*13 : row.kind==="model"?2:row.kind==="tool"?15:28;
        return <rect key={row.event.event_id} data-marker={row.event.event_id} data-agent={row.agent} data-type={row.issue ? "issue":row.kind}
          x={x(row.start)+"%"} y={y} width={row.start===row.at ? 4 : Math.max(.45,x(row.at)-x(row.start))+"%"} height={9} rx={2}>
          <title>{[row.time,row.title,row.tool,row.duration].filter(Boolean).join(" · ")}</title></rect>;
      })}
      {selection && <rect pointerEvents="none" x={x(Math.min(...selection))+"%"} width={Math.abs(x(selection[1])-x(selection[0]))+"%"} height="100%" fill="currentColor" opacity=".12"/>}
      {selected && <line pointerEvents="none" x1={x(selected.at)+"%"} x2={x(selected.at)+"%"} y1={0} y2="100%" stroke="currentColor" strokeWidth={2}/>}
    </svg>
    </div>
  </div>;
}

function Inspector({row,related,select}:{row:Row;related:Row[];select:(row:Row)=>void}) {
  const {t,locale}=useI18n();
  const {event,tool,title,duration,note,timing,gap}=row;
  const stamp=(ms:number)=>new Date(ms).toLocaleString(locale,{hourCycle:"h23"});
  return <section aria-label={t("conversation.trace.selected")} className="trace-inspector">
    <div className="trace-inspector-heading">
      <strong>{title}</strong>
      <Copy text={JSON.stringify(event,null,2)} label={t("conversation.trace.copyEvent")}/>
    </div>
    <dl className="trace-attributes">
      {event.type==="creation.stage" && <><dt>{t("conversation.trace.status")}</dt>
        <dd>{event.collaboration ? t(`conversation.collaboration.status.${event.collaboration.status}`)
          : t(`creation.process.status.${event.status}`)}</dd></>}
      {tool && <><dt>{t("conversation.trace.toolsCalled")}</dt><dd><code>{tool}</code></dd></>}
      {"stage" in event && event.stage && <><dt>{t("conversation.trace.stage")}</dt>
        <dd>{t(`skill.stage.${event.stage}`)} · {t("creation.process.revision",{value:event.document_revision!})}</dd></>}
      {"request_number" in event && event.request_number && <><dt>{t("conversation.trace.model")}</dt>
        <dd>{t("conversation.trace.request",{value:event.request_number})}</dd></>}
      {duration && <><dt>{t("conversation.trace.started")}</dt><dd>{stamp(row.start)}</dd></>}
      <dt>{t("conversation.trace.eventTime")}</dt><dd><time dateTime={event.timestamp}>{stamp(row.at)}</time></dd>
      {duration && <><dt>{t("conversation.trace.duration")}</dt><dd>{duration}</dd></>}
      {gap && <><dt>{t("conversation.trace.sinceReply")}</dt><dd>{gap}</dd></>}
      {timing && timing.kind!=="request_gap" && <>
        <dt>{t("conversation.trace.execution")}</dt><dd>{timing.execution_ms.toLocaleString(locale)} ms</dd>
        <dt>{t("conversation.trace.other")}</dt><dd>{timing.other_ms.toLocaleString(locale)} ms</dd>
      </>}
      {note && <><dt>{t("conversation.trace.details")}</dt><dd>{note}</dd></>}
      <dt>{t("conversation.trace.eventID")}</dt><dd><code>{event.event_id}</code></dd>
      {"action_event_id" in event && event.action_event_id && <><dt>{t("conversation.trace.actionID")}</dt><dd><code>{event.action_event_id}</code></dd></>}
      {"request_event_id" in event && event.request_event_id && <><dt>{t("conversation.trace.requestID")}</dt><dd><code>{event.request_event_id}</code></dd></>}
    </dl>
    {timing && <p>{timing.kind==="request_gap" ? t("conversation.trace.gapHint")
      : timing.at_limit ? t("conversation.trace.capHint") : t("conversation.trace.timingHint")}</p>}
    {related.length>0 && <div className="trace-related">
      <strong>{t("conversation.trace.paired")}</strong>
      {related.map(other=><button key={other.event.event_id} type="button" onClick={()=>select(other)}>
        #{other.event.sequence} · {other.title} · {other.time}</button>)}
    </div>}
    <TraceReceipt key={event.event_id} event={event}/>
  </section>;
}

function RunUsage({run}:{run:NonNullable<ConversationTrace["selected_run"]>}) {
  const {t,locale}=useI18n();
  const {usage}=run;
  const ms=(n:number)=>n.toLocaleString(locale)+" ms";
  return <details className="trace-run">
    <summary>{t("conversation.trace.version")} · {t("conversation.trace.versionHint")}</summary>
    <dl className="trace-attributes">
      <dt>{t("conversation.trace.runID")}</dt><dd><code>{run.task_id}</code></dd>
      <dt>{t("workspace.resource.requests")}</dt><dd>{usage.generation_requests}</dd>
      <dt>{t("workspace.resource.activeDuration")}</dt><dd>{ms(usage.active_execution_ms)}</dd>
      {usage.first_response_ms!==null && <><dt>{t("workspace.resource.firstResponse")}</dt><dd>{ms(usage.first_response_ms)}</dd></>}
      {usage.input_tokens!==null && usage.output_tokens!==null && <>
        <dt>{t("workspace.resource.inputTokens")}</dt><dd>{usage.input_tokens.toLocaleString(locale)}</dd>
        <dt>{t("workspace.resource.outputTokens")}</dt><dd>{usage.output_tokens.toLocaleString(locale)}</dd></>}
      {usage.cache_hits!==null && !!usage.cache_eligible_lookups && <>
        <dt>{t("workspace.resource.cacheRate")}</dt><dd>{Math.round(usage.cache_hits*100/usage.cache_eligible_lookups)}%</dd></>}
    </dl>
    {usage.token_reporting==="partial" && <p>{t("workspace.resource.partial")}</p>}
    {usage.planning_measurements==="unavailable" && <p>{t("workspace.resource.planningUnavailable")}</p>}
  </details>;
}

const ledgerPage = 120;
function TraceDialog({trace, turn=false, close}: {trace:ConversationTrace; turn?:boolean; close:()=>void}) {
  const {t,locale} = useI18n();
  const [filter,setFilter] = useState("");
  const [issues,setIssues] = useState(false);
  const [kind,setKind] = useState<Category>("all");
  const [agent,setAgent] = useState("all");
  const [range,setRange] = useState<Range>();
  const [selected,setSelected] = useState<string>();
  const [collapsed,setCollapsed] = useState(new Set<number>());
  // Keep the oldest loaded sequence stable while inspecting an earlier call.
  // New records append below it rather than moving the reader's viewport.
  const [anchor,setAnchor] = useState<number>();
  const ledger=useRef<HTMLDivElement>(null);
  const [following,setFollowing]=useState(true);
  const query=filter.trim().toLowerCase();
  const rows=useMemo(()=>projectRows(trace,t,locale),[trace,t,locale]);
  const roles=useMemo(()=>agentRoles(rows),[rows]);
  const matches=useMemo(()=>rows.filter(row=>(!issues || row.issue) && (kind==="all" || row.kind===kind) &&
    (agent==="all" || (row.agent??"main")===agent) &&
    (!query || [row.title,row.note,row.time,JSON.stringify(row.event)].join(" ").toLowerCase().includes(query))),[rows,query,issues,kind,agent]);
  const visible=useMemo(()=>range ? matches.filter(row=>row.at>=range[0] && row.start<=range[1]) : matches,[range,matches]);
  const offset=anchor===undefined ? Math.max(0,visible.length-ledgerPage) :
    Math.max(0,Math.min(visible.length-ledgerPage,visible.findIndex(r=>r.event.sequence>=anchor)));
  const displayed=visible.slice(offset);
  const index=selected===undefined ? displayed.length-1 : displayed.findIndex(r=>r.event.event_id===selected);
  const current=displayed[index]??displayed.at(-1);
  const groups:{turn:number;rows:Row[]}[]=[];
  for(const row of displayed) {
    const prior=groups.at(-1);
    if(prior?.turn===row.event.turn)prior.rows.push(row);
    else groups.push({turn:row.event.turn,rows:[row]});
  }
  const filtering=!!(query || issues || range || kind!=="all" || agent!=="all");
  const allCollapsed=groups.length>0 && groups.every(g=>collapsed.has(g.turn));
  const copy=useMemo(()=>{
    const ids=new Set(visible.map(row=>row.event.event_id));
    // The session-wide snapshot may contain other roles or newer reports than
    // the time selection. A filtered copy includes only matching receipts.
    return JSON.stringify({...trace,collaborations:filtering?undefined:trace.collaborations,events:trace.events.filter(e=>ids.has(e.event_id)),
      boundaries:trace.boundaries.filter(e=>ids.has(e.event_id))},null,2);
  },[trace,visible,filtering]);
  const [focusRow,setFocusRow]=useState<string>();
  function select(row:Row) {
    const id=row.event.event_id;
    if (range && (row.at<range[0]||row.start>range[1]))setRange(undefined);
    setAnchor(Math.min(row.event.sequence,displayed[0]?.event.sequence??row.event.sequence));
    setSelected(id);
    setFollowing(false);
    setCollapsed(old=>{const next=new Set(old);next.delete(row.event.turn);return next;});
    setFocusRow(id);
  }
  useLayoutEffect(()=>{
    if(!ledger.current)return;
    if (focusRow) {
      ledger.current.querySelector('[aria-current="true"]')?.scrollIntoView?.({block:"nearest"});
      setFocusRow(undefined);
    } else if (following) ledger.current.scrollTop=ledger.current.scrollHeight;
  },[focusRow,following,current?.event.event_id]);
  const toggle=(id:number)=>setCollapsed(old=>{
    const next=new Set(old);
    if(next.has(id))next.delete(id);else next.add(id);
    return next;
  });
  const move=(by:number)=>{
    if(!current)return;
    const target=visible[visible.indexOf(current)+by];
    if(target)select(target);
  };
  return <DetailDialog title={t(turn ? "conversation.trace.turnTitle" : "conversation.trace.title")} onClose={close}>
    <div className="conversation-trace">
      <div className="conversation-trace-controls">
        <input type="search" aria-label={t("conversation.trace.search")} placeholder={t("conversation.trace.search")}
          value={filter} onChange={event=>setFilter(event.target.value)}/>
        <select aria-label={t("conversation.trace.category")} value={kind} onChange={e=>setKind(e.target.value as Category)}>
          {(["all","model","tool","messages"] as const).map(k=><option key={k} value={k}>{t(`conversation.trace.${k}`)}</option>)}
        </select>
        {!!roles.length && <select aria-label={t("conversation.collaboration.filter")} value={agent} onChange={e=>setAgent(e.target.value)}>
          <option value="all">{t("conversation.collaboration.all")}</option>
          <option value="main">{t("conversation.collaboration.main")}</option>
          {roles.map(role=><option key={role} value={role}>{t(`conversation.collaboration.role.${role}`)}</option>)}
        </select>}
        <label><input type="checkbox" checked={issues} onChange={event=>setIssues(event.target.checked)}/>{t("conversation.trace.filter")}</label>
        <Copy showLabel text={copy} label={t("conversation.trace.copy")}/>
      </div>
      <div className="trace-stats">
        {trace.partial && !turn && <span>{t("conversation.trace.partial")}</span>}
        <span>{t("conversation.trace.calls",{models:trace.model_requests,tools:trace.tools})}</span>
        {!!roles.length && <span>{t("conversation.collaboration.usage",{models:trace.child_model_requests,tools:trace.child_tools})}</span>}
        <InputUsage trace={trace} turn={turn} expanded/>
      </div>
      <Overview rows={matches} selected={current} onSelect={select} range={range} onRange={setRange}/>
      <div className="trace-panes">
        <div className="trace-stream">
          <div className="trace-toolbar">
            <span>{t("conversation.trace.total",{value:visible.length})}</span>
            {!turn && !filtering && groups.length>0 && <button type="button" onClick={()=>setCollapsed(
              allCollapsed ? new Set() : new Set(groups.map(g=>g.turn)))}>{t(allCollapsed?"conversation.trace.expand":"conversation.trace.collapse")}</button>}
            <button type="button" aria-pressed={following} onClick={()=>{
              if(!following) {setSelected(undefined);setCollapsed(new Set());setAnchor(undefined);}
              else {setSelected(current?.event.event_id);setAnchor(displayed[0]?.event.sequence);}
              setFollowing(!following);
            }}>{t("conversation.trace.follow")}</button>
            <button type="button" aria-label={t("conversation.trace.prev")} disabled={!current || current===visible[0]} onClick={()=>move(-1)}>↑</button>
            <button type="button" aria-label={t("conversation.trace.next")} disabled={!current || current===visible.at(-1)} onClick={()=>move(1)}>↓</button>
          </div>
          <div className="trace-ledger" ref={ledger} role="region" aria-label={t("conversation.trace.ledger")} onScroll={e=>{
            const node=e.currentTarget;
            if(following && node.scrollHeight-node.scrollTop-node.clientHeight>32) {
              setFollowing(false);setSelected(current?.event.event_id);setAnchor(displayed[0]?.event.sequence);
            }
          }}>
            {offset>0 && <button type="button" className="trace-earlier" onClick={()=>{setFollowing(false);
              setAnchor(visible[Math.max(0,offset-ledgerPage)]?.event.sequence);}}>
              {t("conversation.trace.earlier")}</button>}
            {groups.map(group=>{
              const open=turn||filtering||!collapsed.has(group.turn);
              return <div key={group.rows[0]!.event.event_id} className="trace-turn">
                {!turn && <button className="trace-turn-head" type="button" aria-expanded={open}
                  disabled={filtering} onClick={()=>toggle(group.turn)}>
                  <span aria-hidden="true">{open?"▾":"▸"}</span>
                  {group.turn ? t("conversation.trace.turn",{value:group.turn}):t("conversation.trace.previous")}
                  <small>{t("conversation.trace.total",{value:group.rows.length})}</small>
                </button>}
                {open && group.rows.map(row=>{
                  const {event}=row;
                  return <button key={event.event_id} type="button" className="trace-row" data-issue={row.issue}
                    aria-label={[t("conversation.trace.inspect",{value:event.sequence}),row.title,row.tool,row.time].filter(Boolean).join(" · ")}
                    aria-current={current===row} onClick={()=>select(row)} title={[row.time,row.title,row.tool,row.gap && t("conversation.trace.gap",{value:row.gap}),row.note,row.duration].filter(Boolean).join(" · ")}>
                    <span className="trace-sequence">#{event.sequence}</span>
                    <span className="trace-dot" data-type={row.issue?"issue":row.kind}/>
                    <span className="trace-label">
                      <strong>{row.tool??row.title}</strong>
                      <small>{[row.tool && row.title,"request_number" in event && event.request_number &&
                        t("conversation.trace.request",{value:event.request_number}),row.gap && t("conversation.trace.gap",{value:row.gap}),row.note].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className="trace-time"><time dateTime={event.timestamp}>{row.time}</time>{row.duration && <small>{row.duration}</small>}</span>
                  </button>;
                })}
              </div>;
            })}
            {!current && <p>{t("conversation.trace.empty")}</p>}
          </div>
        </div>
        <div className="trace-detail">
          {current && <Inspector row={current} related={current.reference ? matches.filter(r=>r!==current && r.reference===current.reference):[]} select={select}/>}
          {trace.selected_run && <RunUsage run={trace.selected_run}/>}
          <p>{t("conversation.trace.diagnostic")}</p>
        </div>
      </div>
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
  const trace = useMemo(()=>conversationTrace({task_session_id:session,
    conversation:turn.opening ? [turn.opening,...turn.items] : turn.items}),[session,turn.opening,turn.items]);
  const messages = turn.items.flatMap(({payload},index)=>payload.type==="assistant.reply" &&
    !isFailureReceiptEcho(turn.items,index) ? [payload.message] : []);
  const sent = turn.items.findLast(item=>item.payload.type==="assistant.reply")?.timestamp;
  const inspect = t("conversation.trace.openTurn");
  if (!messages.length && !trace.events.length) return null;
  return <div className="conversation-turn-actions">
    {!!messages.length && <Copy text={messages.join("\n\n")} label={t("conversation.trace.copyReply")}/>}
    {!!trace.events.length && <Chat.Button icon={<Chat.Inspect/>} size="sm" aria-haspopup="dialog"
      aria-label={inspect} title={inspect} onClick={()=>setOpen(true)}/>}
    <InputUsage trace={trace} turn/>
    {sent && <span title={sent}>{new Date(sent).toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"})}</span>}
    {open && <TraceDialog turn trace={trace} close={()=>setOpen(false)}/>}
  </div>;
}
