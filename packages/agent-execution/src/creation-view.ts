import {originalProcessAction,summarizeCreationProcess} from "./creation-process-summary.js";
import {
  creationCurrentWorkViewSchema,
  creationJournalCardPageSchema,
  creationJournalEventSchema,
  creationJournalHeadSchema,
  creationReviewArtifactPageCursorSchema,
  creationViewPageCursorSchema,
  CREATION_VIEW_PAGE_SIZE,
  type CreationCurrentWorkViewV2,
  type CreationJournalCardPageV2,
  type CreationJournalCardV1,
  type CreationJournalEventV2,
  type CreationJournalHeadV2,
  type CreationJournalPage,
  type CreationReviewArtifactPageCursorV2,
  type CreationViewPageCursorV2,
} from "@onepix/agent-contracts";
import { canonicalCreationValue, creationStateSchema, type CreationStateV2 } from "@onepix/application";
import {
  type ArtifactRef,
  type CreationEdit,
  type CreationStage,
} from "@onepix/domain";

type CreationMode = "direct" | "plan_review" | "interactive";

export interface CreationCurrentWorkProjectionOptions {
  readonly verified_quality?:NonNullable<Awaited<ReturnType<import("@onepix/application").CreationQualityService["current"]>>>;
  readonly verified_phase_preview?: ArtifactRef;
  readonly artifact_preview_cursor?: CreationViewPageCursorV2;
  readonly confirmation_cursor?: CreationViewPageCursorV2;
  readonly journal_head?: CreationJournalHeadV2;
  readonly superseded_failed_image_operations?: ReadonlySet<string>;
  readonly review_artifact_cursors?: readonly CreationReviewArtifactPageCursorV2[];
  readonly requested_mode?: CreationMode;
}

function cursorStart(
  cursor: CreationViewPageCursorV2 | undefined,
  state: CreationStateV2,
  total: number,
): number {
  if (cursor === undefined) return 0;
  if (
    cursor.task_session_id !== state.session.task_session_id ||
    cursor.aggregate_revision !== state.revision ||
    cursor.document_revision !== state.document.revision
  ) {
    throw new TypeError("Creation view cursor revision mismatch");
  }
  if (cursor.next_index > total) {
    throw new TypeError("Creation view cursor points outside the source list");
  }
  return cursor.next_index;
}

function pageCursor(state: CreationStateV2, nextIndex: number): CreationViewPageCursorV2 {
  return {
    aggregate_revision: state.revision,
    document_revision: state.document.revision,
    next_index: nextIndex,
    schema_version: 2,
    task_session_id: state.session.task_session_id,
  };
}

function pageItems<Item>(
  items: readonly Item[],
  start: number,
  makeCursor: (nextIndex: number) => CreationViewPageCursorV2,
) {
  const page = items.slice(start, start + CREATION_VIEW_PAGE_SIZE);
  const nextIndex = start + page.length;
  return {
    items: page,
    ...(nextIndex < items.length ? { next_cursor: makeCursor(nextIndex) } : {}),
    offset: start,
    total_count: items.length,
  };
}

function reviewArtifactPage(
  state: CreationStateV2,
  reviewId: string,
  artifacts: readonly { readonly id: string; readonly revision: number }[],
  rawCursor: CreationReviewArtifactPageCursorV2 | undefined,
) {
  const cursor = rawCursor === undefined
    ? undefined
    : creationReviewArtifactPageCursorSchema.parse(rawCursor);
  if (cursor && cursor.review_id !== reviewId) {
    throw new TypeError("Creation view cursor review mismatch");
  }
  const start = cursorStart(cursor, state, artifacts.length);
  return pageItems(artifacts, start, (nextIndex) => ({
    ...pageCursor(state, nextIndex),
    review_id: reviewId,
  }));
}

