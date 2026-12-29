import type { TaskConversationEventV1, TaskSessionOutcome, TaskSessionPhase } from "./task-session.js";
import type { TaskResourceUsageV1 } from "./task-resource-usage.js";
import { collaborationIndex, collaborationReceiptSchema, effectiveCollaborationStatus } from "./collaboration-progress.js";
import { creationProcessSummarySchema, creationTimingSchema, historyReadFailureSchema } from "./creation-process-summary.js";
import { conversationModelRateLimitSchema } from "./model-rate-limit.js";
import { workspaceFailureCodeSchema } from "./workspace-failure.js";
import { creationConversationInterruptionSchema } from "./creation-interruption.js";

type Event = TaskConversationEventV1;
type Page = {
  readonly task_session_id: string;
  readonly conversation: readonly Event[];
  readonly conversation_next_cursor?: number | undefined;
  readonly phase?: TaskSessionPhase | undefined;
  readonly last_outcome?: TaskSessionOutcome | undefined;
};

const labels = new Set([
  "Action started", "Action completed", "Action failed", "Action result unknown", "Action running",
  "Model request started", "Model request failed", "Model result unknown", "Model request retried",
  "Model response received", "Context compaction started", "Context compaction completed", "Context compaction failed",
  "Creation continued", "Creation cancelled", "Creation interrupted", "Creation paused", "Creation failed", "Creation finished",
  "Review submitted", "Collaboration progress", "Automatic recovery paused after no progress",
  "Creation paused: repeated successful operations made no work progress",
  "Creation paused: original operation requires attention",
]);
const publicSummary = creationProcessSummarySchema.strip();

/** Only the bounded public receipt is suitable for a diagnostic copy. Never
 * include message bodies, summaries of conversation text, files or tool I/O. */
function receipt(event: Event, turn: number, requestNumber: number | undefined) {
  const {event_id, sequence, timestamp, payload, creation} = event;
  const rateLimit = "rate_limit" in payload && payload.rate_limit
    ? conversationModelRateLimitSchema.safeParse(payload.rate_limit).data : undefined;
  const diagnostic = rateLimit ? {rate_limit:rateLimit} : {};
  const timing = creation?.timing && creationTimingSchema.safeParse(creation.timing).data;
  const base = {event_id, sequence, timestamp, turn, ...(requestNumber && {request_number:requestNumber}), ...(creation && {
    stage:creation.stage, document_revision:creation.document_revision,
    ...(timing && {timing}),
    ...(creation.action_event_id && /^[\w.:-]{1,128}$/u.test(creation.action_event_id) && {action_event_id:creation.action_event_id}),
    ...(creation.request_event_id && /^[\w.:-]{1,128}$/u.test(creation.request_event_id) && {request_event_id:creation.request_event_id}),
  })};
  switch (payload.type) {
    case "creation.stage": {
      // Reproject even structurally typed input. Never pass a producer's object
      // through to inspect or the clipboard with additional, unvalidated keys.
      const summary = payload.summary && publicSummary.safeParse(payload.summary);
      const workspaceFailure = (payload.status === "failed" || payload.status === "unknown") &&
        summary?.success && summary.data.operation === "command" && summary.data.tool?.startsWith("workspace.") &&
        workspaceFailureCodeSchema.safeParse(payload.workspace_failure).data;
      const historyFailure = payload.status === "failed" &&
        summary?.success && summary.data.operation === "command" && summary.data.tool === "creation.history.read" &&
        historyReadFailureSchema.safeParse(payload.history_failure).data;
      const interruption = payload.interruption && creationConversationInterruptionSchema.safeParse(payload.interruption).data;
      return {...base, ...diagnostic, type:payload.type, status:payload.status,
        ...(interruption && {interruption}),
        ...(workspaceFailure && {workspace_failure:workspaceFailure}),
        ...(historyFailure && {history_failure:historyFailure}),
        ...(payload.collaboration && {collaboration:collaborationReceiptSchema.parse(payload.collaboration)}),
        ...(labels.has(payload.label) && {label:payload.label}), ...(summary?.success && {summary:summary.data})};
    }
    case "process.activity":
      return {...base, type:payload.type, kind:payload.kind, status:payload.status, item_count:payload.item_count};
    case "resource.activity":
      return {...base, type:payload.type, actions:payload.activities.map(item=>item.action)};
    case "system.notice":
      return {...base, ...diagnostic, type:payload.type, notice:payload.notice, ...(payload.code && {code:payload.code})};
    case "assistant.failure":
      return {...base, ...diagnostic, type:payload.type, code:payload.code, failure_stage:payload.stage, retryable:payload.retryable};
    case "run.linked":
      return {...base, type:payload.type, task_id:payload.task_id};
    case "plan.linked":
      return {...base, type:payload.type, request_sequence:payload.request_sequence};
    case "assistant.reply":
    case "user.message": return;
  }
}

export type ConversationReceipt = NonNullable<ReturnType<typeof receipt>>;
export type ConversationTrace = ReturnType<typeof conversationTrace>;

/** Display-only projection shared by the desktop and CLI inspect. Count request
 * starts, never echoed measurements from failed or reconciled attempts. */
