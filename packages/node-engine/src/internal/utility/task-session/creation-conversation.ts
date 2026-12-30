import { projectCreationResourceReceipt, projectCreationResourceApplication } from "./creation-resource-receipts.js";
import { createHash } from "node:crypto";
import { projectCreationJournalPage } from "@onepix/agent-execution";
import { creationJournalEventSchema, type CreationJournalEventV2, type CreationJournalStore } from "@onepix/agent-contracts";
import { historyReadFailureSchema, workspaceFailureCodeSchema, isCreationResourceMaintenance, taskConversationEventSchema, taskSessionIdSchema, type ConversationModelRateLimit, type CreationConversationInterruption, type TaskConversationEventV1, type TaskSessionId } from "@onepix/domain";
import type { TaskConversationPage, TaskConversationPageQuery, TaskConversationStore } from "@onepix/application";

type ConversationFailure = Extract<TaskConversationEventV1["payload"], { type: "assistant.failure" }>;
const modelFailures: Readonly<Record<string, Pick<ConversationFailure, "code" | "reason" | "retryable">>> = Object.freeze({
  TOOL_REVIEW_DENIED: {code:"WORKFLOW_FAILED",reason:"tool_review_denied",retryable:false},
  TOOL_REVIEW_DISABLED: {code:"WORKFLOW_FAILED",reason:"tool_review_disabled",retryable:false},
  TOOL_REVIEW_FAILED: {code:"WORKFLOW_FAILED",reason:"tool_review_failed",retryable:false},
  AUTHORIZATION_DENIED: { code: "WORKFLOW_FAILED", reason: "creation_model_authorization_denied", retryable: false },
  CONFIG_INVALID: { code: "CONFIG_INVALID", reason: "provider_configuration_invalid", retryable: false },
  CAPABILITY_UNAVAILABLE: { code: "CONFIG_MISSING", reason: "execution_model_unavailable", retryable: false },
  AUTHENTICATION_FAILED: { code: "AUTH_FAILED", reason: "provider_authentication_failed", retryable: false },
  PERMISSION_DENIED: { code: "PROVIDER_REJECTED", reason: "provider_permission_denied", retryable: false },
  RATE_LIMITED: { code: "PROVIDER_RATE_LIMITED", reason: "provider_rate_limited", retryable: true },
  NETWORK_UNAVAILABLE: { code: "PROVIDER_TRANSIENT", reason: "provider_network_unavailable", retryable: true },
  QUOTA_EXCEEDED: { code: "PROVIDER_REJECTED", reason: "provider_quota_exceeded", retryable: false },
  UPSTREAM_REJECTED: { code: "PROVIDER_REJECTED", reason: "provider_request_rejected", retryable: false },
  OUTPUT_INVALID: { code: "WORKFLOW_FAILED", reason: "model_output_schema_mismatch", retryable: false },
  OUTPUT_REJECTED: { code: "PROVIDER_REJECTED", reason: "model_output_rejected", retryable: false },
});

const modelFailurePattern = /^Model request failed: ([A-Z_]+)(?: \((provider_output_incomplete|provider_output_rejected|provider_response_contract_invalid|provider_json_content_invalid)\))?$/u;
const outputFailures: Readonly<Record<string, Pick<ConversationFailure, "code" | "reason" | "retryable">>> = Object.freeze({
  provider_output_incomplete: { code: "WORKFLOW_FAILED", reason: "model_output_incomplete", retryable: false },
  provider_output_rejected: { code: "PROVIDER_REJECTED", reason: "model_output_rejected", retryable: false },
  provider_response_contract_invalid: { code: "WORKFLOW_FAILED", reason: "model_output_schema_mismatch", retryable: false },
  provider_json_content_invalid: { code: "WORKFLOW_FAILED", reason: "model_output_invalid_json", retryable: false },
});
function modelFailure(payload: Extract<CreationJournalEventV2["payload"], { type: "model.failure" }>): ConversationFailure {
  const [,code,diagnostic] = modelFailurePattern.exec(payload.message)!;
  if (code === "RATE_LIMITED" && payload.rate_limit?.reason === "quota") {
    return {type:"assistant.failure", stage:"conversation", code:"PROVIDER_RATE_LIMITED", reason:"provider_quota_exceeded", retryable:false};
  }
  if (code === "CONFIG_INVALID" && (payload.configuration_issue || payload.provider_phase === "connect")) {
    return { type: "assistant.failure", stage: "conversation", code, reason: payload.configuration_issue ?? "provider_connection_configuration_invalid", retryable: false };
  }
  return { type: "assistant.failure", stage: "conversation",
    ...(code === "OUTPUT_INVALID" && diagnostic ? outputFailures[diagnostic]! : Object.hasOwn(modelFailures, code!) ? modelFailures[code!]! : { code: "WORKFLOW_FAILED", reason: "model_request_failed", retryable: false }) };
}