function recoverableStatus(
  state: CreationStateV2,
  head: CreationJournalHeadV2 | undefined,
  supersededImageOperations: ReadonlySet<string> | undefined,
): CreationCurrentWorkViewV2["recoverable_status"] {
  if (state.operations.some((operation) => operation.status === "unknown" ||
      !(operation.status === "failed" && supersededImageOperations?.has(operation.id)) &&
      operation.provider_calls?.some(call => call.status === "unknown" ||
        call.status === "dispatched" && ["failed", "cancelled", "succeeded"].includes(operation.status)))) {
    return { code: "execution_result_unknown", label: "Execution result unknown" };
  }
  if (head?.continuation?.active_request?.status === "unknown" ||
      head?.continuation?.phase_feedback?.status === "unknown" ||
      head?.continuation?.active_compaction ||
      head?.continuation?.unknown_compaction ||
      head?.continuation?.conversation?.active_compaction ||
      head?.continuation?.conversation?.active_request?.status === "unknown") {
    return { code: "model_result_unknown", label: "Model result unknown" };
  }
  if (state.session.pending_review) {
    return { code: "awaiting_stage_review", label: "Stage review required" };
  }
  if (
    state.session.execution_policy.mode === "plan_review" &&
    state.session.execution_policy.approved_plan_revision === null
  ) {
    return { code: "awaiting_plan_approval", label: "Plan approval required" };
  }
  if (state.session.phase === "completed") {
    return { code: "completed", label: "Creation completed" };
  }
  if (head?.continuation?.status === "active") {
    return { code: "working", label: "Creation in progress" };
  }
  return { code: "ready_to_continue", label: "Ready to continue" };
}

export function projectCreationCurrentWork(
  rawState: CreationStateV2,
  options: CreationCurrentWorkProjectionOptions = {},
): CreationCurrentWorkViewV2 {
  const state = creationStateSchema.parse(rawState);
  const head = options.journal_head === undefined
    ? undefined
    : creationJournalHeadSchema.parse(options.journal_head);
  if (head && head.task_session_id !== state.session.task_session_id) {
    throw new TypeError("Creation journal ownership mismatch");
  }
  const phase=state.production_phase,phasePreview=options.verified_phase_preview;
  if(phasePreview&&(!phase||canonicalCreationValue(phasePreview)!==canonicalCreationValue(phase.preview)||phase.review.document_revision!==state.document.revision))throw Error("phase_preview_projection_mismatch");
  const quality=options.verified_quality;
  if(quality&&(!state.current_quality||canonicalCreationValue(quality.publication)!==canonicalCreationValue(state.current_quality)||quality.report.id!==quality.publication.report_id||quality.report.task_session_id!==state.session.task_session_id||quality.report.work.id!==state.document.id||!quality.report.artifacts.some(ref=>canonicalCreationValue(ref)===canonicalCreationValue(quality.publication.output))))throw Error("quality_view_publication_mismatch");
  const policy = state.session.execution_policy;
  const pending = state.session.pending_review;
  const mediaArtifacts = state.document.artifacts.flatMap((artifact) =>
    artifact.kind === "text" ? [] : [{
      artifact: { id: artifact.id, revision: artifact.revision },
      preview: artifact.content,
    }]);
  const artifactPreviewStart = cursorStart(
    options.artifact_preview_cursor === undefined
      ? undefined
      : creationViewPageCursorSchema.parse(options.artifact_preview_cursor),
    state,
    mediaArtifacts.length,
  );
  const confirmationStart = cursorStart(
    options.confirmation_cursor === undefined
      ? undefined
      : creationViewPageCursorSchema.parse(options.confirmation_cursor),
    state,
    state.session.confirmations.length,
  );
  const reviewCursors = new Map<string, CreationReviewArtifactPageCursorV2>();
  for (const rawCursor of options.review_artifact_cursors ?? []) {
    const cursor = creationReviewArtifactPageCursorSchema.parse(rawCursor);
    if (reviewCursors.has(cursor.review_id)) {
      throw new TypeError("Duplicate creation view review cursor");
    }
    reviewCursors.set(cursor.review_id, cursor);
  }
  if (reviewCursors.size > CREATION_VIEW_PAGE_SIZE + 1) {
    throw new TypeError("Too many creation view review cursors");
  }
  const usedReviewCursors = new Set<string>();
  const projectReviewArtifacts = (
    reviewId: string,
    artifacts: readonly { readonly id: string; readonly revision: number }[],
  ) => {
    const cursor = reviewCursors.get(reviewId);
    if (cursor) usedReviewCursors.add(reviewId);
    return reviewArtifactPage(state, reviewId, artifacts, cursor);
  };
  const confirmationSlice = state.session.confirmations.slice(
    confirmationStart,
    confirmationStart + CREATION_VIEW_PAGE_SIZE,
  );
  const confirmations = confirmationSlice.map((confirmation) => ({
    artifacts: projectReviewArtifacts(confirmation.id, confirmation.artifacts),
    confirmed_at: confirmation.confirmed_at,
    document_revision: confirmation.document_revision,
    id: confirmation.id,
    stage: confirmation.stage,
  }));
  const pendingReview = pending ? {
    artifacts: projectReviewArtifacts(pending.id, pending.artifacts),
    document_revision: pending.document_revision,
    id: pending.id,
    stage: pending.stage,
  } : undefined;
  if ([...reviewCursors.keys()].some((id) => !usedReviewCursors.has(id))) {
    throw new TypeError("Creation view cursor does not match a projected review");
  }
  const continuation=head?.continuation,time=continuation?.execution_time;
  const idle = !state.operations.some(operation => ["prepared", "dispatched", "running", "unknown"].includes(operation.status));
  return creationCurrentWorkViewSchema.parse({
    ...(continuation?{orchestration_budget:{remaining_model_calls:continuation.model_call_limit===null?null:continuation.model_call_limit-continuation.model_calls,remaining_tool_calls:continuation.tool_call_limit===null?null:continuation.tool_call_limit-continuation.tool_calls,...(time&&time.policy.max_active_ms!==null?{remaining_active_ms:time.policy.max_active_ms-time.charged_ms}:{})}}:{}),
    aggregate_revision: state.revision,
    ...(quality?{quality_report:{status:quality.status,report:quality.report}}:{}),
    ...(phasePreview&&phase?{phase_preview:{phase_id:phase.proof.phase_id,document_revision:state.document.revision,preview:phasePreview}}:{}),
    artifact_previews: pageItems(
      mediaArtifacts,
      artifactPreviewStart,
      (nextIndex) => pageCursor(state, nextIndex),
    ),
    ...(policy.mode === "interactive" && policy.auto_advance_through !== undefined
      ? { automatic_interval: policy.auto_advance_through }
      : {}),
    confirmations: {
      items: confirmations,
      ...(confirmationStart + confirmations.length < state.session.confirmations.length
        ? { next_cursor: pageCursor(state, confirmationStart + confirmations.length) }
        : {}),
      offset: confirmationStart,
      total_count: state.session.confirmations.length,
    },
    creation_id: state.document.id,
    current_mode: policy.mode,
    current_stage: state.session.current_stage,
    document_revision: state.document.revision,
    ...(state.initial_work_kinds?{initial_work_kinds:state.initial_work_kinds}:{}),
    ...(pendingReview ? { pending_review: pendingReview } : {}),
    phase: state.session.phase,
    recoverable_status: recoverableStatus(state, head, options.superseded_failed_image_operations),
    ...(options.requested_mode === undefined ? {} : {
      requested_mode: options.requested_mode,
    }),
    schema_version: 2,
    task_session_id: state.session.task_session_id,
    work_actions: {
      undo: idle && state.undo_stack.length > 0,
      redo: idle && state.redo_stack.length > 0,
      continue: state.session.phase === "working" &&
        (continuation !== undefined || state.operations.length > 0 || state.document.revision > 0),
    },
  });
}

