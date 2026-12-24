import type { TaskConversationEventV1 } from "./task-session.js";
import type { TaskResourceUsageV1 } from "./task-resource-usage.js";

type Event = TaskConversationEventV1;
type Page = {
  readonly task_session_id: string;
  readonly conversation: readonly Event[];
  readonly conversation_next_cursor?: number | undefined;
};

const labels = new Set([
  "Action started", "Action completed", "Action failed", "Action result unknown", "Action running",
  "Model request started", "Model request failed", "Model result unknown", "Model request retried",
  "Creation continued", "Creation cancelled", "Creation paused", "Creation failed", "Creation finished",
  "Review submitted", "Automatic recovery paused after no progress",
  "Creation paused: repeated successful operations made no work progress",
  "Creation paused: original operation requires attention",
]);

/** Only the bounded public receipt is suitable for a diagnostic copy. Never
 * include message bodies, summaries of conversation text, files or tool I/O. */
function receipt(event: Event) {
  const {event_id, sequence, timestamp, payload, creation} = event;
  const base = {event_id, sequence, timestamp, ...(creation && {
    stage:creation.stage, document_revision:creation.document_revision,
    ...(creation.action_event_id && /^[\w.:-]{1,128}$/u.test(creation.action_event_id) && {action_event_id:creation.action_event_id}),
  })};
  switch (payload.type) {
    case "creation.stage":
      return {...base, type:payload.type, status:payload.status,
        ...(labels.has(payload.label) && {label:payload.label}), ...(payload.summary && {summary:payload.summary})};
    case "process.activity":
      return {...base, type:payload.type, kind:payload.kind, status:payload.status, item_count:payload.item_count};
    case "resource.activity":
      return {...base, type:payload.type, actions:payload.activities.map(item=>item.action)};
    case "system.notice":
      return {...base, type:payload.type, notice:payload.notice, ...(payload.code && {code:payload.code})};
    case "assistant.failure":
      return {...base, type:payload.type, code:payload.code, failure_stage:payload.stage, retryable:payload.retryable};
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
  let turns = 0, model_requests = 0, activities = 0, measured = 0, tokens = 0;
  let context: {input_tokens:number; input_budget_tokens:number; source:"declared"|"fallback"} | undefined;
  let first: number | undefined;
  for (const event of [...page.conversation].sort((a,b)=>a.sequence-b.sequence)) {
    if (event.task_session_id !== page.task_session_id || seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    first ??= event.sequence;
    if (event.payload.type === "user.message") turns++;
    const row = receipt(event);
    if (!row) continue;
    events.push(row);
    if (row.type === "process.activity") activities++;
    if (row.type === "resource.activity" || (row.type === "creation.stage" &&
        (row.label?.startsWith("Action ") || row.summary?.operation === "command" || row.summary?.operation === "revise_document"))) {
      actions.add(row.action_event_id ? JSON.stringify([row.action_event_id,row.stage,row.document_revision]) : row.event_id);
    }
    if (row.type !== "creation.stage" || row.label !== "Model request started") continue;
    model_requests++;
    context = undefined;
    const input = row.summary?.facts.find(item=>item.kind === "input_tokens")?.value;
    if (typeof input !== "number") continue;
    measured++;
    tokens += input;
    const budget = row.summary?.context_budget;
    if (budget) context = {input_tokens:input,...budget};
  }
  return {
    task_session_id:page.task_session_id,
    partial:page.conversation_next_cursor !== undefined || (first ?? 0) > 0,
    turns, steps:actions.size + activities + model_requests, tools:actions.size, model_requests,
    ...(measured && Number.isSafeInteger(tokens) ? {estimated_input_tokens:tokens, measured_requests:measured} : {}),
    ...(context ? {context} : {}),
    ...(selectedRun && {selected_run:selectedRun}),
    events,
  };
}
