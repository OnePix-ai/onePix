import type { CreationAdmissionV2 } from "./creation-admission.js";
import type { CreationJournalEventV2, CreationJournalHeadV2, CreationJournalStore } from "./creation-journal.js";

export const creationModelNotDispatchedMessage = "Model request was not sent: execution ownership lost";
const handoffReason = "approved_plan_after_unsent_model";
const blockedContinueHandoff = "approved_plan_after_blocked_continue";
const continuePrefix = "Continue creation: ";
const unavailablePlan = "creation_stage_plan_original_missing";
type ControlIdentity = { readonly eventId: string; readonly operationId: string };
const diagnosticChat = (event: CreationJournalEventV2) => event.payload.type === "recovery.chat.message" || event.payload.type === "recovery.chat.reply";
const contiguousFor = (events: readonly CreationJournalEventV2[], task: CreationJournalEventV2["task_session_id"], first: number) =>
  events.every((event, index) => event.sequence === first + index && event.task_session_id === task);

function continueCommand(event: CreationJournalEventV2, admission: CreationAdmissionV2, aggregateRevision?: number) {
  const payload = event.payload;
  if (payload.type !== "control.notice" || !payload.restart_recovery || !payload.text.startsWith(continuePrefix) || payload.text.length > 2048) return;
  try {
    const { expected_revision, operation_id } = JSON.parse(payload.text.slice(continuePrefix.length));
    if (!Number.isSafeInteger(expected_revision) || expected_revision < 0 || (aggregateRevision !== undefined && aggregateRevision !== expected_revision) ||
        typeof operation_id !== "string" || !/^task_session_operation_[a-z0-9]{26}$/u.test(operation_id)) return;
    const expected = { document_revision: admission.document.revision, expected_revision, operation_id, schema_version: 1, task_session_id: admission.task_session_id };
    if (payload.text === `${continuePrefix}${JSON.stringify(expected)}`) return expected;
  } catch { /* Corrupt or unrelated journal text cannot authorize a handoff. */ }
}

/** Only exact same-work Continue attempts ending in the no-plan guard can be consumed. */
function blockedContinueControls(
  admission: CreationAdmissionV2, tail: readonly CreationJournalEventV2[], continuationId: string,
  aggregateRevision?: number, stage?: CreationJournalEventV2["stage"],
): ControlIdentity[] | undefined {
  const frozen = admission.intent_journal_revision;
  const events = tail.filter(event => !diagnosticChat(event));
  stage ??= events[0]?.stage;
  if (admission.source.kind !== "approved_plan" || frozen === null || events.length < 3 || !stage ||
      !contiguousFor(tail, admission.task_session_id, frozen) ||
      events.some(event => event.document_revision !== admission.document.revision || event.stage !== stage || event.timestamp < admission.admitted_at)) return;
  const identities: ControlIdentity[] = [];
  for (let index = 0; index < events.length; index += 2) {
    const control = events[index]!;
    const request = continueCommand(control, admission, aggregateRevision);
    if (!request) return;
    aggregateRevision = request.expected_revision;
    if (index === 0) {
      const resumed = events[++index]?.payload;
      if (resumed?.type !== "continuation.resume" || resumed.reason !== "authorized_work_progression" || resumed.continuation_id !== continuationId) return;
    }
    const blocked = events[index + 1];
    if (blocked?.payload.type !== "control.notice" || blocked.payload.restart_recovery || blocked.payload.text !== `Creation capability unavailable: ${unavailablePlan}`) return;
    identities.push(
      { eventId: control.event_id, operationId: request.operation_id },
      { eventId: blocked.event_id, operationId: `${request.operation_id}:blocked:${unavailablePlan}` },
    );
  }
  return identities;
}

const blockedContinueHandoffId = (admission: CreationAdmissionV2) => `approval_continue_recovery_${admission.identity_digest}`;