export type CreationRequestPreconditionErrorCode =
  | "TASK_SESSION_MISMATCH"
  | "REVISION_CONFLICT"
  | "DOCUMENT_REVISION_CONFLICT"
  | "EDIT_REVISION_CONFLICT"
  | "REVIEW_CONFLICT";

export class CreationRequestPreconditionError extends Error {
  readonly code: CreationRequestPreconditionErrorCode;

  constructor(code: CreationRequestPreconditionErrorCode) {
    super(code);
    this.name = "CreationRequestPreconditionError";
    this.code = code;
  }
}

interface CreationRequestBase {
  readonly expected_revision: number;
  readonly operation_id: string;
  readonly schema_version: 1;
  readonly task_session_id: string;
}

export interface CreationDocumentRequestPreconditions extends CreationRequestBase {
  readonly document_revision: number;
}

export interface CreationPolicyRequestPreconditions extends CreationRequestBase {
  readonly requested_policy:
    | { readonly mode: "direct" }
    | { readonly mode: "plan_review" }
    | { readonly auto_advance_through?: CreationStage; readonly mode: "interactive" };
}

export interface CreationEditRequestPreconditions extends CreationDocumentRequestPreconditions {
  readonly edit: CreationEdit;
}

export interface CreationReviewRequestPreconditions extends CreationDocumentRequestPreconditions {
  readonly review_id: string;
  readonly stage: CreationStage;
}

function assertBase(state: CreationStateV2, request: CreationRequestBase): void {
  if (request.task_session_id !== state.session.task_session_id) {
    throw new CreationRequestPreconditionError("TASK_SESSION_MISMATCH");
  }
  if (request.expected_revision !== state.revision) {
    throw new CreationRequestPreconditionError("REVISION_CONFLICT");
  }
}