const capabilityUnavailable = /^Creation capability unavailable: ([a-z0-9_]{1,64})$/u;

function capabilityNotice(text: string) {
  const code = capabilityUnavailable.exec(text)?.[1];
  if (!code) return undefined;
  const paused = code === "recovery_exhausted" || code === "repeated_success_no_progress";
  return { type: "system.notice", notice: paused ? "creation_no_progress" : "process_unavailable", code } as const;
}

function modelRateLimit(payload: CreationJournalEventV2["payload"], previousAttempts = 0): ConversationModelRateLimit | undefined {
  if (payload.type === "context.compaction.failure" && payload.reason === "request_failed" &&
      !payload.unknown && payload.provider_code === "RATE_LIMITED") {
    return payload.rate_limit ?? {schema_version:1, reason:"unknown", attempt:1, outcome:"limited"};
  }
  if (payload.type === "model.failure" && payload.message === "Model request failed: RATE_LIMITED") return payload.rate_limit;
  if (payload.type !== "model.retry") return;
  if (payload.rate_limit) return payload.rate_limit;
  if (payload.reason === "Retry explicit temporary model rejection: RATE_LIMITED") {
    return {schema_version:1, reason:"unknown", attempt:previousAttempts + 1, outcome:"limited"};
  }
}

/** Retain just the consecutive rejection count and the cause of its immediate pause.
 * A later page can begin at the control notice, after the request and yield. */
function createRateLimitProjection() {
  let prior: {
    stage: CreationJournalEventV2["stage"]; revision: number; run: string; conversation: string | undefined;
    limit: ConversationModelRateLimit; compaction: boolean; notice?: string;
  } | undefined;
  return (event: CreationJournalEventV2): ConversationModelRateLimit | undefined => {
    const p = event.payload;
    if (prior && (prior.stage !== event.stage || prior.revision !== event.document_revision ||
        "continuation_id" in p && (p.continuation_id !== prior.run ||
          ("conversation_id" in p ? p.conversation_id : undefined) !== prior.conversation))) prior = undefined;
    if (p.type === "model.retry" || p.type === "model.failure" || p.type === "context.compaction.failure") {
      const limit = modelRateLimit(p, prior?.limit.outcome === "limited" && !prior.compaction ? prior.limit.attempt : 0);
      prior = limit && {stage:event.stage, revision:event.document_revision, run:p.continuation_id, conversation:p.conversation_id,
        limit, compaction:p.type === "context.compaction.failure"};
      return limit;
    }
    if (!prior) return;
    if (!prior.compaction && prior.limit.outcome === "limited" && (p.type === "model.request" ||
        p.type === "execution.time.reserve" || p.type === "execution.time.settle")) return;
    const last = prior;
    prior = undefined;
    const expectedPause = last.compaction ? "context_compaction_failed" : last.limit.outcome === "limited"
      ? "recovery_exhausted" : last.limit.outcome === "paused" ? "model_request_failed" : undefined;
    if ((p.type === "continuation.yield" || p.type === "conversation.finish") && !last.notice && p.reason === expectedPause) {
      prior = {...last, limit:{...last.limit, outcome:"paused"}, notice:p.reason};
      return;
    }
    if (last.notice && p.type === "control.notice" && !p.restart_recovery &&
        p.text === `Creation capability unavailable: ${last.notice}`) return last.limit;
  };
}

/** Older hosts recorded an aborted signal as cancelled. Only an adjacent
 * start or resume proves that no request started on that attempt. A prior quota
 * receipt can identify the bound model, but only within the same run. */
function historicalInterruptionProjection() {
  let opening: {sequence:number; run:string} | undefined;
  let pinned: {run:string; model_id:string} | undefined;
  return (event: CreationJournalEventV2): CreationConversationInterruption | undefined => {
    const p = event.payload, previous = opening;
    opening = p.type === "continuation.start" || p.type === "continuation.resume"
      ? {sequence:event.sequence, run:p.continuation_id} : undefined;
    if (p.type === "continuation.start") pinned = undefined;
    if ((p.type === "model.failure" || p.type === "model.retry") && !p.conversation_id && p.rate_limit?.model_id) {
      pinned = {run:p.continuation_id, model_id:p.rate_limit.model_id};
    }
    if (p.type !== "continuation.cancel" || p.reason !== "cancelled") return;
    return {
      schema_version:1, reason:"execution_interrupted",
      request_status:previous?.run === p.continuation_id && previous.sequence + 1 === event.sequence ? "not_dispatched" : "unknown",
      ...(pinned?.run === p.continuation_id && {model_id:pinned.model_id}),
    };
  };
}

