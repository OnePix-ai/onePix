import type { TaskConversationEventV1 } from "@onepix/domain";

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
  readonly sequence: number;
  readonly timestamp?: string;
}

export interface TaskConversationTurn {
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

export function projectTaskConversation(
  source: readonly TaskConversationEventV1[],
): readonly TaskConversationTurn[] {
  const turns: MutableTurn[] = [];
  let current: MutableTurn | undefined;
  const seen = new Set<string>();
  for (const event of [...source].sort((left, right) => left.sequence - right.sequence)) {
    if (seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    const { payload } = event;
    if (payload.type === "user.message") {
      current = {
        continued: false,
        items: [],
        activities: [],
        key: event.event_id,
        notices: [],
        planLinks: [],
        user: { message: payload.message, sequence: event.sequence, timestamp: event.timestamp },
      };
      turns.push(current);
      continue;
    }
    if (current === undefined) {
      current = {continued:true,items:[],activities:[],key:event.event_id,notices:[],planLinks:[],user:{message:"",sequence:event.sequence-1}};
      turns.push(current);
    }
    current.items.push(event);
    if (payload.type === "process.activity") {
      const next = {
        itemCount: payload.item_count,
        kind: payload.kind,
        status: payload.status,
      };
      const index = current.activities.findIndex(({ kind }) => kind === payload.kind);
      if (index === -1) current.activities.push(next);
      else current.activities[index] = next;
      continue;
    }
    if (payload.type === "assistant.reply") {
      current.reply = {
        decision: payload.decision,
        message: payload.message,
        rolling_summary: payload.rolling_summary,
        rolling_summary_revision: payload.rolling_summary_revision,
      };
      continue;
    }
    if (payload.type === "assistant.failure") {
      current.failure = {
        code: payload.code,
        ...(payload.reason === undefined ? {} : { reason: payload.reason }),
        retryable: payload.retryable,
        stage: payload.stage,
      };
      continue;
    }
    if (payload.type === "plan.linked") {
      current.planLinks.push({
        agentSessionId: payload.agent_session_id,
        requestSequence: payload.request_sequence,
      });
      continue;
    }
    if (payload.type === "system.notice") {
      current.notices.push({
        ...(payload.code === undefined ? {} : { code: payload.code }),
        notice: payload.notice,
      });
    }
  }
  return turns;
}
