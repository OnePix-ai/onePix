import {creationCommonWorkSchema,creationProcessSummarySchema} from "@onepix/domain";
import {
  artifactRefSchema,creationQualityReportSchema,
  collaborationProgressSchema,
  creationArtifactRevisionRefSchema,
  creationStageSchema,
  taskSessionIdSchema,
} from "@onepix/domain";
import { z } from "zod";

const revisionSchema = z.number().int().safe().nonnegative();
const reviewIdentifierSchema = z.string().min(1).max(128)
  .regex(/^[a-zA-Z0-9_-]+$/u);
const eventIdentifierSchema = z.string().min(1).max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u);
const displayTextSchema = z.string().max(256 * 1024).superRefine((value, context) => {
  if (
    new TextEncoder().encode(value).byteLength > 256 * 1024 ||
    /[\u0000\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  ) {
    context.addIssue({ code: "custom", message: "Unsafe or oversized display text" });
  }
});

export const CREATION_VIEW_PAGE_SIZE = 64;

export const creationViewPageCursorSchema = z.object({
  aggregate_revision: revisionSchema,
  document_revision: revisionSchema,
  next_index: revisionSchema,
  schema_version: z.literal(2),
  task_session_id: taskSessionIdSchema,
}).strict();

export const creationReviewArtifactPageCursorSchema = creationViewPageCursorSchema.extend({
  review_id: reviewIdentifierSchema,
}).strict();

function boundedPageSchema<
  Item extends z.ZodType,
  Cursor extends z.ZodType<{ next_index: number }>,
>(
  item: Item,
  cursor: Cursor,
) {
  return z.object({
    items: z.array(item).max(CREATION_VIEW_PAGE_SIZE),
    next_cursor: cursor.optional(),
    offset: revisionSchema,
    total_count: revisionSchema,
  }).strict().superRefine((page, context) => {
    const nextIndex = page.offset + page.items.length;
    if (!Number.isSafeInteger(nextIndex) || nextIndex > page.total_count) {
      context.addIssue({ code: "custom", message: "Page exceeds its truthful total" });
    }
    if (page.next_cursor) {
      if (page.next_cursor.next_index !== nextIndex || nextIndex >= page.total_count) {
        context.addIssue({ code: "custom", message: "Page cursor must name the next remaining item" });
      }
    } else if (nextIndex < page.total_count) {
      context.addIssue({ code: "custom", message: "Incomplete page requires a continuation cursor" });
    }
  });
}

const reviewArtifactPageSchema = boundedPageSchema(
  creationArtifactRevisionRefSchema,
  creationReviewArtifactPageCursorSchema,
);

const exactReviewSchema = z.object({
  artifacts: reviewArtifactPageSchema,
  document_revision: revisionSchema,
  id: reviewIdentifierSchema,
  stage: creationStageSchema,
}).strict();

const creationConfirmationViewSchema = exactReviewSchema.extend({
  confirmed_at: z.iso.datetime({ offset: true }),
}).strict();

const creationArtifactPreviewSchema = z.object({
  artifact: creationArtifactRevisionRefSchema,
  preview: artifactRefSchema,
}).strict();

const creationArtifactPreviewPageSchema = boundedPageSchema(
  creationArtifactPreviewSchema,
  creationViewPageCursorSchema,
);

const creationConfirmationPageSchema = boundedPageSchema(
  creationConfirmationViewSchema,
  creationViewPageCursorSchema,
);

export const creationRecoverableStatusSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("ready_to_continue"), label: z.literal("Ready to continue") }).strict(),
  z.object({ code: z.literal("working"), label: z.literal("Creation in progress") }).strict(),
  z.object({ code: z.literal("awaiting_plan_approval"), label: z.literal("Plan approval required") }).strict(),
  z.object({ code: z.literal("awaiting_stage_review"), label: z.literal("Stage review required") }).strict(),
  z.object({ code: z.literal("execution_result_unknown"), label: z.literal("Execution result unknown") }).strict(),
  z.object({ code: z.literal("model_result_unknown"), label: z.literal("Model result unknown") }).strict(),
  z.object({ code: z.literal("completed"), label: z.literal("Creation completed") }).strict(),
]);