export function isCreationConversationEvent(event: CreationJournalEventV2): boolean {
  const p=event.payload;
  if (p.type === "model.decision" && p.source_step) return false;
  if ((p.type==="model.request" || p.type==="model.decision") && p.host_decision) return false;
  return p.type === "user.message" || p.type === "assistant.response" || p.type === "phase.feedback.response" || p.type === "planning.observation" ||
    p.type === "recovery.chat.message" || p.type === "recovery.chat.reply" ||
    p.type === "control.notice" && capabilityUnavailable.test(p.text) ||
    ["phase.feedback.request","phase.feedback.failure","phase.feedback.unknown","continuation.start","continuation.resume","continuation.yield","continuation.finish","continuation.cancel","model.request","model.failure","model.unknown","model.retry","action.intent","action.observation","action.reconciliation","application.receipt"].includes(p.type) ||
    p.type === "model.decision" || p.type === "collaboration.progress" || p.type.startsWith("context.compaction.");
}

function originalPlanningReadiness(response: CreationJournalEventV2, decision: CreationJournalEventV2 | undefined): boolean {
  const payload = response.payload, proposed = decision?.payload;
  return payload.type === "assistant.response" && payload.conversation_id === undefined &&
    proposed?.type === "model.decision" && proposed.conversation_id === undefined &&
    proposed.decision.type === "reply" && proposed.decision.planning_intent === "ready" &&
    decision!.event_id === payload.decision_event_id && decision!.task_session_id === response.task_session_id &&
    proposed.continuation_id === payload.continuation_id && decision!.sequence < response.sequence &&
    decision!.document_revision === response.document_revision && decision!.stage === response.stage;
}

export function currentCreationPlanningReply(events: readonly CreationJournalEventV2[], documentRevision: number, stage: CreationJournalEventV2["stage"]) {
  const yielded = events.at(-1), response = events.at(-2);
  if (yielded?.payload.type !== "continuation.yield" || yielded.payload.reason !== "reply" ||
      response?.payload.type !== "assistant.response" || response.payload.continuation_id !== yielded.payload.continuation_id ||
      response.document_revision !== documentRevision || response.stage !== stage) return;
  const decisionId = response.payload.decision_event_id;
  const decision = events.findLast(event => event.event_id === decisionId);
  if (decision?.payload.type !== "model.decision" || !originalPlanningReadiness(response, decision)) return;
  const requestId = decision.payload.request_event_id;
  const request = events.findLast(event => event.event_id === requestId);
  const user = events.findLast(event => event.payload.type === "user.message");
  if (request?.payload.type !== "model.request" || request.payload.conversation_id !== undefined ||
      request.payload.continuation_id !== response.payload.continuation_id || request.sequence >= decision.sequence ||
      user?.payload.type !== "user.message" || user.sequence >= request.sequence || isCreationResourceMaintenance(user.payload.text) ||
      events.some(event => event.sequence > user.sequence && event.payload.type === "control.notice" &&
        event.payload.text.startsWith("Continue creation: "))) return;
  return { response, user };
}

type Timing = NonNullable<TaskConversationEventV1["creation"]>["timing"];

function sameRun(a: CreationJournalEventV2, b: CreationJournalEventV2) {
  const x = a.payload, y = b.payload;
  return a.task_session_id === b.task_session_id && "continuation_id" in x && "continuation_id" in y &&
    x.continuation_id === y.continuation_id &&
    ("conversation_id" in x ? x.conversation_id : undefined) === ("conversation_id" in y ? y.conversation_id : undefined);
}

/** Retain just the two clock records for each lane's current call. These
 * records are internal and never added to the public event stream. */
