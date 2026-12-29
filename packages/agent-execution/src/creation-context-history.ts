import type { CreationJournalEventV2, CreationTurnV2 } from '@onepix/agent-contracts';

// Only optional discoveries expire at a new request. Durable receipts, current
// command contracts, errors and the latest observation are admitted separately.
const discoveryTools = new Set([
  "creation.tools.describe", "creation.history.read", "workspace.list", "workspace.stat", "workspace.search",
  "assets.query", "resources.discover", "resources.list",
]);
export function optionalCreationEvidence(row: CreationTurnV2["observations"][number], latestUser?: CreationJournalEventV2) {
  if (!latestUser || !row.source_event || !discoveryTools.has(row.tool.id)) return true;
  return (row.source_event.action_sequence ?? row.source_event.sequence) > latestUser.sequence;
}

/** Count each exact workspace page only once against the recent evidence window.
 * Never remove required receipts or infer a location from untrusted file content. */
export function recentCreationEvidence(rows: CreationTurnV2["observations"],
    required: ReadonlySet<CreationTurnV2["observations"][number]>, latestUser?: CreationJournalEventV2) {
  const recent: CreationTurnV2["observations"] = [];
  const pages = new Map<string, string>();
  for (let i = rows.length - 1; i >= 0 && recent.length < 15; i--) {
    const row = rows[i]!;
    if (row.status !== "succeeded" || !optionalCreationEvidence(row, latestUser)) continue;
    const location = row.source_event?.workspace_read;
    if (row.tool.id === "workspace.read" && location && latestUser &&
        (row.source_event?.action_sequence ?? -1) > latestUser.sequence &&
        row.output && typeof row.output === "object" && !Array.isArray(row.output) && typeof row.output.text === "string") {
      const { text, ...metadata } = row.output;
      const key = JSON.stringify([row.tool.version, location.root_id, location.path, metadata]);
      if (pages.get(key) === text) continue;
      pages.set(key, text);
    }
    if (!required.has(row)) recent.push(row);
  }
  return recent.reverse();
}

/** Keep the adjacent clarification separately. Command narration from earlier
 * requests is redundant with the receipts and is never evidence of completion. */
export function optionalCreationReplies(events: readonly CreationJournalEventV2[], turn: CreationTurnV2,
    conversationId: string | undefined, precedingReply: CreationJournalEventV2 | undefined) {
  const seen = new Set<string>();
  return events.slice().reverse().filter(event => {
    const p = event.payload;
    if (p.type !== "assistant.response" || p.conversation_id !== conversationId || event === precedingReply) return false;
    if (event.stage !== turn.current_stage || event.sequence <= (turn.current_user_request?.sequence ?? -1)) return false;
    const key = JSON.stringify([p.text, p.verified_previews]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,8);
}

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
