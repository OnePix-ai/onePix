import {currentOperationEvents,operationBlocksHandoff} from "./conversation-operations.js";
import type { TaskSessionDetailViewV1, TaskSessionGenerateRequestV1 } from "@onepix/contracts";
import { isCollaborationAddress, isCreationResourceMaintenance } from "@onepix/domain";
import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import { hasTaskSessionPages } from "../../hooks/useTaskSession.js";
import { projectTaskConversation } from "./task-conversation-turns.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";

export interface AutomaticPlanningClaim {
  readonly request: TaskSessionGenerateRequestV1;
  readonly status: "idle" | "running" | "succeeded" | "uncertain";
  start(): Promise<TaskSessionDetailViewV1>;
  retry(): Promise<TaskSessionDetailViewV1>;
}
interface ClaimCache { readonly active: Map<string, AutomaticPlanningClaim>; readonly retained: Map<string, AutomaticPlanningClaim>; }
const claims = new WeakMap<TaskSessionApi, ClaimCache>();
const MAX_RETAINED_CLAIMS = 64;
const MAX_ACTIVE_CLAIMS = 64;

// This closure receives only compact identity, never a full task detail.
function reserveClaim(api: TaskSessionApi, cache: ClaimCache, key: string, request: TaskSessionGenerateRequestV1): AutomaticPlanningClaim {
  let promise: Promise<TaskSessionDetailViewV1> | undefined, status: AutomaticPlanningClaim["status"] = "idle";
  const retain = () => {
    cache.active.delete(key);
    cache.retained.delete(key);
    cache.retained.set(key, claim);
    while (cache.retained.size > MAX_RETAINED_CLAIMS) cache.retained.delete(cache.retained.keys().next().value!);
  };
  const dispatch = () => {
    if (!cache.active.has(key) && cache.active.size >= MAX_ACTIVE_CLAIMS) return Promise.reject(Error("Planning capacity awaits original requests"));
    status = "running";
    cache.retained.delete(key);
    cache.active.set(key, claim);
    const pending = Promise.resolve().then(() => api.generate(request)).then(result => {
      if (promise === pending) { promise = undefined; status = "succeeded"; retain(); }
      return result;
    }, error => { if (promise === pending) { promise = undefined; status = "uncertain"; } throw error; });
    promise = pending;
    return pending;
  };
  const claim: AutomaticPlanningClaim = { request, get status() { return status; }, start: () => {
    if (promise) return promise;
    if (status === "uncertain") return Promise.reject(Error("Original planning request requires explicit retry"));
    if (status === "succeeded") return api.get({schema_version:1,task_session_id:request.task_session_id}).then(detail => {
      if (detail.task_session_id !== request.task_session_id) throw Error("task_session_refresh_identity_mismatch");
      return detail;
    });
    return dispatch();
  }, retry: () => promise ?? dispatch() };
  retain();
  return claim;
}

/** A durable ready reply or explicit Continue can request one displayed plan. */
export function automaticPlanningClaim(api: TaskSessionApi, detail: TaskSessionDetailViewV1, options: { expectedTaskSessionId: string; afterSequence?: number; management?: boolean }): AutomaticPlanningClaim | undefined {
  if (detail.task_session_id !== options.expectedTaskSessionId || options.management ||
    detail.creation_series_queue?.some(message => message.status === "queued") ||
    !detail.creation || detail.creation.task_session_id !== detail.task_session_id || detail.creation.current_mode !== "plan_review" || detail.creation.phase !== "working" ||
    detail.creation.recoverable_status.code !== "awaiting_plan_approval" ||
    detail.creation_history || detail.creation_intent_required || detail.creation_intent_blocked || detail.creation_conversation_only_available || detail.plan || detail.planning_request ||
    detail.creation_readiness?.status === "resource_preparation_pending" || detail.creation.pending_review ||
    !["conversing", "idle", "draft"].includes(detail.phase) ||
    ["model_result_unknown", "execution_result_unknown", "cancelled"].includes(detail.creation.recoverable_status.code) ||
    detail.conversation.some(event => event.task_session_id !== detail.task_session_id)) return undefined;
  const latestUser=detail.conversation.findLast(event=>event.payload.type==="user.message")?.payload;
  if (latestUser?.type==="user.message" && isCollaborationAddress(latestUser.message)) return undefined;
  const retry = detail.creation_planning_retry;
  if (retry !== undefined) {
    const { sequence, request } = retry;
    if (sequence <= (options.afterSequence ?? -1) || request.task_session_id !== detail.task_session_id || request.expected_revision !== detail.revision ||
        request.idempotency_key === detail.planning_failure?.original_request.idempotency_key ||
        detail.runs.some(run => run.status === "running" || run.status === "queued")) return undefined;
    return claimFor(api, request.idempotency_key, request);
  }
  if (detail.planning_failure) return undefined;
  const readiness = detail.creation_planning_ready;
  if (readiness !== undefined) {
    if (!readiness || readiness.reply_sequence <= (options.afterSequence ?? -1) ||
        readiness.request.task_session_id !== detail.task_session_id || readiness.request.expected_revision !== detail.revision) return;
    return claimFor(api, readiness.request.idempotency_key, readiness.request);
  }
  if (hasTaskSessionPages(detail)) return;
  const turn = projectTaskConversation(detail.conversation).at(-1);
  if (!turn || turn.continued || isCreationResourceMaintenance(turn.user.message)) return undefined;
  const reply = turn.items.findLast(event => event.payload.type === "assistant.reply");
  if (!reply || reply.payload.type !== "assistant.reply" || reply.payload.decision !== "plan" || reply.sequence <= Math.max(turn.user.sequence, options.afterSequence ?? -1)) return undefined;
  if (reply.creation && (reply.creation.document_revision !== detail.creation.document_revision || reply.creation.stage !== detail.creation.current_stage ||
    detail.creation_document && detail.creation_document.revision !== detail.creation.document_revision)) return undefined;
  const current = currentOperationEvents(turn.items);
  if (current.some(operationBlocksHandoff) || current.some(({ payload, sequence }) =>
    sequence > reply.sequence && (payload.type === "assistant.failure" || payload.type === "plan.linked" || payload.type === "run.linked" ||
      payload.type === "system.notice" && ["process_unavailable", "creation_no_progress", "planning_failed", "planning_interrupted", "task_cancelled"].includes(payload.notice) ||
      payload.type === "creation.stage" && payload.status === "failed"))) return undefined;
  const request = Object.freeze({ schema_version: 1 as const, task_session_id: detail.task_session_id, expected_revision: detail.revision, idempotency_key: newTaskSessionOperationId() });
  return claimFor(api, `${detail.task_session_id}:${reply.event_id}`, request);
}

function claimFor(api: TaskSessionApi, key: string, request: TaskSessionGenerateRequestV1) {
  let cache = claims.get(api);
  if (!cache) { cache = { active: new Map(), retained: new Map() }; claims.set(api, cache); }
  const retained = cache.active.get(key) ?? cache.retained.get(key);
  if (retained) return retained;
  if (cache.active.size >= MAX_ACTIVE_CLAIMS) return undefined;
  return reserveClaim(api, cache, key, request);
}
