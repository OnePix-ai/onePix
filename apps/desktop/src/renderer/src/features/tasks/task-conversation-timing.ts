import type { TaskConversationTurn } from "./task-conversation-turns.js";
import { isCollaborationProgress } from "./conversation-operations.js";

export function taskConversationTiming(
  turn: TaskConversationTurn,
  { active, now }: { readonly active: boolean; readonly now: number },
): { readonly elapsedMs: number | undefined; readonly live: boolean } {
  const sentAt = turn.user.timestamp === undefined ? NaN : Date.parse(turn.user.timestamp);
  if (turn.continued || !Number.isFinite(sentAt)) return { elapsedMs: undefined, live: false };

  let elapsedMs = 0;
  let startedAt: number | undefined = sentAt;
  let lastAt = sentAt;
  const seen = new Set<string>();
  for (const event of [...turn.items].sort((left, right) => left.sequence - right.sequence)) {
    if (seen.has(event.event_id) || event.sequence <= turn.user.sequence) continue;
    seen.add(event.event_id);
    const timestamp = Date.parse(event.timestamp);
    if (!Number.isFinite(timestamp)) continue;
    // Event sequence is authoritative when the wall clock moves backwards.
    lastAt = Math.max(lastAt, timestamp);
    const payload = event.payload;
    const stopped = payload.type === "assistant.failure" || payload.type === "plan.linked" || payload.type === "system.notice" ||
      payload.type === "process.activity" && payload.status === "failed" ||
      payload.type === "creation.stage" && !isCollaborationProgress(payload) && (payload.review || ["yielded", "cancelled", "unknown", "failed"].includes(payload.status));
    if (stopped) {
      if (startedAt !== undefined) elapsedMs += lastAt - startedAt;
      startedAt = undefined;
    } else if (payload.type === "run.linked" || payload.type === "process.activity" && payload.status === "running" ||
      payload.type === "creation.stage" && payload.status === "running") {
      startedAt ??= lastAt;
    }
  }
  // Narrative replies after a pause cannot charge approval or offline waiting.
  const live = active && startedAt !== undefined && Number.isFinite(now);
  if (startedAt !== undefined) elapsedMs += (live ? Math.max(lastAt, now) : lastAt) - startedAt;
  return { elapsedMs, live };
}