function createTimingProjection() {
  const calls = new Map<string, {reserve:CreationJournalEventV2; settle?:CreationJournalEventV2}>();
  let reply: CreationJournalEventV2 | undefined;
  return (event: CreationJournalEventV2, lane: "nested" | "outer", origin?: CreationJournalEventV2): Timing => {
    const p = event.payload, prior = reply;
    reply = p.type === "assistant.response" ? event : undefined;
    // A visible adjacent pair alone is insufficient. A hidden pause, user
    // message, recovery or other operation breaks journal adjacency.
    if (p.type === "model.request" && !p.host_decision && prior &&
        event.sequence === prior.sequence + 1 && sameRun(prior,event)) {
      const elapsed_ms = Date.parse(event.timestamp) - Date.parse(prior.timestamp);
      if (elapsed_ms >= 0 && Number.isSafeInteger(elapsed_ms)) return {kind:"request_gap",elapsed_ms};
    }
    if (p.type.startsWith("continuation.")) {
      calls.clear();
      return;
    }
    if (p.type === "execution.time.reserve") {
      calls.set(lane + p.kind,{reserve:event});
      return;
    }
    if (p.type === "execution.time.settle") {
      for (const call of calls.values()) {
        const r = call.reserve.payload;
        if (r.type === "execution.time.reserve" && r.call_event_id === p.call_event_id &&
            sameRun(call.reserve,event)) call.settle = event;
      }
      return;
    }
    const kind = p.type === "action.observation" ? "tool"
      : p.type === "model.decision" || p.type === "model.failure" || p.type === "model.unknown" ||
        p.type === "model.retry" || p.type === "context.compaction.completed" ||
        p.type === "context.compaction.failure" ? "model" : undefined;
    if (!kind || !origin) return;
    const call = calls.get(lane + kind);
    if (!call?.settle) return;
    const {reserve,settle} = call, r = reserve.payload, s = settle.payload;
    if (r.type !== "execution.time.reserve" || s.type !== "execution.time.settle" ||
        r.call_event_id !== origin.event_id) return;
    calls.delete(lane + kind);
    if (p.type === "action.observation" &&
        (origin.payload.type !== "action.intent" || origin.payload.operation_id !== p.operation_id)) return;
    if (![origin,reserve,settle].every(row => sameRun(row,event) && row.stage === event.stage &&
        row.document_revision === event.document_revision) ||
        !(origin.sequence < reserve.sequence && reserve.sequence < settle.sequence && settle.sequence < event.sequence)) return;
    const start = Date.parse(origin.timestamp), reserved = Date.parse(reserve.timestamp);
    const settled = Date.parse(settle.timestamp), end = Date.parse(event.timestamp);
    const elapsed_ms = end - start, execution_ms = s.elapsed_ms;
    if (!(start <= reserved && reserved <= settled && settled <= end) || !Number.isSafeInteger(elapsed_ms) ||
        execution_ms > elapsed_ms || execution_ms > r.reserved_ms) return;
    return {kind,elapsed_ms,execution_ms,other_ms:elapsed_ms-execution_ms,
      ...(execution_ms === r.reserved_ms && {at_limit:true})};
  };
}

