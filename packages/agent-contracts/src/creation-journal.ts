import { phaseFeedbackPayloadSchemas,phaseFeedbackSlotSchema } from "./creation-phase-feedback.js";
import { creationAppliedResourceProofsSchema, creationResourceContextIssuesSchema } from "./creation-port.js";
import { creationAuxiliaryModelCallSchema } from "./creation-auxiliary-model.js";
import { resourceChangesPageSchema, artifactRefSchema, creationStageSchema, taskSessionIdSchema } from "@onepix/domain";
import { z } from "zod";
import { creationDecisionSchema } from "./creation.js";
import { preflightJsonValue, type JsonValue } from "./safety.js";

/** Leaves ample room for the guarded JSON record and its digest envelope. */
export const MAX_CREATION_JOURNAL_EVENT_BYTES = 1_000_000;
const integer = z.number().int().safe().nonnegative();
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const text = z.string().max(256 * 1024);
const run = { continuation_id: id };
const eventBinding = { document_revision: integer, stage: creationStageSchema };
const json = z.unknown().transform((value, context): JsonValue => {
  const result = preflightJsonValue(value, {
    maxSerializedBytes: 256 * 1024, maxStringBytes: 256 * 1024,
    maxDepth: 64, maxNodes: 65_536, maxObjectKeys: 2048, maxArrayItems: 4096,
  });
  if (result.ok) return result.value;
  context.addIssue({ code: "custom", message: "Invalid bounded observation" });
  return z.NEVER;
});
const payload = z.discriminatedUnion("type", [
  ...phaseFeedbackPayloadSchemas,
  z.object({ type: z.literal("user.message"), text, invalidated_review_id: id.optional() }).strict(),
  // These control events are trusted host inputs, never CreationDecision variants.
  z.object({
    type: z.literal("continuation.start"), ...run,
    model_call_limit: integer.min(1).max(1000), tool_call_limit: integer.max(1000),
  }).strict(),
  ...(["continuation.yield", "continuation.finish", "continuation.cancel"] as const).map(
    (type) => z.object({ type: z.literal(type), ...run, reason: text }).strict(),
  ),
  z.object({ type: z.literal("control.notice"), text }).strict(),
  z.object({ type: z.literal("model.request"), ...run, resource_catalog: resourceChangesPageSchema, resource_context_issues: creationResourceContextIssuesSchema.default([]), applied_resources: creationAppliedResourceProofsSchema(32) }).strict(),
  z.object({ type:z.literal("auxiliary.model.reserve"), ...run, action_event_id:id, operation_id:id, call:creationAuxiliaryModelCallSchema }).strict(),
  z.object({ type: z.literal("model.decision"), ...run, request_event_id: id, decision: creationDecisionSchema }).strict(),
  ...(["model.failure", "model.unknown"] as const).map(
    (type) => z.object({ type: z.literal(type), ...run, request_event_id: id, message: text }).strict(),
  ),
  z.object({ type: z.literal("model.retry"), ...run, request_event_id: id, reason: text }).strict(),
  z.object({ type: z.literal("action.intent"), ...run, decision_event_id: id, operation_id: id }).strict(),
  z.object({ type: z.literal("action.observation"), ...run, action_event_id: id, operation_id: id, status: z.enum(["running", "unknown", "succeeded", "failed"]), output: json }).strict(),
  z.object({ type: z.literal("application.receipt"), ...run, action_event_id: id, operation_id: id, receipt_revision: integer }).strict(),
  z.object({
    type: z.literal("assistant.response"), ...run, decision_event_id: id, text,
    // The host resolves and verifies these; persistence never grants artifact access.
    verified_previews: z.array(artifactRefSchema).max(32),
  }).strict(),
]);
const eventObject = z.object({
  schema_version: z.literal(1), task_session_id: taskSessionIdSchema,
  event_id: id, sequence: integer, timestamp: z.iso.datetime({ offset: true }),
  ...eventBinding, payload,
}).strict();
export type CreationJournalErrorCode =
  | "journal_invalid"
  | "journal_transition_invalid"
  | "journal_conflict"
  | "journal_id_conflict"
  | "journal_event_too_large"
  | "journal_committed_event_missing"
  | "journal_committed_history_invalid";
