import type { TaskConversationEventV1 } from "@onepix/domain";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";

type Payload = TaskConversationEventV1["payload"];
type ActivityPayload = Extract<Payload, { readonly type: "process.activity" }>;
type FailurePayload = Extract<Payload, { readonly type: "assistant.failure" }>;
type NoticePayload = Extract<Payload, { readonly type: "system.notice" }>;
type ReplyPayload = Extract<Payload, { readonly type: "assistant.reply" }>;
type UserPayload = Extract<Payload, { readonly type: "user.message" }>;

export interface TaskConversationActivity {
  readonly itemCount: number;
  readonly kind: ActivityPayload["kind"];
  readonly status: ActivityPayload["status"];
}

export interface TaskConversationFailure extends Omit<FailurePayload, "type"> {}

export interface TaskConversationNotice extends Omit<NoticePayload, "type"> {}

export interface TaskConversationPlanLink {
  readonly agentSessionId: string;
  readonly requestSequence: number;
}

export interface TaskConversationReply extends Omit<ReplyPayload, "type"> {}

export interface TaskConversationUser extends Omit<UserPayload, "type"> {
  readonly eventId?: string;
  readonly sequence: number;
  readonly timestamp?: string;
  readonly recoveryControl?: true;
}

export interface TaskConversationTurn {
  readonly opening?: TaskConversationEventV1;
  readonly continued: boolean;
  readonly items: readonly TaskConversationEventV1[];
  readonly activities: readonly TaskConversationActivity[];
  readonly failure?: TaskConversationFailure;
  readonly key: string;
  readonly notices: readonly TaskConversationNotice[];
  readonly planLinks: readonly TaskConversationPlanLink[];
  readonly reply?: TaskConversationReply;
  readonly user: TaskConversationUser;
}

interface MutableTurn {
  opening?: TaskConversationEventV1;
  continued: boolean;
  items: TaskConversationEventV1[];
  activities: TaskConversationActivity[];
  failure?: TaskConversationFailure;
  key: string;
  notices: TaskConversationNotice[];
  planLinks: TaskConversationPlanLink[];
  reply?: TaskConversationReply;
  user: TaskConversationUser;
}

function followsModelFailure(items: readonly TaskConversationEventV1[], notice: TaskConversationEventV1): boolean {
  const previous = items.at(-2)?.payload;
  const failure = items.at(previous?.type === "creation.stage" && previous.status === "yielded" ? -3 : -2);
  return failure?.payload.type === "assistant.failure" && failure.payload.stage === "conversation" &&
    failure.creation?.stage === notice.creation?.stage &&
    failure.creation?.document_revision === notice.creation?.document_revision;
}