export function assertCreationPolicyRequestPreconditions(
  rawState: CreationStateV2,
  request: CreationPolicyRequestPreconditions,
): void {
  assertBase(creationStateSchema.parse(rawState), request);
}

export function assertCreationDocumentRequestPreconditions(
  rawState: CreationStateV2,
  request: CreationDocumentRequestPreconditions,
): void {
  const state = creationStateSchema.parse(rawState);
  assertBase(state, request);
  if (request.document_revision !== state.document.revision) {
    throw new CreationRequestPreconditionError("DOCUMENT_REVISION_CONFLICT");
  }
}

export function assertCreationEditRequestPreconditions(
  rawState: CreationStateV2,
  request: CreationEditRequestPreconditions,
): void {
  const state = creationStateSchema.parse(rawState);
  assertBase(state, request);
  if (request.document_revision !== state.document.revision) {
    throw new CreationRequestPreconditionError("DOCUMENT_REVISION_CONFLICT");
  }
  if (
    request.edit.expected_revision !== request.document_revision ||
    request.edit.expected_revision !== state.document.revision
  ) {
    throw new CreationRequestPreconditionError("EDIT_REVISION_CONFLICT");
  }
}

export function assertCreationReviewRequestPreconditions(
  rawState: CreationStateV2,
  request: CreationReviewRequestPreconditions,
): void {
  const state = creationStateSchema.parse(rawState);
  assertBase(state, request);
  if (request.document_revision !== state.document.revision) {
    throw new CreationRequestPreconditionError("DOCUMENT_REVISION_CONFLICT");
  }
  const review = state.session.pending_review;
  if (
    !review ||
    review.id !== request.review_id ||
    review.stage !== request.stage ||
    review.document_revision !== request.document_revision
  ) {
    throw new CreationRequestPreconditionError("REVIEW_CONFLICT");
  }
}

export interface CreationJournalProjectionOptions {
  /** Earlier original links needed when the visible page starts after an intent. */
  readonly related_events?: readonly Readonly<CreationJournalEventV2>[];
  readonly display_text?: (
    text: string,
    event: Readonly<CreationJournalEventV2>,
  ) => string | undefined;
}

type CreationJournalProcessCard = Extract<CreationJournalCardV1, { kind: "process" }>;

function processCard(
  event: CreationJournalEventV2,
  label: string,
  status: CreationJournalProcessCard["status"],
): CreationJournalProcessCard {
  return {
    document_revision: event.document_revision,
    event_id: event.event_id,
    kind: "process",
    label,
    sequence: event.sequence,
    stage: event.stage,
    status,
  };
}

