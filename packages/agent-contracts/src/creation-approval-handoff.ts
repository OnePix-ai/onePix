import type { CreationAdmissionV2 } from "./creation-admission.js";
import type { CreationJournalEventV2, CreationJournalHeadV2, CreationJournalStore } from "./creation-journal.js";

export const creationModelNotDispatchedMessage = "Model request was not sent: execution ownership lost";
const handoffReason = "approved_plan_after_unsent_model";

export function creationApprovalHandoffEvent(admission: CreationAdmissionV2, failure: CreationJournalEventV2): CreationJournalEventV2 {
  if (admission.source.kind !== "approved_plan" || failure.payload.type !== "model.failure") throw Error("approval_handoff_invalid");
  return {
    schema_version: 2, task_session_id: admission.task_session_id, event_id: `approval_handoff_${admission.identity_digest}`,
    sequence: failure.sequence + 1, timestamp: admission.admitted_at, document_revision: failure.document_revision, stage: failure.stage,
    payload: {type: "continuation.yield", continuation_id: failure.payload.continuation_id, reason: handoffReason},
  };
}

export function isCreationApprovalHandoffEvent(admission: CreationAdmissionV2, event: CreationJournalEventV2): boolean {
  return admission.source.kind === "approved_plan" && event.event_id === `approval_handoff_${admission.identity_digest}` &&
    event.task_session_id === admission.task_session_id && event.sequence === admission.intent_journal_revision &&
    event.document_revision === admission.document.revision && event.timestamp === admission.admitted_at &&
    event.payload.type === "continuation.yield" && event.payload.reason === handoffReason;
}

export async function matchesCreationAdmissionJournal(journal: CreationJournalStore, admission: CreationAdmissionV2, head: CreationJournalHeadV2 | undefined): Promise<boolean> {
  const frozen = admission.intent_journal_revision;
  if ((head?.revision ?? null) === frozen) return true;
  if (admission.source.kind !== "approved_plan" || frozen === null || head?.revision !== frozen + 1 || head.continuation?.status !== "yielded") return false;
  const {items, next_cursor} = await journal.page(admission.task_session_id, {after_sequence: frozen - 1, limit: 1});
  const marker = items[0];
  return next_cursor === undefined && !!marker && isCreationApprovalHandoffEvent(admission, marker) &&
    marker.payload.type === "continuation.yield" && marker.payload.continuation_id === head.continuation.continuation_id;
}

/** Recognize only the host's proven pre-dispatch failure and its uninterrupted request/time settlement. */
export async function settledUnsentCreationRequest(journal: CreationJournalStore, head: CreationJournalHeadV2): Promise<CreationJournalEventV2 | undefined> {
  const c = head.continuation;
  if (c?.status !== "active" || c.active_request || c.active_action || c.active_decision || c.active_compaction || c.unknown_compaction ||
      c.phase_feedback || c.conversation || c.execution_time?.reservations.some(r => r.elapsed_ms === undefined || r.retained)) return;
  const timed = !!c.execution_time;
  const length = timed ? 4 : 2;
  if (head.event_count < length) return;
  const {items, next_cursor} = await journal.page(head.task_session_id, {after_sequence: head.event_count - length - 1, limit: length});
  const request = items[0], failure = items.at(-1);
  if (next_cursor !== undefined || items.length !== length || request?.payload.type !== "model.request" || failure?.payload.type !== "model.failure" ||
      failure.payload.message !== creationModelNotDispatchedMessage || failure.payload.request_event_id !== request.event_id ||
      failure.payload.provider_phase || failure.payload.configuration_issue || failure.payload.output_validation || failure.payload.context_retry_stop ||
      items.some(e => !("continuation_id" in e.payload) || e.payload.continuation_id !== c.continuation_id ||
        ("conversation_id" in e.payload && e.payload.conversation_id !== undefined) || e.stage !== request.stage || e.document_revision !== request.document_revision)) return;
  if (timed) {
    const reserve = items[1]?.payload, settle = items[2]?.payload;
    if (reserve?.type !== "execution.time.reserve" || reserve.call_event_id !== request.event_id || reserve.kind !== "model" ||
        settle?.type !== "execution.time.settle" || settle.call_event_id !== request.event_id || settle.elapsed_ms !== 0) return;
  }
  return failure;
}
