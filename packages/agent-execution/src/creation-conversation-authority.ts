import type { CreationJournalEventV2, CreationJournalHeadV2 } from "@onepix/agent-contracts";
import type { CreationStateV2 } from "@onepix/application";

/** Pure verification shared by independent host owners. A model descriptor is never authority. */
export function verifyCreationConversationAction(input: {
  action: CreationJournalEventV2;
  decision: CreationJournalEventV2;
  request: CreationJournalEventV2;
  events: readonly CreationJournalEventV2[];
  head: CreationJournalHeadV2 | undefined;
  state: CreationStateV2;
  phase: "dispatch" | "lookup";
  digest(value: unknown): string;
  model_digest?: string;
}) {
  const { action, decision, request, events, head, state, phase, digest } = input;
  if (action.payload.type !== "action.intent" || decision.payload.type !== "model.decision" || request.payload.type !== "model.request") throw Error("conversation_action_mismatch");
  const id = action.payload.conversation_id;
  if (!id) {
    if (decision.payload.conversation_id || request.payload.conversation_id) throw Error("conversation_action_mismatch");
    return undefined;
  }
  const original = events.find(event => event.payload.type === "conversation.start" && event.payload.conversation_id === id);
  if (!original || original.payload.type !== "conversation.start") throw Error("conversation_original_missing");
  const binding = original.payload.binding;
  const message = events.find(event => event.event_id === binding.message_event_id);
  if (!message || message.payload.type !== "user.message" || message.sequence !== binding.message_sequence || digest(message) !== binding.message_digest ||
      message.sequence >= original.sequence || original.sequence >= request.sequence || request.sequence >= decision.sequence || decision.sequence >= action.sequence ||
      action.payload.decision_event_id !== decision.event_id || decision.payload.request_event_id !== request.event_id ||
      decision.payload.conversation_id !== id || request.payload.conversation_id !== id ||
      original.payload.continuation_id !== action.payload.continuation_id || decision.payload.continuation_id !== action.payload.continuation_id || request.payload.continuation_id !== action.payload.continuation_id ||
      input.model_digest !== undefined && input.model_digest !== binding.model_digest ||
      digest({ scope: state.session.scope, project_id: state.session.project_id ?? null }) !== binding.scope_digest) throw Error("conversation_original_mismatch");
  if(binding.outer_action){
    const outer=events.find(event=>event.event_id===binding.outer_action!.event_id);
    if(!outer||outer.payload.type!=="action.intent"||outer.payload.operation_id!==binding.outer_action.operation_id||digest(outer)!==binding.outer_action.digest||outer.sequence>=message.sequence)throw Error("conversation_outer_action_mismatch");
  }
  if (phase === "dispatch") {
    const continuation = head?.continuation, lane = continuation?.conversation;
    if(binding.outer_action&&(continuation?.active_action?.event_id!==binding.outer_action.event_id||continuation.active_action.operation_id!==binding.outer_action.operation_id))throw Error("conversation_outer_action_mismatch");
    if (continuation?.continuation_id !== action.payload.continuation_id || lane?.conversation_id !== id || digest(lane.binding) !== digest(binding) ||
        lane.active_action?.event_id !== action.event_id || lane.active_action.operation_id !== action.payload.operation_id || lane.active_decision?.event_id !== decision.event_id ||
        events.some(event => event.sequence > request.sequence && (event.payload.type === "user.message" || event.payload.type === "control.notice")) ||
        (state.model_calls?.length??0)<(binding.model_call_count??0)||state.revision !== binding.state_revision+(state.model_calls?.length??0)-(binding.model_call_count??0)+(state.tool_calls?.length??0)-(binding.tool_call_count??0) || digest(state.document) !== binding.work_digest || state.session.phase !== binding.phase ||
        digest(state.session.pending_review ?? null) !== binding.review_digest || digest(state.session.execution_policy) !== binding.policy_digest ||
        state.document.revision !== action.document_revision || state.session.current_stage !== action.stage) throw Error("conversation_action_stale");
  }
  return binding;
}