function findBlockedContinueHandoff(admission: CreationAdmissionV2, events: readonly CreationJournalEventV2[], aggregateRevision?: number, stage?: CreationJournalEventV2["stage"]) {
  const index = events.findIndex(event => event.event_id === blockedContinueHandoffId(admission));
  const marker = events[index];
  const controlsTail = events.slice(0, index);
  const tailEnd = controlsTail.findLast(event => !diagnosticChat(event));
  if (!marker || !tailEnd || marker.payload.type !== "continuation.yield" || marker.payload.reason !== blockedContinueHandoff ||
      marker.task_session_id !== admission.task_session_id || marker.sequence !== events[index - 1]!.sequence + 1 || marker.timestamp !== tailEnd.timestamp ||
      marker.document_revision !== tailEnd.document_revision || marker.stage !== tailEnd.stage) return;
  const controls = blockedContinueControls(admission, controlsTail, marker.payload.continuation_id, aggregateRevision, stage);
  return controls ? { controls, length: index + 1, continuationId: marker.payload.continuation_id } : undefined;
}

export function approvedContinueRecoveryPrefixLength(
  admission: CreationAdmissionV2, events: readonly CreationJournalEventV2[], aggregateRevision: number,
  stage: CreationJournalEventV2["stage"], digest: (input: string) => string,
): number {
  const handoff = findBlockedContinueHandoff(admission, events, aggregateRevision, stage);
  return handoff && handoff.controls.every(({ eventId, operationId }) => eventId === `control_${digest(operationId)}`) ? handoff.length : 0;
}

async function verifyContinueControlIdentities(controls: readonly ControlIdentity[]): Promise<boolean> {
  const results = await Promise.all(controls.map(async ({ eventId, operationId }) => {
    const bytes = new TextEncoder().encode(JSON.stringify(operationId));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    return eventId === `control_${digest}`;
  }));
  return results.every(Boolean);
}

async function readApprovalTail(journal: CreationJournalStore, admission: CreationAdmissionV2, head: CreationJournalHeadV2) {
  const frozen = admission.intent_journal_revision ?? 0;
  if (head.task_session_id !== admission.task_session_id || head.revision !== head.event_count || head.revision <= frozen) return;
  const events: CreationJournalEventV2[] = [];
  let after_sequence: number | undefined = frozen - 1;
  do {
    const { items, next_cursor } = await journal.page(admission.task_session_id, { after_sequence, limit: 100 });
    events.push(...items);
    if (events.length > head.event_count - frozen) return;
    after_sequence = next_cursor;
  } while (after_sequence !== undefined);
  return events.length === head.event_count - frozen && contiguousFor(events, admission.task_session_id, frozen) ? events : undefined;
}

export async function creationApprovalContinueHandoffEvent(
  journal: CreationJournalStore, admission: CreationAdmissionV2, head: CreationJournalHeadV2,
  aggregateRevision: number, stage: CreationJournalEventV2["stage"],
): Promise<CreationJournalEventV2 | undefined> {
  const continuation = head.continuation;
  if (continuation?.status !== "active" || continuation.active_request || continuation.active_action || continuation.active_decision ||
      continuation.active_compaction || continuation.unknown_compaction || continuation.conversation || continuation.phase_feedback ||
      continuation.execution_time?.reservations.some(reservation => reservation.elapsed_ms === undefined || reservation.retained)) return;
  const events = await readApprovalTail(journal, admission, head);
  if (!events) return;
  const controls = blockedContinueControls(admission, events, continuation.continuation_id, aggregateRevision, stage);
  if (!controls || !await verifyContinueControlIdentities(controls)) return;
  return {
    schema_version: 2, task_session_id: admission.task_session_id, event_id: blockedContinueHandoffId(admission),
    sequence: head.event_count, timestamp: events.findLast(event => !diagnosticChat(event))!.timestamp, document_revision: admission.document.revision, stage,
    payload: { type: "continuation.yield", continuation_id: continuation.continuation_id, reason: blockedContinueHandoff },
  };
}