function projectJournalEvent(
  event: CreationJournalEventV2,
  options: CreationJournalProjectionOptions,
): CreationJournalCardV1 | undefined {
  const payload = event.payload;
  if ((payload.type==="model.request" || payload.type==="model.decision") && payload.host_decision) return;
  const text = "text" in payload && typeof payload.text === "string"
    ? options.display_text?.(payload.text, event)
    : undefined;
  const binding = {
    document_revision: event.document_revision,
    event_id: event.event_id,
    sequence: event.sequence,
    stage: event.stage,
  };
  switch (payload.type) {
    case "user.message":
      return text === undefined ? undefined : {
        ...binding, kind: "message", role: "user", text,
      };
    case "control.notice":
      return text === undefined ? undefined : {
        ...binding, kind: "message", role: "system", text,
      };
    case "phase.feedback.response":
    case "assistant.response":
      if (payload.verified_previews.length > 0) {
        return {
          ...binding,
          kind: "artifact",
          previews: payload.verified_previews,
          ...(text === undefined ? {} : { text }),
        };
      }
      return text === undefined ? undefined : {
        ...binding, kind: "message", role: "assistant", text,
      };
    case "continuation.start":
    case "continuation.resume":
      return processCard(event, "Creation continued", "running");
    case "continuation.yield":
      if(payload.reason==="execution_lease_lost")return processCard(event,"Creation interrupted","yielded");
      if(payload.reason==="repeated_success_no_progress")return processCard(event,"Creation paused: repeated successful operations made no work progress","yielded");
      return processCard(event, payload.reason==="recovery_exhausted"?"Automatic recovery paused after no progress":payload.reason==="recovery_not_allowed"?"Creation paused: original operation requires attention":"Creation paused", "yielded");
    case "continuation.finish":
      return payload.reason === "failed"
        ? processCard(event, "Creation failed", "failed")
        : processCard(event, "Creation finished", "completed");
    case "continuation.cancel":
      if(payload.reason==="cancelled")return processCard(event,"Creation interrupted","yielded");
      return processCard(event, "Creation cancelled", "cancelled");
    case "phase.feedback.request":
    case "model.request":
      return processCard(event, "Model request started", "running");
    case "phase.feedback.failure":
    case "model.failure":
      return processCard(event, "Model request failed", "failed");
    case "phase.feedback.unknown":
    case "model.unknown":
      return processCard(event, "Model result unknown", "unknown");
    case "model.retry":
      return processCard(event, "Model request retried", "running");
    case "context.compaction.request":
      return processCard(event, "Context compaction started", "running");
    case "context.compaction.completed":
      return processCard(event, "Context compaction completed", "completed");
    case "context.compaction.failure":
      return processCard(event, "Context compaction failed", payload.unknown ? "unknown" :
        payload.reason === "cancelled" ? "cancelled" : "failed");
    case "model.decision":
      if (payload.decision.type !== "submit_review") return processCard(event, "Model response received", "completed");
      return {
        ...processCard(event, "Review submitted", "completed"),
        review: {
          document_revision: event.document_revision,
          stage: event.stage,
          status: "historical",
        },
      };
    case "action.intent":
      return processCard(event, "Action started", "running");
    case "collaboration.progress": {
      const {task, advice, sources, ...receipt} = payload.progress;
      const status = receipt.status === "queued" ? "running" :
        receipt.status === "succeeded" ? "completed" :
        receipt.status === "interrupted" ? "unknown" : receipt.status;
      const card = {...processCard(event, "Collaboration progress", status), action_event_id:payload.action_event_id};
      const display = options.display_text;
      const assignment = display?.(task,event);
      if (!display || !assignment) return card;
      const result = advice && display(advice,event);
      const references = sources?.map(source => display(source,event)).filter((text):text is string=>!!text);
      return {...card,collaboration:{...receipt, task:assignment,
        ...(result && {advice:result}), ...(references && {sources:references})}};
    }
    case "action.reconciliation":
    case "action.observation": {
      const output=payload.output;
      const rejected=output!==null&&typeof output==="object"&&!Array.isArray(output)&&output.applied===false&&output.rejection!==null&&typeof output.rejection==="object";
      const status=payload.status==="succeeded"&&rejected?"failed":payload.status;
      return processCard(
        event,
        status === "succeeded" ? "Action completed" :
          status === "failed" ? "Action failed" :
          status === "unknown" ? "Action result unknown" : "Action running",
        status === "succeeded" ? "completed" : status,
      );
    }
    case "application.receipt":
      return undefined;
  }
}

export function projectCreationJournalPage(
  taskSessionId: string,
  page: CreationJournalPage,
  options: CreationJournalProjectionOptions = {},
): CreationJournalCardPageV2 {
  if (page.items.length > 100) {
    throw new TypeError("Creation journal projection requires a bounded page");
  }
  if((options.related_events?.length??0)>128)throw new TypeError("Creation journal related events exceed boundary");
  const events = page.items.map((item) => creationJournalEventSchema.parse(item));
  const related=(options.related_events??[]).map(item=>creationJournalEventSchema.parse(item));
  if ([...events,...related].some((event) => event.task_session_id !== taskSessionId)) {
    throw new TypeError("Creation journal event ownership mismatch");
  }
  for (let index = 1; index < events.length; index += 1) {
    if (events[index]!.sequence <= events[index - 1]!.sequence) {
      throw new TypeError("Creation journal page sequence is not increasing");
    }
  }
  if (
    page.next_cursor !== undefined &&
    (!Number.isSafeInteger(page.next_cursor) || page.next_cursor < 0 ||
      page.next_cursor !== events.at(-1)?.sequence)
  ) {
    throw new TypeError("Creation journal continuation cursor is false");
  }
  const originals=new Map([...related,...events].map(event=>[event.event_id,event]));
  return creationJournalCardPageSchema.parse({
    items: events.flatMap((event) => {
      const card = projectJournalEvent(event, options);
      if(card===undefined)return [];
      const linked=card.kind==="process"?originalProcessAction(event,originals):undefined;
      if(event.payload.type==="action.reconciliation"&&!linked)return [];
      const summary=card.kind==="process"?summarizeCreationProcess(event,originals,card.status==="completed",linked):undefined;
      return [{...card,...(linked?{action_event_id:linked.action.event_id}:{}),...(summary?{summary}:{})}];
    }),
    ...(page.next_cursor === undefined ? {} : { next_cursor: page.next_cursor }),
    schema_version: 2,
    task_session_id: taskSessionId,
  });
}