/** Shared by page presentation and original-message evidence; internal notices are not user messages. */
export function projectCreationConversationEvent(raw: CreationJournalEventV2, resourceActivity?: Extract<TaskConversationEventV1["payload"], { type: "resource.activity" }>, originalDecision?: CreationJournalEventV2, relatedEvents:readonly CreationJournalEventV2[]=[], rateLimit?: ConversationModelRateLimit, historicalInterruption?: CreationConversationInterruption, timing?: Timing): TaskConversationEventV1 | undefined {
  const event = creationJournalEventSchema.parse(raw), payload = event.payload;
  const interruption = payload.type === "continuation.yield" ? payload.interruption
    : payload.type === "continuation.cancel" && payload.reason === "cancelled"
      ? historicalInterruption ?? {schema_version:1,reason:"execution_interrupted",request_status:"unknown"} : undefined;
  // Internal control text contains authority data and is deliberately not displayed.
  const card = projectCreationJournalPage(event.task_session_id,{items:[event]}, {display_text:text=>text,related_events:relatedEvents}).items[0];
  // The linked action proves tool identity. Only allowlisted codes may leave the journal.
  const actionFailure = (payload.type === "action.observation" || payload.type === "action.reconciliation") &&
    (payload.status === "failed" || payload.status === "unknown") &&
    card?.kind === "process" && payload.output !== null && typeof payload.output === "object" && !Array.isArray(payload.output)
      ? { tool: card.summary?.tool, reason: payload.output.reason, status: payload.status } : undefined;
  const workspaceFailure = actionFailure?.tool?.startsWith("workspace.") &&
    workspaceFailureCodeSchema.safeParse(actionFailure.reason).data;
  const historyFailure = actionFailure?.tool === "creation.history.read" && actionFailure.status === "failed" &&
    (actionFailure.reason === "The encoded data was not valid for encoding utf-8"
      ? "history_offset_not_utf8_boundary" : historyReadFailureSchema.safeParse(actionFailure.reason).data);
  // History excerpts are private to the requesting turn. Opening the original requires a fresh scope check.
  const credits = payload.type === "user.message" && payload.history_quotes?.map(({excerpt:_excerpt, ...credit}) => credit);
  const visible = resourceActivity ?? (payload.type === "user.message" || payload.type === "recovery.chat.message" ? { type: "user.message", message: payload.text, ...(credits ? {history_quotes:credits} : {}), ...(payload.images?.length ? { images: payload.images } : {}) }
    : payload.type === "planning.observation" ? {type:"system.notice",notice:"planning_failed"}
    : payload.type === "assistant.response" || payload.type === "phase.feedback.response" ? { type: "assistant.reply", decision: originalPlanningReadiness(event, originalDecision) ? "plan" : "continue", message: payload.text, rolling_summary: payload.text, rolling_summary_revision: event.sequence + 1, previews:payload.verified_previews }
    : payload.type === "recovery.chat.reply" ? { type: "assistant.reply", decision: "continue", message: payload.text, rolling_summary: payload.text, rolling_summary_revision: event.sequence + 1 }
    : payload.type === "control.notice" ? capabilityNotice(payload.text)
    : payload.type === "model.failure" && modelFailurePattern.test(payload.message) ? modelFailure(payload)
    : card?.kind === "process" ? {type:"creation.stage",label:card.label,status:card.status,review:card.review !== undefined,
      ...(interruption && {interruption}),
      ...(workspaceFailure && {workspace_failure:workspaceFailure}),
      ...(historyFailure && {history_failure:historyFailure}),
      ...(card.summary && {summary:card.summary}), ...(card.collaboration && {collaboration:card.collaboration})}
    : undefined);
  if (!visible) return undefined;
  const rate_limit = rateLimit ?? modelRateLimit(payload);
  const requestId = payload.type === "model.request" || payload.type === "context.compaction.request" || payload.type === "phase.feedback.request"
    ? event.event_id : "request_event_id" in payload ? payload.request_event_id : undefined;
  return taskConversationEventSchema.parse({
    schema_version: 1, task_session_id: event.task_session_id,
    creation:{event_id:event.event_id,...(timing && {timing}),...(card?.kind==="process"&&card.action_event_id?{action_event_id:card.action_event_id}:{}),
      ...(requestId && card?.kind === "process" ? {request_event_id:requestId} : {}),
      ...(payload.type==="recovery.chat.reply"?{reply_to_event_id:payload.message_event_id}:{}),document_revision:event.document_revision,stage:event.stage},
    event_id: `task_session_event_${createHash("sha256").update(JSON.stringify(event.event_id)).digest("hex").slice(0, 26)}`,
    sequence: event.sequence, timestamp: event.timestamp, payload: rate_limit ? {...visible, rate_limit} : visible,
  });
}

type DecodeConversationRow = () => TaskConversationEventV1 | undefined;

/** Shared incremental links for live display and paged replay. No journal reads
 * or asynchronous work are needed for a newly committed step. */
