import { creationExecutionInterruptionSchema, creationModelRateLimitSchema, taskHistoryQuotesSchema } from "@onepix/domain";
import { creationContextCheckpointSchema } from "./creation-context.js";
import { contextMeasurementSchema } from "./context-budget.js";
import { creationOutputDiagnosticSchema, creationOutputRepairSchema } from "./creation-output-feedback.js";
import {creationExecutionTimePolicySchema,MAX_CREATION_DISPATCH_MS} from "./creation-local-tools.js";
import { phaseFeedbackPayloadSchemas,phaseFeedbackSlotSchema } from "./creation-phase-feedback.js";
import { creationAppliedResourceProofsSchema, creationResourceContextIssuesSchema } from "./creation-port.js";
import { creationAuxiliaryModelCallSchema } from "./creation-auxiliary-model.js";
import { resourceChangesPageSchema, artifactRefSchema, creationProcessSummarySchema, creationStageSchema, sha256Schema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { z } from "zod";
import { collaborationProgressSchema, taskMessageImagesSchema } from "@onepix/domain";
import { providerFailureCodeSchema, providerFailurePhaseSchema } from "@onepix/model-ports/provider-failure";
import { providerLocalConfigurationIssueSchema } from "@onepix/domain";
import {productionAssessmentSchema} from "@onepix/domain";
import { creationDecisionSchema, creationPlanningObservationSchema, creationPlanningPreflightSchema, MAX_SOURCE_BATCH_FILES } from "./creation.js";
import { workspaceCommandSchema } from "./workspace.js";
import { isSecretBearingString, preflightJsonValue, type JsonValue } from "./safety.js";

/** Leaves ample room for the guarded JSON record and its digest envelope. */
export const MAX_CREATION_JOURNAL_EVENT_BYTES = 1_000_000;
const integer = z.number().int().safe().nonnegative();
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const text = z.string().max(256 * 1024);
const run = { continuation_id: id };
const conversational = { ...run, conversation_id: id.optional() };
const sourceIndex = integer.max(MAX_SOURCE_BATCH_FILES * 3);
const sourceStep = z.object({ previous_decision_event_id:id, index:sourceIndex.min(1) }).strict();
const sourceAdoptInput = z.object({schema_version:z.literal(1),import_operation_id:sha256Schema}).strict();
const pausedModelLimit = creationModelRateLimitSchema.extend({outcome:z.literal("paused"),delay_ms:z.never().optional()});
const conversationBinding = z.object({collaboration_followup:z.literal(true).optional(),outer_action:z.object({event_id:id,operation_id:id,digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict().optional(),message_event_id:id,message_sequence:integer,message_digest:z.string().regex(/^[a-f0-9]{64}$/u),state_revision:integer,model_call_count:integer.optional(),tool_call_count:integer.optional(),work_digest:z.string().regex(/^[a-f0-9]{64}$/u),scope_digest:z.string().regex(/^[a-f0-9]{64}$/u),review_digest:z.string().regex(/^[a-f0-9]{64}$/u),policy_digest:z.string().regex(/^[a-f0-9]{64}$/u),model_digest:z.string().regex(/^[a-f0-9]{64}$/u),phase:z.enum(["working","awaiting_review","completed"])}).strict();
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
  z.object({type:z.literal("user.series_assessment"),target_digest:z.string().regex(/^[a-f0-9]{64}$/u),verdict:z.enum(["pass","fail"]),request:z.object({task_session_id:taskSessionIdSchema,operation_id:id,expected_revision:integer,document_revision:integer,report_id:id,subject_digest:z.string().regex(/^[a-f0-9]{64}$/u),verdict:z.enum(["pass","fail"])}).strict()}).strict(),
  z.object({type:z.literal("user.production_assessment"),assessment:productionAssessmentSchema,verdict:z.enum(["pass","fail"]),request:z.object({task_session_id:taskSessionIdSchema,operation_id:id,expected_revision:integer,document_revision:integer,report_id:id,subject_digest:z.string().regex(/^[a-f0-9]{64}$/u),verdict:z.enum(["pass","fail"])}).strict()}).strict(),
  ...phaseFeedbackPayloadSchemas,
  z.object({type:z.literal("conversation.start"),...run,conversation_id:id,binding:conversationBinding}).strict(),
  z.object({type:z.literal("conversation.finish"),...run,conversation_id:id,reason:text,resume_work:z.literal(true).optional(),superseded_by:z.object({event_id:id,sequence:integer}).strict().optional()}).strict(),
  z.object({ type: z.literal("user.message"), text, history_quotes: taskHistoryQuotesSchema.optional(), images: taskMessageImagesSchema.optional(), invalidated_review_id: id.optional() }).strict(),
  z.object({ type: z.literal("recovery.chat.message"), text: text.min(1), images: taskMessageImagesSchema.optional() }).strict(),
  z.object({ type: z.literal("recovery.chat.reply"), message_event_id: id, text: text.min(1) }).strict(),
  creationPlanningObservationSchema,
  creationPlanningPreflightSchema,
  z.object({
    type:z.literal("planning.retry"), operation_id:id, failure_event_id:id,
    request_digest:z.string().regex(/^[a-f0-9]{64}$/u), expected_revision:integer, metadata_revision:integer,
  }).strict(),
  // These control events are trusted host inputs, never CreationDecision variants.
  z.object({type:z.literal("direct.submission"),task_id:taskIdSchema,request_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  z.object({
    type:z.literal("local.production.resume.accepted"),operation_id:id,expected_revision:integer,
    task_id:taskIdSchema,pipeline_operation_id:id,admission_digest:z.string().regex(/^[a-f0-9]{64}$/u),
    request_digest:z.string().regex(/^[a-f0-9]{64}$/u),position_digest:z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict(),
  z.object({
    type: z.literal("continuation.start"), ...run, active_time_policy:creationExecutionTimePolicySchema.optional(),
    model_call_limit: integer.min(1).nullable(), tool_call_limit: integer.nullable(), quota_from_continuation_id:id.optional(),
  }).strict(),
  z.object({type:z.literal("continuation.resume"),...run,reason:text}).strict(),
  z.object({type:z.literal("source.batch.resume"), ...run, decision_event_id:id, request_event_id:id,
    request_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  z.object({type:z.literal("execution.time.reserve"),...conversational,call_event_id:id,kind:z.enum(["model","tool"]),reserved_ms:integer.min(1).max(MAX_CREATION_DISPATCH_MS)}).strict(),
  z.object({type:z.literal("execution.time.settle"),...conversational,call_event_id:id,elapsed_ms:integer.max(MAX_CREATION_DISPATCH_MS)}).strict(),
  z.object({type:z.literal("continuation.yield"), ...run, reason:text,
    interruption:creationExecutionInterruptionSchema.optional()}).strict()
    .refine(p => (p.reason === "execution_lease_lost") === (p.interruption !== undefined)),
  ...(["continuation.finish", "continuation.cancel"] as const).map(
    (type) => z.object({ type: z.literal(type), ...run, reason: text }).strict(),
  ),
  z.object({ type: z.literal("control.notice"), text, restart_recovery:z.literal(true).optional() }).strict(),
  z.object({ type:z.literal("context.compaction.request"), ...conversational, through_sequence:integer, history_digest:z.string().regex(/^[a-f0-9]{64}$/u), source_count:integer.min(1) }).strict(),
  z.object({ type:z.literal("context.compaction.completed"), ...conversational, request_event_id:id, checkpoint:creationContextCheckpointSchema }).strict(),
  z.object({ type:z.literal("context.compaction.failure"), ...conversational, request_event_id:id, unknown:z.boolean(), reason:z.enum(["request_failed","context_changed","cancelled","invalid_summary","budget_exhausted"]),
    rate_limit: pausedModelLimit.optional(),
    provider_code: providerFailureCodeSchema.optional(), provider_phase: providerFailurePhaseSchema.optional() }).strict(),
  z.object({ type: z.literal("model.request"), ...conversational, host_decision:z.literal(true).optional(), output_repair_for:id.optional(),context_measurement:contextMeasurementSchema.optional(),context_budget:creationProcessSummarySchema.shape.context_budget, resource_catalog: resourceChangesPageSchema, resource_context_issues: creationResourceContextIssuesSchema.default([]), applied_resources: creationAppliedResourceProofsSchema(32) }).strict(),
  z.object({ type:z.literal("auxiliary.model.reserve"), ...conversational, action_event_id:id, operation_id:id, call:creationAuxiliaryModelCallSchema }).strict(),
  z.object({
    type:z.literal("collaboration.progress"), ...conversational, action_event_id:id, operation_id:id,
    progress:collaborationProgressSchema.refine(p =>
      ![p.task, p.advice, p.skill, p.reply_to, ...p.tools, ...(p.sources ?? [])].some(value => value && isSecretBearingString(value)),
    "Unsafe collaboration text"),
  }).strict(),
  z.object({ type: z.literal("model.decision"), ...conversational, host_decision:z.literal(true).optional(),
    request_event_id: id, source_step:sourceStep.optional(), decision: creationDecisionSchema }).strict(),
  z.object({ type: z.literal("model.failure"), ...conversational, request_event_id: id, message: text,
    rate_limit: pausedModelLimit.optional(),
    provider_phase: providerFailurePhaseSchema.optional(),
    configuration_issue: providerLocalConfigurationIssueSchema.optional(),
    output_validation: creationOutputDiagnosticSchema.optional(),
    context_retry_stop: z.enum(["provider_context_limit", "model_request_failed"]).optional(),
  }).strict(),
  z.object({ type: z.literal("model.unknown"), ...conversational, request_event_id: id, message: text }).strict(),
  z.object({ type: z.literal("model.retry"), ...conversational, request_event_id: id, reason: text, output_repair: creationOutputRepairSchema.optional(),
    rate_limit: creationModelRateLimitSchema.extend({outcome:z.literal("retrying"),delay_ms:z.number().int().positive().max(120_000),retry_at:z.iso.datetime()}).optional(),
  }).strict(),
  z.object({ type: z.literal("action.intent"), ...conversational, decision_event_id: id, operation_id: id }).strict(),
  z.object({ type: z.literal("action.observation"), ...conversational, action_event_id: id, operation_id: id, status: z.enum(["running", "unknown", "succeeded", "failed"]), output: json }).strict(),
  z.object({ type: z.literal("action.reconciliation"), ...run, action_event_id: id, decision_event_id: id, operation_id: id, status: z.enum(["succeeded", "failed"]), output: json }).strict(),
  z.object({ type: z.literal("application.receipt"), ...conversational, action_event_id: id, operation_id: id, receipt_revision: integer }).strict(),
  z.object({
    type: z.literal("assistant.response"), ...conversational, decision_event_id: id, text,
    // The host resolves and verifies these; persistence never grants artifact access.
    verified_previews: z.array(artifactRefSchema).max(32),
  }).strict(),
]);
const eventObject = z.object({
  schema_version: z.literal(2), task_session_id: taskSessionIdSchema,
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
  source_batch:z.object({
    request_event_id:id, index:sourceIndex, count:integer.min(1).max(MAX_SOURCE_BATCH_FILES),
    succeeded:z.literal(true).optional(),
  }).strict().optional(),
  ...eventBinding,
}).strict().superRefine(({source_batch:batch, type, action_status}, context) => {
  if (batch && (batch.index > batch.count * 3 || type !== (batch.index === batch.count * 3 ? "revise_document" : "command") ||
      batch.succeeded && action_status !== "completed"))
    context.addIssue({code:"custom",path:["source_batch"],message:"Invalid source preparation cursor"});
});
const conversationCursor = z.object({
  active_compaction:z.object({event_id:id,through_sequence:integer,history_digest:z.string().regex(/^[a-f0-9]{64}$/u),source_count:integer.min(1),...eventBinding}).strict().optional(),
  conversation_id:id,binding:conversationBinding,revision_receipt:integer.optional(),
  response:z.object({event_id:id,decision_event_id:id,type:z.enum(["reply","command","revise_document","submit_review"])}).strict().optional(),
  active_request:z.object({event_id:id,status:z.literal("unknown"),...eventBinding}).strict().optional(),
  active_decision:decisionRef.optional(),
  active_action:z.object({event_id:id,operation_id:id,decision_event_id:id,...eventBinding}).strict().optional(),
}).strict();
export const creationContinuationSchema = z.object({
  unknown_compaction:z.object({event_id:id,through_sequence:integer,history_digest:z.string().regex(/^[a-f0-9]{64}$/u),source_count:integer.min(1),...eventBinding}).strict().optional(),
  active_compaction:z.object({event_id:id,through_sequence:integer,history_digest:z.string().regex(/^[a-f0-9]{64}$/u),source_count:integer.min(1),...eventBinding}).strict().optional(),
  conversation:conversationCursor.optional(),
  execution_time:z.object({policy:creationExecutionTimePolicySchema,charged_ms:integer,reservations:z.array(z.object({call_event_id:id,kind:z.enum(["model","tool"]),reserved_ms:integer.min(1),reserved_at:z.string().datetime(),elapsed_ms:integer.optional(),retained:z.literal(true).optional()}).strict())}).strict().optional(),
  consumed_conversations:z.array(id).max(1000).default([]),
  continuation_id: id, model_call_limit: integer.min(1).nullable(), tool_call_limit: integer.nullable(), model_calls: integer, tool_calls: integer,
  status: z.enum(["active", "yielded", "finished", "cancelled"]),
  phase_feedback:phaseFeedbackSlotSchema.optional(),
  consumed_phase_feedback:z.array(id).max(1000).optional(),
  active_request: z.object({ event_id: id, status: z.literal("unknown"), document_revision: integer, stage: creationStageSchema }).strict().optional(),
  active_decision: decisionRef.optional(),
  active_action: z.object({ event_id: id, operation_id: id, decision_event_id: id, document_revision: integer, stage: creationStageSchema }).strict().optional(),
}).strict().superRefine((value, context) => {
  const time=value.execution_time;
  if(time&&(time.policy.max_active_ms!==null&&time.charged_ms>time.policy.max_active_ms||time.charged_ms!==time.reservations.reduce((sum,item)=>sum+(item.elapsed_ms??item.reserved_ms),0)||new Set(time.reservations.map(item=>item.call_event_id)).size!==time.reservations.length||time.reservations.some(item=>item.reserved_ms>time.policy.max_dispatch_ms||(item.elapsed_ms??0)>item.reserved_ms)))context.addIssue({code:"custom",message:"Invalid active-time accounting"});
  if (
    value.model_call_limit !== null && value.model_calls > value.model_call_limit || value.tool_call_limit !== null && value.tool_calls > value.tool_call_limit ||
    (value.active_request && value.active_decision) || (value.active_compaction && (value.active_request || value.active_decision || value.active_action || value.conversation || value.phase_feedback)) ||
    (value.conversation && (value.active_request || value.phase_feedback || (value.conversation.active_request && value.conversation.active_decision) || (value.conversation.active_compaction && (value.conversation.active_request || value.conversation.active_decision || value.conversation.active_action)) || (value.conversation.active_action && !value.conversation.active_decision))) ||
    new Set(value.consumed_conversations).size !== value.consumed_conversations.length ||
    (value.active_action && !value.active_decision) || value.conversation?.active_decision?.source_batch ||
    (value.phase_feedback&&value.status==="active"&&(!value.active_action||value.phase_feedback.binding.action_event_id!==value.active_action.event_id||value.phase_feedback.binding.operation_id!==value.active_action.operation_id))||
    new Set(value.consumed_phase_feedback??[]).size!==(value.consumed_phase_feedback??[]).length||
    (value.status !== "active" && !(value.status==="cancelled"&&value.conversation) && (value.active_request || value.active_action || value.active_decision || value.active_compaction))
  ) context.addIssue({ code: "custom", message: "Invalid continuation cursor or counters" });
});
export const creationJournalHeadSchema = z.object({ schema_version: z.literal(2), task_session_id: taskSessionIdSchema, revision: integer.min(1), event_count: integer.min(1), continuation: creationContinuationSchema.optional() }).strict().refine((value) => value.revision === value.event_count);
export type CreationJournalEventV2 = z.infer<typeof creationJournalEventSchema>;
export type CreationContinuationV1 = z.infer<typeof creationContinuationSchema>;
/** A stopped idle maintenance lane has no dispatched outcome left to reconcile. */
export function settledCancelledCreationConversation(cursor:CreationContinuationV1|undefined):boolean {
  const lane=cursor?.conversation;
  return cursor?.status==="cancelled"&&lane!==undefined&&!cursor.active_request&&!cursor.active_decision&&!cursor.active_action&&!cursor.active_compaction&&!cursor.unknown_compaction&&!cursor.phase_feedback&&
    !lane.active_request&&!lane.active_decision&&!lane.active_action&&!lane.active_compaction;
}
export type CreationJournalHeadV2 = z.infer<typeof creationJournalHeadSchema>;
export const creationActivityTurnSchema = z.object({
  id, status: z.enum(["active", "yielded", "finished", "failed", "cancelled"]), revision: integer.min(1),
}).strict();
const failedTurnReasons = new Set([
  "failed", "model_request_failed", "context_limit", "provider_context_limit", "context_compaction_failed",
  "context_compaction_unknown", "recovery_exhausted", "recovery_not_allowed", "repeated_success_no_progress",
]);
/** Observational only. A settled turn keeps the revision of its lifecycle event across later messages. */
export function creationActivityTurn(head: CreationJournalHeadV2, event?: CreationJournalEventV2): z.infer<typeof creationActivityTurnSchema> | undefined {
  const cursor = head.continuation;
  if (!cursor) return undefined;
  if (cursor.status !== "cancelled" && (cursor.conversation || cursor.status === "active" && !cursor.consumed_conversations.length)) {
    return {id: cursor.conversation?.conversation_id ?? cursor.continuation_id, status: "active", revision: head.revision};
  }
  if (!event) return undefined;
  const p = event.payload;
  if (!("continuation_id" in p) || p.continuation_id !== cursor.continuation_id) return undefined;
  const revision = event.sequence + 1;
  if (p.type === "conversation.finish" && cursor.status !== "cancelled") {
    if (p.resume_work) return {id: p.continuation_id, status: "active", revision};
    if (p.reason === "reply" || p.reason === "document_revised") return {id: p.conversation_id, status: "yielded", revision};
    if (failedTurnReasons.has(p.reason)) return {id: p.conversation_id, status: "failed", revision};
    return {id: p.conversation_id, status: "cancelled", revision};
  }
  if (p.type === "continuation.resume" || p.type === "continuation.start") {
    return {id: p.continuation_id, status: "active", revision};
  }
  if (p.type === "continuation.finish" || p.type === "continuation.yield" || p.type === "continuation.cancel") {
    const status = cursor.status !== "cancelled" && failedTurnReasons.has(p.reason) ? "failed" : cursor.status;
    return {id: p.continuation_id, status, revision};
  }
  return undefined;
}
export interface CreationJournalPageQuery { readonly after_sequence?: number; readonly limit?: number }
export interface CreationJournalPage { readonly items: readonly CreationJournalEventV2[]; readonly next_cursor?: number }
export interface CreationJournalAppendResult { readonly appended: boolean; readonly event: CreationJournalEventV2; /** Head at this event's original commit. */ readonly head: CreationJournalHeadV2 }
export interface CreationJournalStore {
  /** One verified committed prefix and its matching head. Never authorize a later commit with an old snapshot. */
  snapshot?(taskSessionId: string, limit?: { readonly maxEvents: number; readonly error: string }): Promise<{ readonly head: CreationJournalHeadV2 | undefined; readonly events: readonly CreationJournalEventV2[] }>;
  readHead(taskSessionId: string): Promise<CreationJournalHeadV2 | undefined>;
  append(event: CreationJournalEventV2, expectedRevision: number | null): Promise<CreationJournalAppendResult>;
  page(taskSessionId: string, query?: CreationJournalPageQuery): Promise<CreationJournalPage>;
  /** Optional one-pass stream. Visitor is synchronous and observational; use collected results
   * only after fulfillment validates the complete committed head. Never dispatch in a visitor. */
  visit?(taskSessionId: string, visitor: (event: Readonly<CreationJournalEventV2>) => void): Promise<void>;
}
function requireTransition(condition: unknown): asserts condition { if (!condition) throw new CreationJournalError("journal_transition_invalid"); }
/** Pure admission. It owns no document, policy, review grant, or operation outcome. */
export function reduceCreationJournal(previous: CreationJournalHeadV2 | undefined, rawEvent: CreationJournalEventV2): CreationJournalHeadV2 {
  const event = creationJournalEventSchema.parse(rawEvent);
  const head = previous === undefined ? undefined : creationJournalHeadSchema.parse(previous);
  requireTransition(event.sequence === (head?.event_count ?? 0) && (!head || head.task_session_id === event.task_session_id));
  let continuation = head?.continuation;
  const p = event.payload;
  if (p.type === "continuation.start") {
    requireTransition(!continuation || (continuation.status !== "active" && !continuation.phase_feedback && !continuation.conversation && continuation.continuation_id !== p.continuation_id));
    if(p.quota_from_continuation_id!==undefined){
      // Only the host may authorize a successor. Carry the complete ledger, including
      // spent calls, across an idle pause or an interrupted legacy run.
      requireTransition(continuation!==undefined&&continuation.continuation_id===p.quota_from_continuation_id&&
        !continuation.active_request&&!continuation.active_decision&&!continuation.active_action&&!continuation.active_compaction&&!continuation.unknown_compaction&&
        continuation.model_call_limit===p.model_call_limit&&continuation.tool_call_limit===p.tool_call_limit&&
        (p.active_time_policy===undefined||p.active_time_policy.schema_version===continuation.execution_time?.policy.schema_version&&p.active_time_policy.max_active_ms===continuation.execution_time.policy.max_active_ms&&p.active_time_policy.max_dispatch_ms===continuation.execution_time.policy.max_dispatch_ms));
      continuation={...continuation,continuation_id:p.continuation_id,status:"active"};
    }else continuation = { continuation_id: p.continuation_id, model_call_limit: p.model_call_limit, tool_call_limit: p.tool_call_limit, model_calls: 0, tool_calls: 0, status: "active", consumed_conversations: [], ...(p.active_time_policy?{execution_time:{policy:p.active_time_policy,charged_ms:0,reservations:[]}}:{}) };
  } else if ("continuation_id" in p) {
    requireTransition(continuation !== undefined);
    requireTransition(continuation.continuation_id === p.continuation_id && (continuation.status === "active" || p.type === "action.reconciliation" || p.type === "continuation.cancel" || p.type === "continuation.resume" || p.type === "conversation.start" || "conversation_id" in p && p.conversation_id !== undefined));
    const c = continuation;
    const nested = "conversation_id" in p && p.conversation_id !== undefined;
    if(nested && p.type !== "conversation.start") requireTransition(c.conversation?.conversation_id === p.conversation_id);
    const lane = nested && p.type !== "conversation.start" ? c.conversation! : c;
    const followup = nested && c.conversation?.binding.collaboration_followup === true;
    const idle = !lane.active_request && !lane.active_decision && !lane.active_action && !lane.active_compaction;
    switch (p.type) {
      case "action.reconciliation":
        // The journal store verifies original action/decision/operation references.
        // Cancellation and conservative reservations remain exactly as committed.
        requireTransition(c.status === "cancelled" && !c.conversation && !c.phase_feedback);
        break;
      case "source.batch.resume":
        requireTransition(!c.conversation && !c.phase_feedback && c.active_decision?.event_id === p.decision_event_id &&
          c.active_decision.source_batch?.request_event_id === p.request_event_id &&
          c.active_decision.document_revision === event.document_revision && c.active_decision.stage === event.stage);
        break;
      case "continuation.resume":
        requireTransition(c.status==="yielded"&&idle&&!c.conversation&&!c.phase_feedback);c.status="active";break;
      case "execution.time.reserve": {
        const time=c.execution_time;requireTransition(time&&c.status!=="cancelled"&&!time.reservations.some(item=>item.call_event_id===p.call_event_id));
        requireTransition((p.kind==="model"?lane.active_request?.event_id??lane.active_compaction?.event_id??(!nested?c.phase_feedback?.request_event_id:undefined):!nested&&c.phase_feedback?c.phase_feedback.application?.event_id:lane.active_action?.event_id)===p.call_event_id&&p.reserved_ms<=time.policy.max_dispatch_ms&&(time.policy.max_active_ms===null||time.charged_ms+p.reserved_ms<=time.policy.max_active_ms));
        time.charged_ms+=p.reserved_ms;time.reservations.push({call_event_id:p.call_event_id,kind:p.kind,reserved_ms:p.reserved_ms,reserved_at:event.timestamp});break;
      }
      case "execution.time.settle": {
        const time=c.execution_time,reservation=time?.reservations.find(item=>item.call_event_id===p.call_event_id);
        requireTransition(time&&reservation&&reservation.elapsed_ms===undefined&&!reservation.retained&&p.elapsed_ms<=reservation.reserved_ms&&(reservation.kind==="model"?lane.active_request?.event_id??lane.active_compaction?.event_id??(!nested?c.phase_feedback?.request_event_id:undefined):!nested&&c.phase_feedback?c.phase_feedback.application?.event_id:lane.active_action?.event_id)===p.call_event_id);
        time.charged_ms-=reservation.reserved_ms-p.elapsed_ms;reservation.elapsed_ms=p.elapsed_ms;break;
      }
      case "conversation.start":
        requireTransition(!c.conversation && !c.phase_feedback && !c.active_request && (!c.active_decision || c.active_action) && !c.consumed_conversations.includes(p.binding.message_event_id) && p.binding.message_sequence < event.sequence);
        requireTransition(c.active_action ? p.binding.outer_action?.event_id===c.active_action.event_id&&p.binding.outer_action.operation_id===c.active_action.operation_id : p.binding.outer_action===undefined);
        c.conversation={conversation_id:p.conversation_id,binding:p.binding}; break;
      case "conversation.finish": {
        const superseded=p.reason==="context_changed"&&p.superseded_by!==undefined&&c.conversation&&p.superseded_by.sequence>c.conversation.binding.message_sequence&&p.superseded_by.sequence<event.sequence&&!p.resume_work;
        const cancelled=p.reason==="cancelled"&&!p.superseded_by&&!p.resume_work&&settledCancelledCreationConversation(c);
        requireTransition(idle && c.conversation && (cancelled || superseded || c.conversation.response && (["reply","revise_document"].includes(c.conversation.response.type)||["recovery_exhausted","recovery_not_allowed"].includes(p.reason)||c.conversation.response.type==="command"&&p.reason==="repeated_success_no_progress")));
        if(p.reason==="repeated_success_no_progress")requireTransition(!p.resume_work);
        if(p.superseded_by)requireTransition(superseded);
        if(p.resume_work){requireTransition(c.conversation.binding.phase==="awaiting_review"&&c.conversation.revision_receipt!==undefined&&!c.active_action&&!c.active_decision&&!c.active_request);c.status="active";}
        c.consumed_conversations.push(c.conversation.binding.message_event_id);delete c.conversation;break;
      }
      case "continuation.yield": case "continuation.finish": case "continuation.cancel":
        if(p.type==="continuation.cancel" && c.conversation){
          c.status="cancelled";
          // A completed nested action can be cancelled before its reply is
          // emitted. Pending/unknown actions keep their original ownership.
          const conversation=c.conversation;
          if(!conversation.active_action&&!conversation.active_request&&!conversation.active_compaction&&conversation.active_decision?.action_status==="completed")delete conversation.active_decision;
          break;
        }
        requireTransition(!c.conversation && (p.type === "continuation.cancel" || idle));
        delete c.active_request;
        delete c.active_compaction;
        delete c.active_decision;
        delete c.active_action;
        c.status = p.type === "continuation.yield" ? "yielded" : p.type === "continuation.finish" ? "finished" : "cancelled";
        break;
      case "phase.feedback.request": {
        const action=c.active_action;
        requireTransition(!c.phase_feedback&&!c.active_request&&action&&c.active_decision?.type==="command"&&action.event_id===p.binding.action_event_id&&action.operation_id===p.binding.operation_id&&event.stage==="rough_cut"&&event.document_revision===p.binding.work.revision&&p.binding.feedback.sequence<event.sequence&&!c.consumed_phase_feedback?.includes(p.binding.feedback.event_id)&&(p.adopted_decision_event_id!==undefined||(c.model_call_limit===null||c.model_calls<c.model_call_limit)));
        if(p.adopted_decision_event_id!==undefined){
          const nested=c.conversation;
          requireTransition(nested&&nested.conversation_id===p.adopted_conversation_id&&nested.active_decision?.event_id===p.adopted_decision_event_id&&["revise_document","submit_review"].includes(nested.active_decision.type)&&!nested.active_action&&!nested.active_request&&nested.binding.message_event_id===p.binding.feedback.event_id&&nested.binding.work_digest===p.binding.work.digest&&nested.binding.model_digest===p.binding.model_digest);
          c.consumed_conversations.push(nested.binding.message_event_id);delete c.conversation;
        }else{requireTransition(!c.conversation&&p.adopted_conversation_id===undefined);c.model_calls++;}
        c.phase_feedback={request_event_id:event.event_id,binding:p.binding,status:"unknown"};break;
      }
      case "phase.feedback.decision": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.status==="unknown"&&!slot.decision&&event.document_revision===slot.binding.work.revision&&event.stage==="rough_cut");
        slot.decision={event_id:event.event_id,type:p.decision.type};slot.status="decided";break;
      }
      case "phase.feedback.application": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.status==="decided"&&slot.decision?.event_id===p.decision_event_id&&slot.decision.type!=="reply"&&!slot.application&&(c.tool_call_limit===null||c.tool_calls<c.tool_call_limit)&&event.document_revision===slot.binding.work.revision&&event.stage==="rough_cut");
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
        const slot=c.phase_feedback;requireTransition(slot&&slot.request_event_id===p.request_event_id&&["unknown","applying"].includes(slot.status));slot.status="unknown";const reservation=c.execution_time?.reservations.find(item=>item.call_event_id===(slot.application?.event_id??slot.request_event_id));if(reservation)reservation.retained=true;break;
      }
      case "phase.feedback.failure": {
        const slot=c.phase_feedback;requireTransition(slot&&slot.request_event_id===p.request_event_id&&!slot.application);
        if(p.decision_event_id!==undefined){requireTransition(slot.status==="decided"&&slot.decision?.event_id===p.decision_event_id&&slot.decision.type!=="reply"&&event.document_revision===slot.binding.work.revision&&event.stage==="rough_cut");slot.status="failed";slot.result_document_revision=event.document_revision;break;}
        c.consumed_phase_feedback=[...(c.consumed_phase_feedback??[]),slot.binding.feedback.event_id];delete c.phase_feedback;break;
      }
      case "phase.feedback.response": {
        const slot=c.phase_feedback;
        requireTransition(slot&&slot.request_event_id===p.request_event_id&&slot.decision?.event_id===p.decision_event_id&&(slot.decision.type==="reply"&&slot.status==="decided"||["applied","failed"].includes(slot.status))&&event.document_revision===(slot.result_document_revision??slot.binding.work.revision));
        c.consumed_phase_feedback=[...(c.consumed_phase_feedback??[]),slot.binding.feedback.event_id];delete c.phase_feedback;break;
      }
      case "collaboration.progress":
      case "auxiliary.model.reserve": {
        const action=lane.active_action;
        requireTransition((!c.conversation||nested)&&action !== undefined && lane.active_decision?.type === "command" &&
          action.event_id === p.action_event_id && action.operation_id === p.operation_id &&
          action.document_revision === event.document_revision && action.stage === event.stage);
        // Progress describes an existing command. Its dispatch budget belongs
        // exclusively to the reservation. The store verifies the original delegation.
        if (p.type === "collaboration.progress") break;
        requireTransition(c.model_call_limit === null || c.model_calls < c.model_call_limit);
        c.model_calls++;
        break;
      }
      case "context.compaction.request":
        requireTransition(idle && (!c.conversation || nested) && p.through_sequence < event.sequence && (c.model_call_limit===null || c.model_calls<c.model_call_limit));
        c.model_calls++;lane.active_compaction={event_id:event.event_id,through_sequence:p.through_sequence,history_digest:p.history_digest,source_count:p.source_count,...{document_revision:event.document_revision,stage:event.stage}};break;
      case "context.compaction.completed": {
        const slot=lane.active_compaction;
        requireTransition(slot&&slot.event_id===p.request_event_id&&slot.through_sequence===p.checkpoint.through_sequence&&slot.history_digest===p.checkpoint.history_digest&&slot.source_count===p.checkpoint.source_count&&slot.document_revision===event.document_revision&&slot.stage===event.stage);
        delete lane.active_compaction;break;
      }
      case "context.compaction.failure": {
        requireTransition(lane.active_compaction?.event_id===p.request_event_id);
        if (p.rate_limit) requireTransition(!p.unknown && p.reason==="request_failed" && p.provider_code==="RATE_LIMITED");
        const reservation=c.execution_time?.reservations.find(item=>item.call_event_id===p.request_event_id);if(p.unknown&&reservation)reservation.retained=true;
        // Settling the active cursor is not proof of a received model result.
        // Keep the original source-bound uncertainty until a fresh continuation.
        if(p.unknown)c.unknown_compaction=lane.active_compaction;
        delete lane.active_compaction;
        if(p.unknown&&nested){
          // Compaction requires an idle nested lane. Retire this failed read-only
          // conversation without inventing a reply or releasing outer actions.
          c.consumed_conversations.push(c.conversation!.binding.message_event_id);
          delete c.conversation;
        }
        break;
      }
      case "model.request":
        requireTransition(idle && (!c.conversation || nested) && !!p.host_decision === followup &&
          (followup || c.model_call_limit === null || c.model_calls < c.model_call_limit));
        if (!followup) c.model_calls++;
        if(nested)delete c.conversation!.response;
        lane.active_request = { event_id: event.event_id, status: "unknown", document_revision: event.document_revision, stage: event.stage };
        break;
      case "model.decision": {
        let batch: z.infer<typeof decisionRef>["source_batch"];
        const decision = p.decision;
        if (p.source_step) {
          // Only an immediately preceding successful batch action can replace
          // the active decision. No model request or delegated authority is created.
          const prior = c.active_decision, cursor = prior?.source_batch;
          const { index, previous_decision_event_id } = p.source_step;
          requireTransition(!nested && !p.host_decision && !c.conversation && !c.phase_feedback &&
            !c.active_request && !c.active_action && prior?.type === "command" && prior.action_status === "completed" &&
            prior.event_id === previous_decision_event_id && prior.event_id !== event.event_id &&
            prior.document_revision === event.document_revision && prior.stage === event.stage &&
            cursor?.succeeded && cursor.request_event_id === p.request_event_id && index === cursor.index + 1);
          if (index === cursor.count * 3) {
            requireTransition(decision.type === "revise_document" && !decision.execution_mode &&
              decision.document.revision === event.document_revision + 1);
          } else {
            requireTransition(decision.type === "command" && !decision.source_batch && !decision.skill_trial &&
              decision.tool.version === "1.0.0");
            if (index % 3 === 2) {
              requireTransition(decision.tool.id === "creation.source.adopt" && sourceAdoptInput.safeParse(decision.input).success);
            } else {
              const operation = index % 3 === 0 ? "stat" : "import";
              const input = workspaceCommandSchema.safeParse(decision.input);
              requireTransition(decision.tool.id === `workspace.${operation}` && input.success && input.data.operation === operation);
            }
          }
          batch = {request_event_id:p.request_event_id,index,count:cursor.count};
        } else {
          const request = lane.active_request;
          requireTransition(request !== undefined && request.event_id === p.request_event_id &&
            event.document_revision === request.document_revision && event.stage === request.stage);
          requireTransition(!!p.host_decision === followup);
          if (followup) requireTransition(
            decision.type==="reply" && decision.planning_intent!=="ready" ||
            decision.type==="command" && decision.tool.id==="creation.review.delegate",
          );
          if (decision.type === "command" && decision.source_batch) {
            requireTransition(!nested && !p.host_decision && !c.conversation);
            batch = {request_event_id:p.request_event_id,index:0,count:decision.source_batch.files.length};
          }
          delete lane.active_request;
        }
        lane.active_decision = {event_id:event.event_id,action_status:"pending",type:decision.type,
          document_revision:event.document_revision,stage:event.stage,...(batch ? {source_batch:batch} : {})};
        break;
      }
      case "model.failure": case "model.unknown": case "model.retry": {
        const request = lane.active_request;
        requireTransition(request !== undefined && request.event_id === p.request_event_id);
        if (p.type === "model.retry" && p.rate_limit) {
          const wait = p.rate_limit;
          requireTransition(p.reason === "Retry explicit temporary model rejection: RATE_LIMITED" && !p.output_repair &&
            event.document_revision === request.document_revision && event.stage === request.stage &&
            wait.reason !== "quota" && wait.delay_ms >= Math.max(wait.retry_after_ms ?? 0, wait.reset_after_ms ?? 0));
        }
        if (p.type === "model.failure" && p.rate_limit) {
          requireTransition(p.message === "Model request failed: RATE_LIMITED" && !p.configuration_issue && !p.output_validation);
        }
        if (p.type === "model.retry" && p.output_repair) requireTransition(p.output_repair.feedback.failed_request_event_id === request.event_id && event.document_revision === request.document_revision && event.stage === request.stage);
        if(p.type==="model.unknown"){const reservation=c.execution_time?.reservations.find(item=>item.call_event_id===p.request_event_id);if(reservation)reservation.retained=true;}
        if (p.type !== "model.unknown") delete lane.active_request;
        break;
      }
      case "action.intent": {
        const decision = lane.active_decision;
        requireTransition(
          !lane.active_action && decision !== undefined && decision.event_id === p.decision_event_id &&
          decision.type !== "reply" && decision.action_status === "pending" &&
          (c.tool_call_limit === null || c.tool_calls < c.tool_call_limit) &&
          decision.document_revision === event.document_revision && decision.stage === event.stage,
        );
        c.tool_calls++;
        lane.active_action = { event_id: event.event_id, operation_id: p.operation_id, decision_event_id: p.decision_event_id, document_revision: event.document_revision, stage: event.stage };
        break;
      }
      case "application.receipt": case "action.observation":
        if(p.type==="application.receipt"&&nested&&lane.active_decision?.type==="revise_document")c.conversation!.revision_receipt=p.receipt_revision;
        requireTransition(lane.active_action !== undefined && lane.active_action.event_id === p.action_event_id && lane.active_action.operation_id === p.operation_id);
        if (lane.active_decision?.source_batch) requireTransition(lane.active_action.document_revision === event.document_revision &&
          lane.active_action.stage === event.stage && lane.active_action.decision_event_id === lane.active_decision.event_id);
        if(p.type==="action.observation"&&["unknown","running"].includes(p.status)){const reservation=c.execution_time?.reservations.find(item=>item.call_event_id===p.action_event_id);if(reservation)reservation.retained=true;}
        if (p.type === "action.observation" && (p.status === "succeeded" || p.status === "failed")) {
          requireTransition(lane.active_decision !== undefined&&!c.phase_feedback&&(!c.conversation||nested));
          delete lane.active_action;
          lane.active_decision.action_status = "completed";
          if (lane.active_decision.source_batch && p.status === "succeeded") lane.active_decision.source_batch.succeeded = true;
        }
        break;
      case "assistant.response":
        requireTransition(
          lane.active_decision !== undefined && lane.active_decision.event_id === p.decision_event_id &&
          (lane.active_decision.type === "reply" || lane.active_decision.action_status === "completed") &&
          !lane.active_action,
        );
        if(nested)c.conversation!.response={event_id:event.event_id,decision_event_id:p.decision_event_id,type:lane.active_decision!.type};
        delete lane.active_decision;
        break;
    }
  }
  return creationJournalHeadSchema.parse({
    schema_version: 2, task_session_id: event.task_session_id,
    revision: (head?.revision ?? 0) + 1, event_count: event.sequence + 1,
    ...(continuation ? { continuation } : {}),
  });
}
