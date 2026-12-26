import type { CreationJournalEventV2, CreationTurnV2 } from '@onepix/agent-contracts';

/** Collapse only identical neighbouring notices. User messages and different
 * intervening journal records always preserve a new boundary. */
export function requiredCreationMessages(events: readonly CreationJournalEventV2[]) {
  return events.filter((event,index)=>{
    const previous=events[index-1]?.payload;
    const payload=event.payload;
    return payload.type==="user.message" || payload.type==="control.notice" &&
      (previous?.type!=="control.notice" || previous.text!==payload.text);
  });
}

/** Restricted stage feedback shares the main runner's durable historical checkpoint.
 * Required user messages are never silently sliced to meet the turn schema limit.
 * Leave one message slot for the verified current stage preview.
 */
export function projectCreationContextHistory(
  events: readonly CreationJournalEventV2[],
  throughSequence = Infinity,
): Pick<CreationTurnV2, 'messages' | 'context_checkpoint'> {
  let context_checkpoint: CreationTurnV2['context_checkpoint'];
  for (const event of events) {
    if (event.payload.type === 'context.compaction.completed' &&
        event.payload.checkpoint.through_sequence < throughSequence) {
      context_checkpoint = event.payload.checkpoint;
    }
  }
  const remaining = events.filter(event =>
    event.sequence > (context_checkpoint?.through_sequence ?? -1) && event.sequence <= throughSequence);
  const required = new Set(requiredCreationMessages(remaining));
  if (required.size > 63) throw Error('context_compaction_required');
  const assistantLimit = Math.min(8, 63 - required.size);
  const assistants = new Set((assistantLimit ? remaining.filter(event =>
    event.payload.type === 'assistant.response' || event.payload.type === 'phase.feedback.response')
    .slice(-assistantLimit) : []).map(event => event.event_id));
  const messages = remaining.flatMap<CreationTurnV2['messages'][number]>(event => {
    const payload = event.payload;
    if (required.has(event) && (payload.type === 'user.message' || payload.type === 'control.notice')) {
      return [{ role: 'user', text: payload.text, previews: [],
        ...(event.sequence === throughSequence && payload.type === 'user.message' && payload.history_quotes
          ? {history_quotes:payload.history_quotes} : {}),
        ...(payload.type === 'user.message' && payload.images?.length ? {images:payload.images} : {}) }];
    }
    if (assistants.has(event.event_id) &&
        (payload.type === 'assistant.response' || payload.type === 'phase.feedback.response')) {
      return [{ role: 'assistant', text: payload.text, previews: payload.verified_previews }];
    }
    return [];
  });
  return { messages, ...(context_checkpoint ? { context_checkpoint } : {}) };
}