export function createConversationProjection(
  mode: "history" | "live" = "history",
  defer?: (decode: DecodeConversationRow) => void,
) {
  const decisions = new Map<string, CreationJournalEventV2>(), requests = new Map<string, CreationJournalEventV2>();
  const projectRateLimit = createRateLimitProjection();
  const projectTiming = createTimingProjection();
  const projectInterruption = historicalInterruptionProjection();
  // The journal permits one outstanding action in each lane. Pin its original
  // decision even if many nested requests arrive before its receipt.
  const actions = new Map<"outer" | "nested", { action: CreationJournalEventV2; decision: CreationJournalEventV2 | undefined }>();
  return (event: CreationJournalEventV2, visible: boolean, hasRoom?: () => boolean): TaskConversationEventV1 | undefined => {
    // A new continuation cannot settle actions owned by its predecessor.
    if (event.payload.type === "continuation.start") {
      actions.clear(); decisions.clear(); requests.clear();
    }
    const p = event.payload;
    const rateLimit = projectRateLimit(event);
    const interruption = projectInterruption(event);
    const lane = "conversation_id" in p && p.conversation_id !== undefined ? "nested" : "outer";
    if (p.type === "model.decision") decisions.set(event.event_id, event);
    if (p.type === "action.intent") actions.set(lane,{action:event,decision:decisions.get(p.decision_event_id)});
    if(p.type==="model.request"||p.type==="phase.feedback.request"||p.type==="context.compaction.request")requests.set(event.event_id,event);
    const pending = actions.get(lane);
    const action = "action_event_id" in p && pending?.action.event_id === p.action_event_id ? pending.action : undefined;
    const decision = p.type === "action.intent" || action ? pending?.decision : undefined;
    const request="request_event_id"in event.payload?requests.get(event.payload.request_event_id):undefined;
    const timing = projectTiming(event,lane,request ?? action);
    const replyDecision = event.payload.type === "assistant.response" ? decisions.get(event.payload.decision_event_id) : undefined;
    if (event.payload.type === "assistant.response") decisions.delete(event.payload.decision_event_id);
    if ((event.payload.type === "action.observation" || event.payload.type === "action.reconciliation") && ["succeeded", "failed"].includes(event.payload.status) && action?.payload.type === "action.intent") {
      actions.delete(lane); decisions.delete(action.payload.decision_event_id);
    }
    // Retain only in-flight links, including when reading a later conversation page.
    for (const index of [decisions, requests]) if (index.size > 128) index.delete(index.keys().next().value!);
    if (!visible || !isCreationConversationEvent(event)) return;
    if (event.payload.type === "application.receipt" && (decision?.payload.type !== "model.decision" || decision.payload.decision.type !== "revise_document" || !decision.payload.decision.document.resource_bindings.length)) return;
    // Look ahead for a visible row without decoding the next page's payload.
    if (hasRoom && !hasRoom()) return;
    // While running, a tool gets a bounded outcome. Resource controls and
    // version references are supplied by the authoritative detail only.
    const decode = () => {
      const activity = mode === "live" ? undefined :
        projectCreationResourceReceipt(event, action, decision) ?? projectCreationResourceApplication(event, action, decision);
      return projectCreationConversationEvent(event, activity, replyDecision,
        [decision,action,request].filter((item):item is CreationJournalEventV2=>item!==undefined), rateLimit, interruption, timing);
    };
    if (!defer) return decode();
    defer(decode);
  };
}

/** Reads the original guarded creator journal without copying it into another conversation store. */
export class CreationConversationReader implements Pick<TaskConversationStore, "page"> {
  readonly #journal: Required<Pick<CreationJournalStore, "visit">>;
  constructor(journal: Required<Pick<CreationJournalStore, "visit">>) { this.#journal = journal; }
  async page(rawTask: TaskSessionId, query: TaskConversationPageQuery & {latest?: boolean; before_sequence?: number} = {}): Promise<TaskConversationPage & {previous_cursor?: number}> {
    const task = taskSessionIdSchema.parse(rawTask), after = query.after_sequence ?? -1, limit = query.limit ?? 50;
    const before = query.before_sequence;
    const backward = query.latest || before !== undefined;
    if ((backward && query.after_sequence !== undefined) || (before !== undefined &&
        (query.latest || !Number.isSafeInteger(before) || before < 0))) throw new Error("creation_conversation_invalid_query");
    if (!Number.isSafeInteger(after) || after < -1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("creation_conversation_invalid_query");
    const items: TaskConversationEventV1[] = [];
    let previous = -1, more = false;
    // Keep links while replaying, but decode only the latest visible page after
    // the guarded journal has verified the entire committed head.
    const pending: DecodeConversationRow[] = [];
    const project = createConversationProjection("history", backward ? decode => {
      pending.push(decode);
      if (pending.length > limit) {
        pending.shift();
        more = true;
      }
    } : undefined);
    await this.#journal.visit(task, raw => {
      const event = creationJournalEventSchema.parse(raw);
      if (event.task_session_id !== task || event.sequence <= previous) throw new Error("creation_conversation_invalid_source");
      previous = event.sequence;
      if (backward) {
        if (before !== undefined && event.sequence >= before) return;
        project(event, true);
        return;
      }
      if (more) return;
      const row = project(event,event.sequence > after,() => {
        more = items.length >= limit;
        return !more;
      });
      if (row) items.push(row);
    });
    if (backward) {
      for (const decode of pending) {
        const row = decode();
        if (row) items.push(row);
      }
      return { items, ...(more && items.length ? { previous_cursor: items[0]!.sequence } : {}) };
    }
    return { items, ...(more ? { next_cursor: items.at(-1)!.sequence } : {}) };
  }
}