export function creationApprovalHandoffEvent(admission: CreationAdmissionV2, failure: CreationJournalEventV2, sequence = failure.sequence + 1): CreationJournalEventV2 {
  if (admission.source.kind !== "approved_plan" || failure.payload.type !== "model.failure") throw Error("approval_handoff_invalid");
  return {
    schema_version: 2, task_session_id: admission.task_session_id, event_id: `approval_handoff_${admission.identity_digest}`,
    sequence, timestamp: admission.admitted_at, document_revision: failure.document_revision, stage: failure.stage,
    payload: {type: "continuation.yield", continuation_id: failure.payload.continuation_id, reason: handoffReason},
  };
}

export function isCreationApprovalHandoffEvent(admission: CreationAdmissionV2, event: CreationJournalEventV2, sequence = admission.intent_journal_revision): boolean {
  return admission.source.kind === "approved_plan" && event.event_id === `approval_handoff_${admission.identity_digest}` &&
    admission.intent_journal_revision !== null && sequence !== null && sequence >= admission.intent_journal_revision &&
    event.task_session_id === admission.task_session_id && event.sequence === sequence &&
    event.document_revision === admission.document.revision && event.timestamp === admission.admitted_at &&
    event.payload.type === "continuation.yield" && event.payload.reason === handoffReason;
}

export async function matchesCreationAdmissionJournal(journal: CreationJournalStore, admission: CreationAdmissionV2, head: CreationJournalHeadV2 | undefined): Promise<boolean> {
  const frozen = admission.intent_journal_revision;
  if ((head?.revision ?? null) === frozen) return true;
  if (admission.source.kind !== "approved_plan" || !head) return false;
  const events = await readApprovalTail(journal, admission, head);
  if (!events) return false;
  const first = events.find(event => !diagnosticChat(event));
  if (!first) return true;
  const continuation = head.continuation;
  if (frozen === null || continuation?.status !== "yielded") return false;
  if (isCreationApprovalHandoffEvent(admission, first, first.sequence) && first.payload.type === "continuation.yield" &&
      first.payload.continuation_id === continuation.continuation_id && events.slice(first.sequence - frozen + 1).every(diagnosticChat)) return true;
  const handoff = findBlockedContinueHandoff(admission, events);
  return handoff !== undefined && events.slice(handoff.length).every(diagnosticChat) && handoff.continuationId === continuation.continuation_id &&
    await verifyContinueControlIdentities(handoff.controls);
}

async function latestProductionEvents(journal: CreationJournalStore, head: CreationJournalHeadV2, length: number) {
  let end = head.event_count;
  let first = Math.max(0, end - length);
  const events: CreationJournalEventV2[] = [];
  while (end > 0 && events.length < length) {
    const {items, next_cursor} = await journal.page(head.task_session_id,{after_sequence:first-1,limit:end-first});
    if (items.length !== end - first || !contiguousFor(items, head.task_session_id, first) ||
        end === head.event_count && next_cursor !== undefined) return;
    events.unshift(...items.filter(event => !diagnosticChat(event)));
    end = first;
    first = Math.max(0, end - 100);
  }
  return events.length >= length ? events.slice(-length) : undefined;
}

/** Recognize only the host's proven pre-dispatch failure and its uninterrupted request/time settlement. */
export async function settledUnsentCreationRequest(journal: CreationJournalStore, head: CreationJournalHeadV2): Promise<CreationJournalEventV2 | undefined> {
  const c = head.continuation;
  if (c?.status !== "active" || c.active_request || c.active_action || c.active_decision || c.active_compaction || c.unknown_compaction ||
      c.phase_feedback || c.conversation || c.execution_time?.reservations.some(r => r.elapsed_ms === undefined || r.retained)) return;
  const timed = !!c.execution_time;
  const length = timed ? 4 : 2;
  if (head.event_count < length) return;
  const items = await latestProductionEvents(journal, head, length);
  if (!items) return;
  const request = items[0], failure = items.at(-1);
  if (request?.payload.type !== "model.request" || failure?.payload.type !== "model.failure" ||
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
