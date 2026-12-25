import type { TaskConversationEventV1 } from "@onepix/domain";

interface Operation {
  readonly first: TaskConversationEventV1;
  current: TaskConversationEventV1;
  readonly events: TaskConversationEventV1[];
}

/** A privacy-filtered child can retain only its stage label. Neither form
 * can supersede the parent action's dispatch or terminal receipt. */
export function isCollaborationProgress(payload:TaskConversationEventV1["payload"]) {
  return payload.type === "creation.stage" && (!!payload.collaboration || payload.label==="Collaboration progress");
}

/** Only events the host bound to the same original action can replace each other's visible status. */
export function conversationOperations(events: readonly TaskConversationEventV1[], includeRequests = false) {
  const originals = new Map<string, Operation>();
  const byEvent = new Map<string, Operation>();
  for (const event of [...events].sort((left, right) => left.sequence - right.sequence)) {
    const source = event.creation;
    if (isCollaborationProgress(event.payload)) continue;
    const request = includeRequests && event.payload.type === "creation.stage" && !event.payload.review
      ? source?.request_event_id : undefined;
    if (!source || (!source.action_event_id && !request) || byEvent.has(event.event_id) ||
        event.payload.type !== "creation.stage" && event.payload.type !== "resource.activity") continue;
    const key = JSON.stringify([event.task_session_id, source.action_event_id, request, source.stage, source.document_revision]);
    const group: Operation = originals.get(key) ?? { first: event, current: event, events: [] };
    group.events.push(event);
    group.current = event;
    originals.set(key, group);
    byEvent.set(event.event_id, group);
  }
  return byEvent;
}

export function currentOperationEvents(events: readonly TaskConversationEventV1[]) {
  const operations = conversationOperations(events);
  return events.filter(event => {
    if (isCollaborationProgress(event.payload)) return false;
    const operation = operations.get(event.event_id);
    return !operation || operation.current.event_id === event.event_id;
  });
}

/** A provider's running receipt settles uncertainty about dispatch, not about the result. */
export function operationBlocksHandoff(event: TaskConversationEventV1) {
  const payload = event.payload;
  return payload.type === "creation.stage" && (payload.status === "unknown" || payload.status === "cancelled" ||
    payload.status === "running" && event.creation?.action_event_id !== undefined);
}