export class CreationJournalError extends Error {
  readonly code: CreationJournalErrorCode;
  constructor(code: CreationJournalErrorCode) {
    super(code);
    this.code = code;
    this.name = "CreationJournalError";
  }
}
/** Structural preflight detaches before any asynchronous publication and rejects accessors/cycles. */
export const creationJournalEventSchema = z.preprocess((value, context): unknown => {
  const result = preflightJsonValue(value, {
    maxSerializedBytes: MAX_CREATION_JOURNAL_EVENT_BYTES,
    maxStringBytes: MAX_CREATION_JOURNAL_EVENT_BYTES,
    maxDepth: 80, maxNodes: 100_000, maxObjectKeys: 4096, maxArrayItems: 8192,
  });
  if (!result.ok) {
    const tooLarge = result.issues.some((issue) => issue.message.includes("byte limit"));
    context.addIssue({ code: "custom", message: tooLarge ? "journal_event_too_large" : "journal_invalid" });
    return z.NEVER;
  }
  return result.value;
}, eventObject);
const decisionRef = z.object({
  event_id: id, action_status: z.enum(["pending", "completed"]),
  type: z.enum(["reply", "command", "revise_document", "submit_review"]),
  ...eventBinding,
}).strict();
export const creationContinuationSchema = z.object({
  continuation_id: id, model_call_limit: integer.min(1).max(1000), tool_call_limit: integer.max(1000), model_calls: integer, tool_calls: integer,
  status: z.enum(["active", "yielded", "finished", "cancelled"]),
  phase_feedback:phaseFeedbackSlotSchema.optional(),
  consumed_phase_feedback:z.array(id).max(1000).optional(),
  active_request: z.object({ event_id: id, status: z.literal("unknown"), document_revision: integer, stage: creationStageSchema }).strict().optional(),
  active_decision: decisionRef.optional(),
  active_action: z.object({ event_id: id, operation_id: id, decision_event_id: id, document_revision: integer, stage: creationStageSchema }).strict().optional(),
}).strict().superRefine((value, context) => {
  if (
    value.model_calls > value.model_call_limit || value.tool_calls > value.tool_call_limit ||
    (value.active_request && value.active_decision) ||
    (value.active_action && !value.active_decision) ||
    (value.phase_feedback&&value.status==="active"&&(!value.active_action||value.phase_feedback.binding.action_event_id!==value.active_action.event_id||value.phase_feedback.binding.operation_id!==value.active_action.operation_id))||
    new Set(value.consumed_phase_feedback??[]).size!==(value.consumed_phase_feedback??[]).length||
    (value.status !== "active" && (value.active_request || value.active_action || value.active_decision))
  ) context.addIssue({ code: "custom", message: "Invalid continuation cursor or counters" });
});
export const creationJournalHeadSchema = z.object({ schema_version: z.literal(1), task_session_id: taskSessionIdSchema, revision: integer.min(1), event_count: integer.min(1), continuation: creationContinuationSchema.optional() }).strict().refine((value) => value.revision === value.event_count);
export type CreationJournalEventV1 = z.infer<typeof creationJournalEventSchema>;
export type CreationContinuationV1 = z.infer<typeof creationContinuationSchema>;
export type CreationJournalHeadV1 = z.infer<typeof creationJournalHeadSchema>;
export interface CreationJournalPageQuery { readonly after_sequence?: number; readonly limit?: number }
export interface CreationJournalPage { readonly items: readonly CreationJournalEventV1[]; readonly next_cursor?: number }
export interface CreationJournalAppendResult { readonly appended: boolean; readonly event: CreationJournalEventV1; /** Head at this event's original commit. */ readonly head: CreationJournalHeadV1 }
export interface CreationJournalStore {
  readHead(taskSessionId: string): Promise<CreationJournalHeadV1 | undefined>;
  append(event: CreationJournalEventV1, expectedRevision: number | null): Promise<CreationJournalAppendResult>;
  page(taskSessionId: string, query?: CreationJournalPageQuery): Promise<CreationJournalPage>;
  /** Optional one-pass stream. Visitor is synchronous and observational; use collected results
   * only after fulfillment validates the complete committed head. Never dispatch in a visitor. */
  visit?(taskSessionId: string, visitor: (event: Readonly<CreationJournalEventV1>) => void): Promise<void>;
}
function requireTransition(condition: unknown): asserts condition { if (!condition) throw new CreationJournalError("journal_transition_invalid"); }
/** Pure admission. It owns no document, policy, review grant, or operation outcome. */
export function reduceCreationJournal(previous: CreationJournalHeadV1 | undefined, rawEvent: CreationJournalEventV1): CreationJournalHeadV1 {
  const event = creationJournalEventSchema.parse(rawEvent);
  const head = previous === undefined ? undefined : creationJournalHeadSchema.parse(previous);
  requireTransition(event.sequence === (head?.event_count ?? 0) && (!head || head.task_session_id === event.task_session_id));
  let continuation = head?.continuation;
  const p = event.payload;
  if (p.type === "continuation.start") {
    requireTransition(!continuation || (continuation.status !== "active" && !continuation.phase_feedback && continuation.continuation_id !== p.continuation_id));
    continuation = { continuation_id: p.continuation_id, model_call_limit: p.model_call_limit, tool_call_limit: p.tool_call_limit, model_calls: 0, tool_calls: 0, status: "active" };
  } else if ("continuation_id" in p) {
    requireTransition(continuation !== undefined);
    requireTransition(continuation.continuation_id === p.continuation_id && continuation.status === "active");
    const c = continuation;
    const idle = !c.active_request && !c.active_decision && !c.active_action;
    switch (p.type) {
      case "continuation.yield": case "continuation.finish": case "continuation.cancel":
        requireTransition(p.type === "continuation.cancel" || idle);
        delete c.active_request;
        delete c.active_decision;
        delete c.active_action;
        c.status = p.type === "continuation.yield" ? "yielded" : p.type === "continuation.finish" ? "finished" : "cancelled";
        break;
      case "phase.feedback.request": {
        const action=c.active_action;
        requireTransition(!c.phase_feedback&&!c.active_request&&action&&c.active_decision?.type==="command"&&action.event_id===p.binding.action_event_id&&action.operation_id===p.binding.operation_id&&event.stage==="rough_cut"&&event.document_revision===p.binding.work.revision&&p.binding.feedback.sequence<event.sequence&&!c.consumed_phase_feedback?.includes(p.binding.feedback.event_id)&&c.model_calls<c.model_call_limit);
        c.model_calls++;c.phase_feedback={request_event_id:event.event_id,binding:p.binding,status:"unknown"};break;
      }
      case "phase.feedback.decision": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.status==="unknown"&&!slot.decision&&event.document_revision===slot.binding.work.revision&&event.stage==="rough_cut");
        slot.decision={event_id:event.event_id,type:p.decision.type};slot.status="decided";break;
      }
      case "phase.feedback.application": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.status==="decided"&&slot.decision?.event_id===p.decision_event_id&&slot.decision.type!=="reply"&&!slot.application&&c.tool_calls<c.tool_call_limit&&event.document_revision===slot.binding.work.revision&&event.stage==="rough_cut");
        c.tool_calls++;slot.application={event_id:event.event_id,operation_id:p.operation_id};slot.status="applying";break;
      }
      case "phase.feedback.observation": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.application?.operation_id===p.operation_id&&["applying","unknown"].includes(slot.status));
        slot.status=p.status==="succeeded"?"applied":p.status;
        if(p.status==="succeeded"){slot.application.receipt_revision=p.receipt_revision!;slot.result_document_revision=event.document_revision;}
        if(p.status==="failed")slot.result_document_revision=event.document_revision;
        break;
      }
      case "phase.feedback.unknown": {
        const slot=c.phase_feedback;requireTransition(slot&&slot.request_event_id===p.request_event_id&&["unknown","applying"].includes(slot.status));slot.status="unknown";break;
      }
      case "phase.feedback.failure": {
        const slot=c.phase_feedback;requireTransition(slot&&slot.request_event_id===p.request_event_id&&!slot.application);
        c.consumed_phase_feedback=[...(c.consumed_phase_feedback??[]),slot.binding.feedback.event_id];delete c.phase_feedback;break;
      }
      case "phase.feedback.response": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.decision?.event_id===p.decision_event_id&&(slot.decision.type==="reply"&&slot.status==="decided"||["applied","failed"].includes(slot.status))&&event.document_revision===(slot.result_document_revision??slot.binding.work.revision));
        c.consumed_phase_feedback=[...(c.consumed_phase_feedback??[]),slot.binding.feedback.event_id];delete c.phase_feedback;break;
      }
      case "auxiliary.model.reserve": {
        const action=c.active_action;
        requireTransition(action !== undefined && c.active_decision?.type === "command" &&
          action.event_id === p.action_event_id && action.operation_id === p.operation_id &&
          action.document_revision === event.document_revision && action.stage === event.stage &&
          c.model_calls < c.model_call_limit);
        c.model_calls++;
        break;
      }
      case "model.request":
        requireTransition(idle && c.model_calls < c.model_call_limit);
        c.model_calls++;
        c.active_request = { event_id: event.event_id, status: "unknown", document_revision: event.document_revision, stage: event.stage };
        break;
      case "model.decision": case "model.failure": case "model.unknown": case "model.retry": {
        const request = c.active_request;
        requireTransition(request !== undefined && request.event_id === p.request_event_id);
        if (p.type === "model.decision") {
          requireTransition(event.document_revision === request.document_revision && event.stage === request.stage);
          c.active_decision = { event_id: event.event_id, action_status: "pending", type: p.decision.type, document_revision: event.document_revision, stage: event.stage };
        }
        if (p.type !== "model.unknown") delete c.active_request;
        break;
      }
      case "action.intent": {
        const decision = c.active_decision;
        requireTransition(
          !c.active_action && decision !== undefined && decision.event_id === p.decision_event_id &&
          decision.type !== "reply" && decision.action_status === "pending" &&
          c.tool_calls < c.tool_call_limit &&
          decision.document_revision === event.document_revision && decision.stage === event.stage,
        );
        c.tool_calls++;
        c.active_action = { event_id: event.event_id, operation_id: p.operation_id, decision_event_id: p.decision_event_id, document_revision: event.document_revision, stage: event.stage };
        break;
      }
      case "application.receipt": case "action.observation":
        requireTransition(c.active_action !== undefined && c.active_action.event_id === p.action_event_id && c.active_action.operation_id === p.operation_id);
        if (p.type === "action.observation" && (p.status === "succeeded" || p.status === "failed")) {
          requireTransition(c.active_decision !== undefined&&!c.phase_feedback);
          delete c.active_action;
          c.active_decision.action_status = "completed";
        }
        break;
      case "assistant.response":
        requireTransition(
          c.active_decision !== undefined && c.active_decision.event_id === p.decision_event_id &&
          (c.active_decision.type === "reply" || c.active_decision.action_status === "completed") &&
          !c.active_action,
        );
        delete c.active_decision;
        break;
    }
  }
  return creationJournalHeadSchema.parse({
    schema_version: 1, task_session_id: event.task_session_id,
    revision: (head?.revision ?? 0) + 1, event_count: event.sequence + 1,
    ...(continuation ? { continuation } : {}),
  });
}