export const creationCurrentWorkViewSchema = z.object({
  orchestration_budget:z.object({remaining_model_calls:revisionSchema.nullable(),remaining_tool_calls:revisionSchema.nullable(),remaining_active_ms:revisionSchema.optional()}).strict().optional(),
  aggregate_revision: revisionSchema,
  artifact_previews: creationArtifactPreviewPageSchema,
  automatic_interval: creationStageSchema.optional(),
  confirmations: creationConfirmationPageSchema,
  creation_id: creationCommonWorkSchema.shape.id,
  current_mode: z.enum(["direct", "plan_review", "interactive"]),
  current_stage: creationStageSchema,
  document_revision: revisionSchema,
  initial_work_kinds:z.array(z.enum(["video","asset_preparation","series"])).min(1).max(3).optional(),
  pending_review: exactReviewSchema.optional(),
  phase: z.enum(["working", "awaiting_review", "completed"]),
  quality_report:z.object({status:z.enum(["current","stale"]),report:creationQualityReportSchema}).strict().optional(),
  phase_preview: z.object({phase_id:reviewIdentifierSchema,document_revision:revisionSchema,preview:artifactRefSchema.refine(ref=>ref.kind==="video")}).strict().optional(),
  recoverable_status: creationRecoverableStatusSchema,
  requested_mode: z.enum(["direct", "plan_review", "interactive"]).optional(),
  schema_version: z.literal(2),
  task_session_id: taskSessionIdSchema,
  work_actions: z.object({ undo: z.boolean(), redo: z.boolean(), continue: z.boolean() }).strict().optional(),
}).strict().superRefine((view, context) => {
  if ((view.phase === "awaiting_review") !== (view.pending_review !== undefined)) {
    context.addIssue({ code: "custom", message: "Review phase must match pending review" });
  }
  if (
    view.pending_review &&
    (view.pending_review.document_revision !== view.document_revision ||
      view.pending_review.stage !== view.current_stage)
  ) {
    context.addIssue({ code: "custom", message: "Pending review must match current work" });
  }
  if (view.current_mode !== "interactive" && view.automatic_interval !== undefined) {
    context.addIssue({ code: "custom", message: "Only interactive mode has an automatic interval" });
  }
  const previewKeys = view.artifact_previews.items.map(({ artifact }) =>
    JSON.stringify([artifact.id, artifact.revision]));
  if (new Set(previewKeys).size !== previewKeys.length) {
    context.addIssue({ code: "custom", message: "Artifact previews must be unique" });
  }
  const checkCursor = (
    cursor: z.infer<typeof creationViewPageCursorSchema> | undefined,
    label: string,
  ) => {
    if (cursor && (
      cursor.task_session_id !== view.task_session_id ||
      cursor.aggregate_revision !== view.aggregate_revision ||
      cursor.document_revision !== view.document_revision
    )) {
      context.addIssue({ code: "custom", message: `${label} cursor must bind current work` });
    }
  };
  checkCursor(view.artifact_previews.next_cursor, "Artifact preview");
  checkCursor(view.confirmations.next_cursor, "Confirmation");
  if (view.pending_review?.artifacts.next_cursor) {
    checkCursor(view.pending_review.artifacts.next_cursor, "Pending review artifact");
    if (view.pending_review.artifacts.next_cursor.review_id !== view.pending_review.id) {
      context.addIssue({ code: "custom", message: "Pending review artifact cursor must bind its review" });
    }
  }
  for (const confirmation of view.confirmations.items) {
    checkCursor(confirmation.artifacts.next_cursor, "Confirmation artifact");
    if (
      confirmation.artifacts.next_cursor &&
      confirmation.artifacts.next_cursor.review_id !== confirmation.id
    ) {
      context.addIssue({ code: "custom", message: "Confirmation artifact cursor must bind its review" });
    }
  }
});

const journalCardFields = {
  document_revision: revisionSchema,
  event_id: eventIdentifierSchema,
  sequence: revisionSchema,
  stage: creationStageSchema,
};

const creationJournalMessageCardSchema = z.object({
  ...journalCardFields,
  kind: z.literal("message"),
  role: z.enum(["user", "assistant", "system"]),
  text: displayTextSchema,
}).strict();

const creationJournalArtifactCardSchema = z.object({
  ...journalCardFields,
  kind: z.literal("artifact"),
  previews: z.array(artifactRefSchema).min(1).max(32),
  text: displayTextSchema.optional(),
}).strict();

const historicalReviewSchema = z.object({
  document_revision: revisionSchema,
  stage: creationStageSchema,
  status: z.literal("historical"),
}).strict();

const creationJournalProcessCardSchema = z.object({
  ...journalCardFields,
  kind: z.literal("process"),
  action_event_id: eventIdentifierSchema.optional(),
  summary:creationProcessSummarySchema.optional(),
  collaboration:collaborationProgressSchema.optional(),
  label: z.string().min(1).max(128),
  review: historicalReviewSchema.optional(),
  status: z.enum(["running", "completed", "failed", "unknown", "yielded", "cancelled"]),
}).strict();

export const creationJournalCardSchema = z.discriminatedUnion("kind", [
  creationJournalMessageCardSchema,
  creationJournalArtifactCardSchema,
  creationJournalProcessCardSchema,
]);

export const creationJournalCardPageSchema = z.object({
  items: z.array(creationJournalCardSchema).max(100),
  next_cursor: revisionSchema.optional(),
  schema_version: z.literal(2),
  task_session_id: taskSessionIdSchema,
}).strict();

export type CreationRecoverableStatusV1 = z.infer<typeof creationRecoverableStatusSchema>;
export type CreationViewPageCursorV2 = z.infer<typeof creationViewPageCursorSchema>;
export type CreationReviewArtifactPageCursorV2 = z.infer<
  typeof creationReviewArtifactPageCursorSchema
>;
export type CreationCurrentWorkViewV2 = z.infer<typeof creationCurrentWorkViewSchema>;
export type CreationJournalCardV1 = z.infer<typeof creationJournalCardSchema>;
export type CreationJournalCardPageV2 = z.infer<typeof creationJournalCardPageSchema>;