export function projectTaskConversation(
  source: readonly TaskConversationEventV1[],
  recoveryMessages: NonNullable<TaskSessionDetailViewV1["recovery_messages"]> = [],
): readonly TaskConversationTurn[] {
  const turns: MutableTurn[] = [];
  const userTurns = new Map<string, MutableTurn>();
  let current: MutableTurn | undefined;
  const seen = new Set<string>();
  const lastSequence = source.reduce((last, event) => Math.max(last, event.sequence), -1);
  const firstEvent = [...source].sort((left, right) => left.sequence - right.sequence)[0];
  const firstSequence = firstEvent?.sequence ?? -1;
  const recoveryOrder = (left: typeof recoveryMessages[number], right: typeof recoveryMessages[number]) =>
    left.after_sequence - right.after_sequence || left.timestamp.localeCompare(right.timestamp) || left.idempotency_key.localeCompare(right.idempotency_key);
  // A later page may continue one prior control turn; older controls are not
  // empty user bubbles on every page, and future-page controls stay hidden.
  const preceding = firstEvent && firstEvent.payload.type !== "user.message"
    ? recoveryMessages.filter(message => message.after_sequence < firstSequence).sort(recoveryOrder).at(-1)
    : undefined;
  const visibleRecovery = recoveryMessages.filter(message => message.after_sequence >= (firstSequence === 0 ? -1 : firstSequence) && message.after_sequence <= lastSequence);
  if (preceding) visibleRecovery.unshift(preceding);
  const timeline = [
    ...source.map(event => ({kind: "native" as const, sequence: event.sequence, event})),
    ...visibleRecovery
      .map(message => ({kind: "recovery" as const, sequence: message.after_sequence, message, continued: message === preceding})),
  ].sort((left, right) => left.sequence - right.sequence ||
    (left.kind === "native" ? -1 : right.kind === "native" ? 1 :
      left.message.timestamp.localeCompare(right.message.timestamp) || left.message.idempotency_key.localeCompare(right.message.idempotency_key)));
  for (const item of timeline) {
    if (item.kind === "recovery") {
      const key = `recovery:${item.message.idempotency_key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      current = {continued:item.continued,items:[],activities:[],notices:[],planLinks:[],key,
        user:{message:item.message.message,sequence:item.message.after_sequence,timestamp:item.message.timestamp,recoveryControl:true}};
      turns.push(current);
      continue;
    }
    const event = item.event;
    if (seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    const { payload } = event;
    if (payload.type === "user.message") {
      current = {
        opening: event,
        continued: false,
        items: [],
        activities: [],
        key: event.event_id,
        notices: [],
        planLinks: [],
        user: { message: payload.message, ...(payload.history_quotes ? {history_quotes:payload.history_quotes} : {}), eventId: event.creation?.event_id ?? event.event_id, sequence: event.sequence, timestamp: event.timestamp, ...(payload.images?.length?{images:payload.images}:{}) },
      };
      turns.push(current);
      if (event.creation?.event_id) userTurns.set(event.creation.event_id, current);
      continue;
    }
    const replyTo = payload.type === "assistant.reply" ? event.creation?.reply_to_event_id : undefined;
    let target = replyTo === undefined ? current : userTurns.get(replyTo);
    if (!target) {
      target = {continued:true,items:[],activities:[],key:event.event_id,notices:[],planLinks:[],user:{message:"",sequence:event.sequence-1}};
      if (replyTo === undefined) current = target;
      turns.push(target);
    }
    target.items.push(event);
    if (payload.type === "process.activity") {
      const next = {
        itemCount: payload.item_count,
        kind: payload.kind,
        status: payload.status,
      };
      const index = target.activities.findIndex(({ kind }) => kind === payload.kind);
      if (index === -1) target.activities.push(next);
      else target.activities[index] = next;
      continue;
    }
    if (payload.type === "assistant.reply") {
      target.reply = {
        decision: payload.decision,
        message: payload.message,
        rolling_summary: payload.rolling_summary,
        rolling_summary_revision: payload.rolling_summary_revision,
      };
      continue;
    }
    if (payload.type === "assistant.failure") {
      target.failure = {
        code: payload.code,
        ...(payload.rate_limit && {rate_limit:payload.rate_limit}),
        ...(payload.reason === undefined ? {} : { reason: payload.reason }),
        retryable: payload.retryable,
        stage: payload.stage,
      };
      continue;
    }
    if (payload.type === "plan.linked") {
      target.planLinks.push({
        agentSessionId: payload.agent_session_id,
        requestSequence: payload.request_sequence,
      });
      continue;
    }
    if (payload.type === "system.notice") {
      // Keep the journal event in items for traces, timing and recovery. Its generic
      // summary would duplicate the failure card above it in this turn.
      if (payload.notice === "process_unavailable" && payload.code === "model_request_failed" &&
          followsModelFailure(target.items, event)) continue;
      target.notices.push({
        ...(payload.code === undefined ? {} : { code: payload.code }),
        ...(payload.rate_limit && {rate_limit:payload.rate_limit}),
        notice: payload.notice,
      });
    }
  }
  return turns;
}