export function conversationTrace(page:Page, selectedRun?:{task_id:string; usage:TaskResourceUsageV1}) {
  const seen = new Set<string>();
  const actions = new Set<string>();
  const events: ConversationReceipt[] = [];
  // Keep message boundaries separate from the existing diagnostic receipts.
  // In particular the tool payload, text and file references never enter a copy.
  const boundaries: {type:"user.message"|"assistant.reply"; event_id:string; sequence:number;
    timestamp:string; turn:number; attachments:number}[] = [];
  const userTurns = new Map<string,number>();
  const requests = new Map<string,{turn:number;number:number}>();
  const childRequests = new Map<string,number>();
  const childTools = new Set<string>();
  const stages: Event[] = [];
  let requestNumber: number | undefined;
  let turns = 0, model_requests = 0, activities = 0, measured = 0, tokens = 0;
  let context: {input_tokens:number; input_budget_tokens:number; source:"declared"|"fallback"; utilization_percent:number} | undefined;
  let first: number | undefined;
  for (const event of [...page.conversation].sort((a,b)=>a.sequence-b.sequence)) {
    if (event.task_session_id !== page.task_session_id || seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    first ??= event.sequence;
    const {payload,creation,event_id,sequence,timestamp} = event;
    if (payload.type === "creation.stage") stages.push(event);
    if (payload.type === "user.message") {
      turns++;
      requestNumber = undefined;
      if (creation) userTurns.set(creation.event_id, turns);
      boundaries.push({type:payload.type,event_id,sequence,timestamp,turn:turns,attachments:payload.images?.length ?? 0});
      continue;
    }
    if (payload.type === "assistant.reply") {
      const turn = creation?.reply_to_event_id ? userTurns.get(creation.reply_to_event_id) ?? 0 : turns;
      boundaries.push({type:payload.type,event_id,sequence,timestamp,turn,attachments:payload.previews?.length ?? 0});
      continue;
    }
    if (payload.type === "creation.stage" && payload.label === "Model request started") {
      requestNumber = ++model_requests;
      if (creation?.request_event_id) requests.set(creation.request_event_id,{turn:turns,number:requestNumber});
    }
    const owner = creation?.request_event_id ? requests.get(creation.request_event_id) : undefined;
    let number = creation?.request_event_id ? owner?.number : requestNumber;
    if (payload.type === "creation.stage" && payload.interruption) number = undefined;
    if (payload.type === "creation.stage" && payload.collaboration && creation?.action_event_id) {
      const progress = payload.collaboration;
      const role = [creation.action_event_id,creation.stage,creation.document_revision,progress.role];
      const key = JSON.stringify([...role,progress.round]);
      if (progress.status === "running" && !childRequests.has(key)) childRequests.set(key,++model_requests);
      // Peer review consumes the first round's reads without executing them again.
      if (progress.round === 1) {
        for (const tool of progress.tools) childTools.add(JSON.stringify([...role,tool]));
      }
      number = childRequests.get(key);
    }
    const row = receipt(event,owner?.turn ?? turns,number);
    if (!row) continue;
    events.push(row);
    if (row.type === "process.activity") activities++;
    if (row.type === "resource.activity" || (row.type === "creation.stage" &&
        (row.label?.startsWith("Action ") || row.summary?.operation === "command" || row.summary?.operation === "revise_document"))) {
      actions.add(row.action_event_id ? JSON.stringify([row.action_event_id,row.stage,row.document_revision]) : row.event_id);
    }
    if (row.type !== "creation.stage" || row.label !== "Model request started") continue;
    context = undefined;
    const input = row.summary?.facts.find(item=>item.kind === "input_tokens")?.value;
    if (typeof input !== "number") continue;
    measured++;
    tokens += input;
    const budget = row.summary?.context_budget;
    if (budget) context = {input_tokens:input,...budget,
      utilization_percent:Math.round(input * 1000 / budget.input_budget_tokens) / 10};
  }
  const collaborations = [...collaborationIndex(stages).panels.values()].map(panel=>{
    const {action_event_id,stage,document_revision} = panel.first.creation!;
    const active = page.conversation_next_cursor !== undefined || page.phase === undefined ||
      page.phase === "running" || page.phase === "planning";
    const live = active && (!panel.parentStatus || panel.parentStatus === "running");
    const cancelled = panel.parentStatus === "cancelled" || (!active && page.last_outcome === "cancelled");
    return {action_event_id,stage,document_revision,reports:panel.reports.map(progress=>({
      ...collaborationReceiptSchema.parse(progress),
      status:effectiveCollaborationStatus(progress.status,live,cancelled),
    }))};
  });
  return {
    task_session_id:page.task_session_id,
    partial:page.conversation_next_cursor !== undefined || (first ?? 0) > 0,
    turns, steps:actions.size + activities + model_requests, tools:actions.size, model_requests,
    child_model_requests:childRequests.size, child_tools:childTools.size,
    ...(measured && Number.isSafeInteger(tokens) ? {estimated_input_tokens:tokens, measured_requests:measured} : {}),
    ...(context ? {context} : {}),
    ...(selectedRun && {selected_run:selectedRun}),
    events, boundaries, collaborations,
  };
}
