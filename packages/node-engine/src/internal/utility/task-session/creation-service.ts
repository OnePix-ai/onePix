import { isolateCloudEdit, localEditCandidate } from "../provider/cloud-reconciliation.js";
import { setTaskArchive, settledForArchive } from "./archive.js";
import { readDraftHistory, readTaskHistory, resolveTaskHistoryReferences } from "./task-history.js";
import { resolveCreationFileContexts } from "./creation-file-references.js";
import { readCreationText, type ReadComparisonScreenplay } from "./creation-text-comparison.js";
import { approvedTaskId } from "./creation-plan-entry.js";
import { isStoppedCompositionRun } from "../composition/pipeline.js";
import { creationCompositionContextSchema } from "@onepix/pipelines/creation-composition";
import { recoverFinalizedComposition } from "./finalized-composition-recovery.js";
import {taskOwnershipScope} from "@onepix/domain";
import type {PlanningAdoptedImage} from "../assets/adopted-image-sources.js";
import {providerRequestTimeoutPolicy} from "@onepix/model-ports";
import {retainedPlanningFeedback,assertOriginalPlanningFeedback,retainPlanningFeedback,seriesPlanningRetryOperationId} from "./creation-planning-feedback.js";
import {cancelledAdmittedPipeline,cancelledLocalComposition,cancelledUnadmittedAssetAdoption,cancelledUnadmittedPipeline} from "./cancelled-pipeline-recovery.js";
import {DesktopCreationLiveStage,matchesRetainedAudioDelta} from "./creation-live-stage.js";
import {retainedFinalAudioBase} from "./creation-retained-final-audio.js";
import {failedCreationContinue} from "./creation-failed-continue.js";
import {confirmedCreationResume} from "./creation-confirmed-resume.js";
import {finishNativeCreationCompletion} from "./creation-native-completion.js";
import {lookupCancelledResearchAction} from "./cancelled-research-recovery.js";
import {creationAssetPolicy} from "./creation-asset-policy.js";
import {creationPlanningContext} from "./creation-planning-context.js";
import { creationContinuityReadiness } from "@onepix/domain";
import { CreationModelNotDispatchedError, checkCreationCommitAdmission } from "@onepix/application";
import type {NativeExecutionOwnership} from "../../../execution-ownership.js";
import {authenticateCreationPreparationOwner} from "../resources/creation-preparation-owner.js";
import {CreationResourcePreparationUnavailable} from "../resources/preparation-unavailable.js";
import {MAX_TOOL_CALLS,constraintsSchema,type AgentModelOverrides} from "@onepix/agent-contracts";
import {creationSourceViews} from "./creation-source-views.js";
import {resolveCreationWorkspaceArtifact,reconcilePublishedCreationSourceAdoption} from "./creation-source-adoption.js";
import {captureCreationAnalysisScope} from "./creation-analysis-authority.js";
import { ONE_CLICK_PROVIDER_CALL_LIMIT } from "./creation-one-click-budget.js";
import { currentCreationIntent, intentDigest, intentNotice } from "./creation-intent.js";
import { resolveActivatedCreationIntentFromEvents } from "../../creation-intent-authority.js";
import {canRetireStandaloneApproval} from "./creation-standalone-approval.js";
import { AgentStoreError, FileWorkspaceOwnerStore, FileCreationIntentStore, FileCreationModelPinStore, FileSeriesConversationQueue, type ProjectOutputIntentStore, type SeriesConversationQueueRecord } from "@onepix/persistence";
import { creationActivityTurn, creationIntentGrantSchema } from "@onepix/agent-contracts";
import {currentTaskComposition,isCollaborationAddress,isCreationResourceMaintenance} from "@onepix/domain";
import { creationStyleBindingsCoverIntent, creationStyleBindingsFromIntent, creationStyleBindings, rebindCreationStyles, retainedCreationStyleRoot, requireResolvedCreationSelections } from "./creation-resources.js";
import { creationAppliedResourceProof, currentCreationResourceChoices } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { canonicalCreationValue, episodeCutPreviews } from "@onepix/application";
import { canonicalJson, creationPlanningWorkSnapshot } from "@onepix/agent-planning";
import * as ipc from "@onepix/contracts";
import { artifactRefSchema, creationDocumentSchema, productionIdSchema, sameResourceScope, taskSessionSchema, type ArtifactRef, type TaskId, type TaskSessionId, type TaskSessionV1 } from "@onepix/domain";
import { batchCreateOutputSchema, seriesChildIdentity, type BatchCreateOutputV1, type CreationStateV2, type TaskSessionStore } from "@onepix/application";
import { projectCreationCurrentWork } from "@onepix/agent-execution";
import { creationAdmissionAuthorization, creationAdmissionIdentity, creationJournalEventSchema, type CreationJournalHeadV2, defaultCreationLocalToolPolicy, settledCancelledCreationConversation, type CreationAdmissionV2, type CreationContinuationV1, type CreationPlanningAttemptV2, type CreationPlanningBindingV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { PlanningGenerateOrigin } from "../resources/planning-guidance.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
import type { TaskSessionPlannerPort } from "./service.js";
import { CreationConversationReader, createConversationProjection, currentCreationPlanningReply } from "./creation-conversation.js";
import { seriesIterationPlanningFacts } from "../series/iteration-baseline.js";
import { GLOBAL_OUTPUT_PROJECT_ID } from "../project-output-publisher.js";
import { taskIdSchema } from "@onepix/domain";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Finish a fallback response before the desktop task-session request expires.
const RECOVERY_CHAT_TIMEOUT_MS = 120_000;
function creationPlanningPipeline(document: CreationStateV2["document"]) {
  if (document.work_kind === "asset_preparation") return "asset-preparation";
  if (document.work_kind === "series") return "series-production";
  return document.continuity?.requirements?.some(requirement => requirement.preparation) ? "short-drama" : "standard";
}
const completedPublication = (detail: ipc.TaskSessionDetailViewV1) => {
  const run = detail.runs.find(row => row.selected && row.status === "completed" && row.artifact_available);
  const document = detail.creation_document;
  if (!run || !document) return undefined;
  for (const artifact of document.artifacts) {
    const parsed = artifactRefSchema.safeParse(artifact.content);
    if (parsed.success && parsed.data.kind === "video" && parsed.data.task_id === run.task_id) {
      return { ref: parsed.data, key: hash({ work: document.id, revision: document.revision, output: parsed.data }) };
    }
  }
  return undefined;
};
const conflict = () => Object.assign(Error("task_session_conflict"), {
  code: "REVISION_CONFLICT"
});
const executionBusy = () => Object.assign(Error("execution_busy"), {code:"EXECUTION_BUSY"});
const isExecutionBusy = (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "EXECUTION_BUSY";
const creationExecutionEvent = (event:CreationJournalEventV2) =>
  event.payload.type!=="recovery.chat.message"&&event.payload.type!=="recovery.chat.reply";
type OriginalSeriesChild = {
  readonly proof: NonNullable<CreationAdmissionV2["series_parent"]>;
  readonly pipelineId: string;
};
type SeriesIterationFamily = { id: TaskSessionId; child?: OriginalSeriesChild; seriesId?: string };

function seriesIterationKey(id: TaskSessionId, nodeId?: string, seriesId?: string): TaskSessionId {
  const scope = nodeId ? ["series-episode-iteration", id, seriesId ?? null, nodeId] : ["series-iteration", id];
  return `task_session_${intentDigest(scope).slice(0, 26)}`;
}

function seriesFamilyIterationKey(family: SeriesIterationFamily): TaskSessionId {
  return seriesIterationKey(family.id, family.child?.proof.node_id, family.seriesId);
}

type TaskSessionSummary = NonNullable<ipc.TaskSessionSummaryViewV1["latest_episode"]>;
type AgentActivityBoundary = {turn: NonNullable<TaskSessionSummary["activity_turn"]>; timestamp?: string};

function projectActivityTurn(boundary: AgentActivityBoundary | undefined, terminalRunTime: string | undefined) {
  if (!boundary) return undefined;
  if (boundary.turn.status !== "active" && boundary.timestamp && terminalRunTime && Date.parse(terminalRunTime) > Date.parse(boundary.timestamp)) {
    return {...boundary.turn, superseded_by_run: true as const};
  }
  return boundary.turn;
}

function episodeKey(summary: TaskSessionSummary): string | undefined {
  const {parent_task_session_id, series_child, project_id} = summary;
  if (parent_task_session_id && project_id && series_child?.kind === "episode") {
    return JSON.stringify([project_id, parent_task_session_id, series_child.series_id, series_child.node_id]);
  }
  return undefined;
}

async function readSeriesEvidence<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    // Incompatible retained records cannot supply a display relationship.
    if ((error instanceof AgentStoreError && error.code === "record_quarantined") ||
        (error instanceof Error && ["admission_task_binding_incomplete", "creation_context_evidence_quarantined"].includes(error.message))) return undefined;
    throw error;
  }
}

function seriesRootInput(admission: CreationAdmissionV2 | undefined, taskId: TaskId, projectId: TaskSessionV1["project_id"]) {
  if (!admission || admission.task_id !== taskId || admission.project_id !== projectId || admission.scope !== "project" ||
      admission.series_parent || admission.batch_parent || admission.batch_budget_owner || admission.document.work_kind !== "series" ||
      "kind" in admission.request || admission.request.pipeline_id !== "series-production" ||
      admission.identity_digest !== intentDigest(creationAdmissionIdentity(admission))) return undefined;
  return admission.request.input;
}

function episodeSeriesId(input: NonNullable<ReturnType<typeof seriesRootInput>>, nodeId: string) {
  const seriesId = productionIdSchema.safeParse(input.series_id);
  const requested = input.requested_episode_ids;
  if (!seriesId.success || !Array.isArray(requested) || requested.length > 12) return undefined;
  // Native series preparation seals each episode node using its stable episode ID.
  return requested.some(id => productionIdSchema.safeParse(id).success &&
    nodeId === `episode_${intentDigest(id).slice(0, 40)}`) ? seriesId.data : undefined;
}
type CreationOperation = CreationStateV2["operations"][number];
const unresolvedProviderCall = (call: NonNullable<CreationOperation["provider_calls"]>[number]) =>
  call.status === "unknown" || call.status === "dispatched";

function supersededFailedImageOperations(state: CreationStateV2, isolated?:string): ReadonlySet<string> {
  const superseded = new Set<string>();
  if (isolated && state.operations.some(op => op.id===isolated && op.status==="failed" && op.capability==="image-to-video")) {
    superseded.add(isolated);
  }
  if (state.document.work_kind !== "video") return superseded;
  const adoptedFilmIndex = state.operations.findLastIndex(operation => {
    const { outcome, provider_receipt: taskId } = operation;
    if (operation.provider_id !== "desktop_pipeline" || operation.status !== "succeeded" || operation.cancel_requested_at ||
        !taskId || outcome?.status !== "succeeded" || outcome.provider_receipt !== taskId || outcome.stage_preview ||
        operation.provider_calls?.some(unresolvedProviderCall)) return false;
    const receiptId = `adopt_${hash(operation.id)}`;
    const adoption = state.receipts.find(receipt => receipt.operation_id === receiptId);
    return adoption?.phase === "completed" && adoption.current_stage === "final" &&
      adoption.document_revision > operation.document_revision && adoption.document_revision <= state.document.revision &&
      outcome.artifacts.some(ref => ref.kind === "video" && ref.task_id === taskId &&
        state.document.artifacts.some(artifact => artifact.kind === "video" && artifact.digest === ref.digest &&
          canonicalJson(artifact.content) === canonicalJson(ref)));
  });
  if (adoptedFilmIndex < 0) return superseded;
  const adoptedFilm = state.operations[adoptedFilmIndex]!;
  // The completed film owns the current work. Keep earlier calls in their own ledger for accounting and recovery.
  for (const operation of state.operations.slice(0, adoptedFilmIndex)) {
    const { outcome, provider_receipt: taskId, provider_calls: calls } = operation;
    if (operation.provider_id === "desktop_pipeline" && operation.status === "failed" && !operation.cancel_requested_at &&
        operation.dispatched_at && !operation.late_outcome && taskId && taskId !== adoptedFilm.provider_receipt &&
        operation.document_revision <= adoptedFilm.document_revision && outcome?.status === "failed" &&
        outcome.provider_receipt === taskId && outcome.error?.retryable === false && calls?.some(unresolvedProviderCall) &&
        calls.every(call => call.provider_task_id === taskId && (!unresolvedProviderCall(call) ||
          call.capability === "image" && !call.production_revision && !call.result_ref && call.actual_cost_microunits === undefined))) {
      superseded.add(operation.id);
    }
  }
  return superseded;
}

function requiresOperationReconciliation(state: CreationStateV2, superseded = supersededFailedImageOperations(state), verifiedOperationId?: string) {
  return state.operations.some(operation => {
    if (operation.id === verifiedOperationId) return false;
    const outcome = operation.late_outcome ?? operation.outcome;
    return ["prepared", "dispatched", "running", "unknown"].includes(operation.status) ||
      outcome?.status === "unknown" || outcome?.status === "running" ||
      operation.status === "cancelled" && operation.dispatched_at !== undefined &&
        !["succeeded", "failed", "cancelled"].includes(outcome?.status ?? "unknown") ||
      !superseded.has(operation.id) && operation.provider_calls?.some(unresolvedProviderCall);
  });
}
/** Both projections use current canonical execution state; list reads do not
 * need the conversation, resource evidence, or media to derive these fields. */
function projectTaskSessionPhase(metadata: TaskSessionV1, state: CreationStateV2 | undefined, latestRun: ipc.TaskSessionRunSummaryV1 | undefined, activeContinuation: boolean, showPlan: boolean, interruptedComposition?: string) {
  const manualRun = metadata.kind === "manual" ? latestRun : undefined;
  const batchRun = metadata.manual_draft?.kind === "batch" ? manualRun : undefined;
  // A newly accepted manual run can precede its journal operation. The previous
  // generation's terminal operation must not hide this run's cancel control.
  const active = activeContinuation || manualRun?.status === "running" ||
    manualRun?.status === "queued" && metadata.phase === "running" ||
    state?.operations.some(op => ["prepared", "dispatched", "running", "unknown"].includes(op.status) &&
      !(op.id === interruptedComposition && op.capability === "creation.compose" && op.provider_receipt === latestRun?.task_id));
  const terminal = state?.operations.at(-1)?.status;
  const terminalOutcome = terminal === "succeeded" ? "completed" as const : terminal === "failed" || terminal === "cancelled" ? terminal : undefined;
  const phase = active ? "running" as const : metadata.phase === "planning" || metadata.phase === "awaiting_approval" && showPlan ? metadata.phase : state?.session.phase === "completed" || terminalOutcome !== undefined || batchRun && ["completed", "cancelled", "failed"].includes(batchRun.status) ? "idle" as const : metadata.kind === "agent" ? "conversing" as const : "draft" as const;
  return { phase, terminalOutcome };
}
/** Original terminal observations resolve uncertainty, not the conservative time
 * charge. Old journals intentionally retain their exact reservation/head bytes. */
function originalTerminalActions(events: readonly CreationJournalEventV2[]): ReadonlySet<string> {
  const actions = new Map<string, CreationJournalEventV2>();
  const terminal = new Set<string>();
  for (const event of events) {
    const payload = event.payload;
    if (payload.type === "action.intent") actions.set(event.event_id, event);
    if ((payload.type !== "action.observation" && payload.type !== "action.reconciliation") || !["succeeded", "failed"].includes(payload.status)) continue;
    const action = actions.get(payload.action_event_id);
    if (action?.payload.type === "action.intent" && action.task_session_id === event.task_session_id &&
        action.sequence < event.sequence && action.payload.continuation_id === payload.continuation_id &&
        action.payload.operation_id === payload.operation_id && (payload.type!=="action.reconciliation"||payload.decision_event_id===action.payload.decision_event_id)) terminal.add(action.event_id);
  }
  return terminal;
}
export const requiresContinuationReconciliation = (cursor: CreationContinuationV1 | undefined, events: readonly CreationJournalEventV2[], verifiedActionId?: string) => {
  if (cursor?.active_action !== undefined || cursor?.phase_feedback !== undefined || cursor?.conversation !== undefined&&!settledCancelledCreationConversation(cursor)) return true;
  const terminal = originalTerminalActions(events);
  if (cursor?.execution_time?.reservations.some(reservation => reservation.kind === "tool" &&
      (reservation.retained || reservation.elapsed_ms === undefined) && reservation.call_event_id !== verifiedActionId && !terminal.has(reservation.call_event_id))) return true;
  // Cancellation clears the cursor before an action's original receipt may be
  // available. Exact journal evidence also covers owners without a time policy.
  return events.some(event => event.payload.type === "action.intent" && event.event_id !== verifiedActionId && !terminal.has(event.event_id));
};
type CancelledLocalComposition = NonNullable<Awaited<ReturnType<typeof cancelledLocalComposition>>>;
type RecoveryChat = {operationId:string; controller:AbortController};
type SeriesMessage =
  | { kind: "new_intent"; request: ipc.TaskSessionCreationNewIntentRequestV1 }
  | { kind: "send"; request: ipc.TaskSessionSendRequestV1 };
type QueuedSeriesMessage = SeriesConversationQueueRecord<SeriesMessage>;
type ExplicitProgress = {event_id:string;type:"user.message"|"control.notice";text:string};

/** A model change is authorized only by fresh feedback or Continue. An automatic
 * replay of an already admitted message stays on its original model. Old versions
 * wrote "cancelled" even when the execution lease failed before dispatch. Since
 * cancel clears the cursor, require a preceding idle start/resume as proof. */
function plannerHandoff(events: readonly CreationJournalEventV2[], cursor: CreationContinuationV1, grant: ExplicitProgress) {
  if (cursor.active_request || cursor.active_decision || cursor.active_action || cursor.active_compaction ||
      cursor.unknown_compaction || cursor.conversation || cursor.phase_feedback ||
      cursor.execution_time?.reservations.some(r => r.kind === "model" && (r.retained || r.elapsed_ms === undefined))) return;
  const tail = events.at(-1);
  if (!tail || tail.event_id !== grant.event_id || tail.payload.type !== grant.type || tail.payload.text !== grant.text ||
      (tail.payload.type === "control.notice" && (!tail.payload.restart_recovery || !grant.text.startsWith("Continue creation: ")))) return;
  const inRun = (event: CreationJournalEventV2) =>
    "continuation_id" in event.payload && event.payload.continuation_id === cursor.continuation_id;
  const stop = events.findLast(inRun);
  if (!stop || stop.sequence >= tail.sequence || stop.stage !== tail.stage || stop.document_revision !== tail.document_revision) return;
  if (cursor.status === "yielded" && stop.payload.type === "continuation.yield") return "compare";
  if (cursor.status !== "cancelled" || stop.payload.type !== "continuation.cancel" || stop.payload.reason !== "cancelled") return;
  const before = events[stop.sequence - 1];
  if (before && inRun(before) && (before.payload.type === "continuation.resume" || before.payload.type === "continuation.start")) return "interrupted";
}

function parseSeriesMessage(value: unknown): SeriesMessage {
  if (value === null || typeof value !== "object" || !("kind" in value) || !("request" in value)) throw Error("series_message_invalid");
  if (value.kind === "new_intent") return { kind: value.kind, request: ipc.taskSessionCreationNewIntentRequestSchema.parse(value.request) };
  if (value.kind === "send") {
    const request = ipc.taskSessionSendRequestSchema.parse(value.request);
    if (request.recovery_control || request.conversation_only) throw Error("series_message_invalid");
    return { kind: value.kind, request };
  }
  throw Error("series_message_invalid");
}

export interface CreationTaskSessionPlannerPort extends Omit<TaskSessionPlannerPort, "plan"> {
  plan(request: ipc.AgentPlanRequestHostV1, signal?: AbortSignal, origin?: PlanningGenerateOrigin): Promise<Awaited<ReturnType<TaskSessionPlannerPort["plan"]>>>;
  recoverGenerate(request: ipc.TaskSessionGenerateHostRequestV1, signal: AbortSignal | undefined, origin: PlanningGenerateOrigin): Promise<Awaited<ReturnType<TaskSessionPlannerPort["plan"]>>>;
}
export interface CreationTaskSessionServiceDependencies {
  projectExists?(id: string): Promise<boolean>;
  planningModelChanged?(input: {
    task_session_id: TaskSessionId;
    continuation_id: string;
    original_owner_digest: string;
    model_overrides?: AgentModelOverrides;
  }): Promise<boolean>;
  ownership?:Pick<NativeExecutionOwnership,"withSession"|"withSessionControl"|"withTaskControl"|"currentSignal"|"untilAccepted"|"joinSession">
    & Partial<Pick<NativeExecutionOwnership,"isTaskActive"|"holdsSession"|"retain">>;
  entry: DesktopCreationEntry;
  recoveryChat?: (state: CreationStateV2, metadata: TaskSessionV1, events: readonly CreationJournalEventV2[], message: CreationJournalEventV2, signal: AbortSignal) => Promise<string>;
  preview?: (id: TaskSessionId, artifact: import("@onepix/domain").ArtifactRef, documentRevision: number) => Promise<import("@onepix/domain").PreviewRef>;
  readComparisonScreenplay?: ReadComparisonScreenplay;
  canConditionImage?(input: import("../assets/adopted-sources.js").ConditioningImageInput, signal: AbortSignal): Promise<boolean>;
  adoptedImages?(id:TaskSessionId,documentRevision:number,signal:AbortSignal):Promise<PlanningAdoptedImage[]>;
  nativeTemplates?():Promise<readonly import("@onepix/domain").TemplateBundleRef[]>;
  metadata: TaskSessionStore;
  clock: {
    now(): Date;
  };
  planner: CreationTaskSessionPlannerPort;
  histories?: {
    delete(taskId: TaskId, signal: AbortSignal): Promise<void>;
  };
  outputIntents?: Pick<ProjectOutputIntentStore, "load">;
  batches?: { load(taskId: TaskId): Promise<BatchCreateOutputV1 | undefined> };
  seriesAdoption?: {
    request(request: Extract<ipc.TaskSessionCreationSeriesAdoptionRequestV1, {action: "request"}>, signal: AbortSignal): Promise<unknown>;
    confirm(request: Extract<ipc.TaskSessionCreationSeriesAdoptionRequestV1, {action: "confirm"}>, signal: AbortSignal): Promise<unknown>;
    acceptCurrentEpisode?(id: TaskSessionId, signal: AbortSignal): Promise<TaskSessionId | undefined>;
    read(id: TaskSessionId, signal: AbortSignal, assessment?: ipc.TaskSessionDetailViewV1["creation_assessment"]): Promise<ipc.TaskSessionDetailViewV1["series_episode_adoption"]>;
    protectDeletion(id: TaskSessionId, signal: AbortSignal): Promise<void>;
  };
}
/** Existing desktop task channels are projections and typed intents for the shared work owner. */
export class CreationTaskSessionService {
  readonly #listeners = new Set<(event: ipc.TaskSessionSubscriptionEventV1) => void>();
  #stopProgress: (() => void) | undefined;
  readonly #sequences = new Map<string, number>();
  readonly #publishedCompletions = new Map<string, string>();
  readonly #continuations = new Map<TaskSessionId, Promise<unknown>>();
  readonly #activeContinuations = new Set<TaskSessionId>();
  readonly #recoveryChats = new Map<TaskSessionId,RecoveryChat>();
  readonly #resuming = new Set<TaskSessionId>();
  readonly #localProductionResumes = new Set<TaskSessionId>();
  readonly #planningRuns = new Map<TaskSessionId,{operation_id:string;request:ipc.TaskSessionGenerateHostRequestV1;origin:PlanningGenerateOrigin;controller:AbortController;finished:ReturnType<typeof Promise.withResolvers<void>>}>();
  readonly #batchActivities = new Map<TaskId, ipc.BatchActivityV1>();
  readonly #automaticRecovery=new AbortController();
  readonly #seriesMessageDrains = new Map<TaskSessionId, { requested: boolean }>();
  readonly #finalizedRetryAfter = new Map<TaskId, number>();
  readonly #finalizedReplays = new Map<TaskId, Promise<boolean>>();
  readonly dependencies: CreationTaskSessionServiceDependencies;
  constructor(dependencies: CreationTaskSessionServiceDependencies) { this.dependencies = dependencies; }
  async initialize({ resumeSeriesMessages = true } = {}):Promise<void> {
    // Only explicit, durable queue submissions authorize startup execution.
    // The native iteration lease still guards against another host owning them.
    if (!resumeSeriesMessages || !this.dependencies.ownership) return;
    const discovery = this.seriesMessages().listPending().then(pending => {
      for (const familyId of new Set(pending.map(message => message.family_id))) this.resumeSeriesMessages(familyId);
    });
    this.dependencies.ownership.retain?.(discovery);
    void discovery.catch(() => undefined);
  }
  /** Stop new recovery attempts before shutdown starts joining accepted work. */
  stopAutomaticRecovery():void {this.#automaticRecovery.abort(Error("host_shutdown"));}
  subscribe(listener: (event: ipc.TaskSessionSubscriptionEventV1) => void) {
    this.#listeners.add(listener);
    if (!this.#stopProgress) {
      const projections = new Map<string,ReturnType<typeof createConversationProjection>>();
      this.#stopProgress = this.dependencies.entry.journal.subscribeCommitted?.(event => {
        const id = event.task_session_id, type = event.payload.type;
        // Keep tool arguments and model bodies inside the utility process.
        // Only committed public cards and published replies leave this process.
        if (!type.startsWith("model.") && !type.startsWith("action.") && !type.startsWith("execution.time.") &&
            !type.startsWith("phase.feedback.") && !type.startsWith("context.compaction.") &&
            !type.startsWith("continuation.") && type !== "assistant.response" && type !== "collaboration.progress") return;
        const project = projections.get(id) ?? createConversationProjection("live");
        projections.delete(id);
        if (type !== "continuation.finish" && type !== "continuation.cancel" && type !== "continuation.yield") {
          projections.set(id,project);
          if (projections.size > 64) projections.delete(projections.keys().next().value!);
        }
        const row = project(event,true);
        if (!row) return;
        const {payload}=row;
        if (payload.type !== "creation.stage" && payload.type !== "assistant.reply") return;
        // Planning authority, previews and real rolling summaries belong to
        // the full snapshot. Only display text can arrive between tool calls.
        const progress = payload.type === "assistant.reply" ? {...row,payload:{
          type:"assistant.reply",decision:"continue",message:payload.message,
          rolling_summary:payload.message,rolling_summary_revision:payload.rolling_summary_revision,
        }} : row;
        const sequence = (this.#sequences.get(id) ?? -1) + 1;
        const change = ipc.taskSessionSubscriptionEventSchema.parse({
          schema_version:1,task_session_id:id,timestamp:event.timestamp,sequence,progress,
        });
        this.#sequences.set(id,sequence);
        for (const observe of this.#listeners) {
          try { observe(change); } catch { /* A closed window cannot interrupt production. */ }
        }
      });
    }
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) {
        this.#stopProgress?.();
        this.#stopProgress = undefined;
      }
    };
  }
  private async storedSession(id: TaskSessionId) {
    const result = await this.dependencies.metadata.get(id);
    if (!result) throw Object.assign(Error("task_session_missing"), {
      code: "NOT_FOUND"
    });
    return result;
  }
  private async required(id: TaskSessionId) {
    return this.reviewableSession(await this.storedSession(id));
  }
  private async editable(id: TaskSessionId) {
    const session = await this.required(id);
    if (session.archived_at || (await this.readSeriesChildSummary(session)).archived_at) throw conflict();
    return session;
  }
  /** Older approvals eagerly linked the future run before validation. Only
   * project it away when its exact plan is still pending and no owner started. */
  private async reviewableSession(metadata: TaskSessionV1): Promise<TaskSessionV1> {
    const agentId = metadata.current_agent_session_id;
    if (!agentId || metadata.phase !== "awaiting_approval" && metadata.phase !== "running") return metadata;
    const {entry} = this.dependencies;
    const pending = metadata.phase === "awaiting_approval";
    const initial = pending ? await this.dependencies.planner.get(agentId) : undefined;
    const isStale = (review: typeof initial) => review?.status === "failed" && review.error?.code === "stale_context" && review.error.diagnostic?.stage === "plan_validation";
    if (pending && !isStale(initial)) return metadata;
    const bound = await entry.planning.getBinding(agentId);
    if (!bound || bound.attempt.task_session_id !== metadata.task_session_id) return metadata;
    const taskId = approvedTaskId(bound.bundle_digest), linked = metadata.run_task_ids.at(-1) === taskId;
    if (!pending && !linked) return metadata;
    const operationId = `plan_${hash(taskId).slice(0,40)}`;
    if (await entry.dependencies.tasks.loadRun(taskId) || await entry.admissions.get(operationId)) return metadata;
    const review = initial ?? await this.dependencies.planner.get(agentId);
    if (review?.agent_session_id !== agentId || review.status !== "awaiting_approval" && !isStale(review) ||
        review.plan?.bundle_digest !== bound.bundle_digest || review.plan.plan_id !== bound.plan_id || review.plan.context_digest !== bound.context_digest) return metadata;
    if (await entry.originalAdmission(taskId) || this.#batchActivities.has(taskId) || await this.dependencies.batches?.load(taskId)) return metadata;
    const state = await entry.sessions.get(metadata.task_session_id);
    if (state?.operations.some(op => op.id === operationId || op.outcome?.provider_receipt === taskId)) return metadata;
    const runs = linked ? metadata.run_task_ids.slice(0,-1) : metadata.run_task_ids;
    if (isStale(review)) return {...metadata,phase:"conversing",current_agent_session_id:undefined,run_task_ids:runs};
    return {...metadata,phase:"awaiting_approval",run_task_ids:runs};
  }
  private async requireCurrentCreationIntent(task: TaskSessionV1) {
    const authority = (await currentCreationIntent(this.dependencies.entry, task.task_session_id))?.grant ??
      await this.dependencies.entry.initializations.get(task.task_session_id);
    if (authority && intentDigest(task.agent_composition ?? null) !== intentDigest(authority.agent_composition ?? null)) {
      throw Error("creation_new_intent_required");
    }
  }
  private async events(id: TaskSessionId) {
    const events: CreationJournalEventV2[] = [];
    await this.dependencies.entry.journal.visit(id, event => {
      events.push(event);
    });
    return events;
  }
  private async save(current: TaskSessionV1, changes: Partial<TaskSessionV1>) {
    const next = taskSessionSchema.parse(Object.fromEntries(Object.entries({
      ...current,
      ...changes,
      revision: current.revision + 1,
      updated_at: this.dependencies.clock.now().toISOString()
    }).filter(([, value]) => value !== undefined)));
    if (!(await this.dependencies.metadata.save(next, current.revision))) throw conflict();
    return next;
  }
  private async publish(id: TaskSessionId, isCurrent?: () => boolean, options: { reconcile?: boolean; skipDeliveredCompletion?: boolean } = {}) {
    const recovery=this.dependencies.ownership?.currentSignal()?this.dependencies.entry.recoveryAdmission():undefined;
    const detail = await this.readDetail({
      schema_version: 1,
      task_session_id: id
    }, undefined, options.reconcile === false ? "snapshot" : "publish");
    await recovery?.verify();recovery?.signal.throwIfAborted();recovery?.assertActive?.();
    if (isCurrent && !isCurrent()) return detail;
    const completion = completedPublication(detail);
    if (options.skipDeliveredCompletion && completion && this.#publishedCompletions.get(id) === completion.key) return detail;
    const sequence = (this.#sequences.get(id) ?? -1) + 1;
    this.#sequences.set(id, sequence);
    const event = ipc.taskSessionSubscriptionEventSchema.parse({
      schema_version: 1,
      timestamp: this.dependencies.clock.now().toISOString(),
      task_session_id: id,
      sequence,
      detail
    });
    for (const listener of this.#listeners) listener(event);
    if (completion) this.#publishedCompletions.set(id, completion.key);
    return detail;
  }
  async createAgent(raw: ipc.TaskSessionCreateAgentRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSession(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.createAgentOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    })):this.createAgentOwned(raw,signal);
  }
  private async createAgentOwned(raw: ipc.TaskSessionCreateAgentRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request = ipc.taskSessionCreateAgentRequestSchema.parse(raw);
    if (request.history_references) {
      // Reject an invalid selection before allocating state. After initialization
      // the persisted caller becomes the only authority for the actual send.
      await resolveTaskHistoryReferences(this.taskHistorySource(), { project_id: request.project_id ?? null }, request.history_references, signal);
    }
    await this.create(request, "agent", signal);
    if (request.initial_message) {
      const quotes = request.history_references && await resolveTaskHistoryReferences(
        this.taskHistorySource(), request.task_session_id, request.history_references, signal,
      );
      await this.dependencies.entry.controller.send({
        task_session_id: request.task_session_id,
        event_id: request.idempotency_key,
        ...(quotes ? {history_quotes: quotes} : {}),
        text: request.initial_message
      });
      await this.acceptCreationProgress(request.task_session_id,accept);
      await this.run(request.task_session_id, request.idempotency_key, signal);
    }
    return this.publish(request.task_session_id);
  }
  async createManual(raw: ipc.TaskSessionCreateManualRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.createManualOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.createManualOwned(raw,signal);
  }
  private async createManualOwned(raw: ipc.TaskSessionCreateManualRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionCreateManualRequestSchema.parse(raw);
    await this.create(request, "manual", signal);
    return this.publish(request.task_session_id);
  }
  private async create(request: ipc.TaskSessionCreateAgentRequestV1 | ipc.TaskSessionCreateManualRequestV1, kind: "agent" | "manual", signal?: AbortSignal) {
    signal?.throwIfAborted();
    const now = this.dependencies.clock.now().toISOString();
    const metadata = taskSessionSchema.parse({
      schema_version: 1,
      task_session_id: request.task_session_id,
      kind,
      phase: "draft",
      revision: 0,
      created_at: now,
      updated_at: now,
      display_title: request.display_title,
      output_policy: request.output_policy,
      ...(request.project_id ? {
        project_id: request.project_id
      } : {}),
      agent_session_ids: [],
      run_task_ids: [],
      ...("draft" in request ? {
        manual_draft: request.draft
      } : {}),
      ...("agent_composition" in request ? {
        agent_composition: request.agent_composition
      } : {})
    });
    const original = await this.dependencies.entry.initializations.get(request.task_session_id);
    if (!original && (await this.dependencies.metadata.get(request.task_session_id))) throw Error("creation_initialization_identity_unavailable");
    const observedIntent=original?.resource_selection_intent??(!original?await this.dependencies.entry.dependencies.resources?.observe?.(metadata,signal):undefined);
    const resolved = original || observedIntent ? undefined : await this.dependencies.entry.dependencies.resources?.resolve(metadata, { initializing: true, stage: "brief", ...(signal ? { signal } : {}) });
    const resources = resolved?.pages ?? [];
    const authorizedPipelines=new Set(("creation_authorization" in request?request.creation_authorization?.capabilities:undefined)?.filter(capability=>capability!=="asset.analysis"));
    const workKind=kind==="agent"&&authorizedPipelines.size===1&&authorizedPipelines.has("asset-preparation")?"asset_preparation":
      kind==="agent"&&authorizedPipelines.size===1&&authorizedPipelines.has("series-production")?"series":"video";
    const document = original?.document ?? creationDocumentSchema.parse({
      schema_version: 2, work_kind: workKind,
      id: `work_${hash(request.task_session_id).slice(0, 26)}`,
      revision: 0,
      brief: {
        title: request.display_title,
        objective: "initial_message" in request ? request.initial_message ?? request.display_title : request.display_title,
        language: "zh-CN",
        ...(workKind==="video"?{output: {
          schema_version: 1,
          width: 1080,
          height: 1920,
          fps: {
            numerator: 30,
            denominator: 1
          },
          duration_frames: 1,
          duration_tolerance_frames: 0
        }}:{})
      },
      ...(workKind==="asset_preparation"?{packages:[]}:workKind==="series"?{series:{}}:{
      shots: [],
      timeline: {
        clips: []
      },
      audio_tracks: [],
      // These manual forms arrange independent scenes without a typed cast.
      // Retained initialization is immutable; Agent work must declare its own graph.
      ...(kind === "manual" && "draft" in request && ["script", "assets", "batch"].includes(request.draft.kind)
          ? { continuity: { schema_version: 1, requirements: [], visual_pins: [], voice_pins: [] } } : {}),
      }),
      artifacts: [],
      resource_bindings: creationStyleBindings(resources,resolved?.stylePins,resolved?.styleRoot),
      ...(resolved?.styleSelection?{style_selection:resolved.styleSelection}:{})
    });
    const requested = "creation_authorization" in request ? request.creation_authorization?.execution_policy : undefined;
    const execution_policy = requested?.mode === "interactive" ? {schema_version:1 as const,...requested} : requested?.mode === "direct" ? {schema_version:1 as const,mode:"direct" as const,submitted_input_revision:document.revision} : {schema_version:1 as const,mode:"plan_review" as const,approved_plan_revision:null};
    const analysisScope=original?.analysis_scope??await captureCreationAnalysisScope(this.dependencies.entry,{task_session_id:request.task_session_id,work_id:document.id,scope:request.project_id?{kind:"project",project_id:request.project_id}:{kind:"global"},authorization:"creation_authorization" in request?request.creation_authorization:undefined});
    await this.dependencies.entry.controller.create({
      ...(analysisScope?{analysis_scope:analysisScope}:{}),
      operation_id: request.idempotency_key,
      ...("creation_authorization" in request && request.creation_authorization ? { creation_authorization: request.creation_authorization } : {}),
      ...("research_authorization" in request && request.research_authorization ? { research_authorization: request.research_authorization } : {}),
      local_tool_policy: original ? original.local_tool_policy : creationAssetPolicy(defaultCreationLocalToolPolicy,"creation_authorization" in request?request.creation_authorization:undefined),
      task_session_id: request.task_session_id,
      kind,
      display_title: request.display_title,
      output_policy: request.output_policy,
      scope: request.project_id ? "project" : "global",
      ...(request.project_id ? {
        project_id: request.project_id
      } : {}),
      ...("draft" in request ? {
        manual_draft: request.draft
      } : {}),
      ...("agent_composition" in request ? {
        agent_composition: request.agent_composition
      } : {}),
      ...("initial_message" in request && request.initial_message ? {
        initial_message: request.initial_message
      } : {}),
      ...("history_references" in request && request.history_references ? {
        history_references_digest: intentDigest(request.history_references),
      } : {}),
      document,
      execution_policy,
      resource_catalog_revision: original?.resource_catalog_revision ?? 0,
      ...(observedIntent?{resource_selection_intent:observedIntent}:{}),
      resources: original?.resources ?? resources.map(creationAppliedResourceProof),
      models: original?.models ?? [],
      budget: original?.budget ?? ("creation_authorization" in request && request.creation_authorization ? { ...request.creation_authorization.budget, max_cost_microunits: request.creation_authorization.budget.cost_policy?.kind === "bounded" ? request.creation_authorization.budget.cost_policy.max_cost_microunits : 0 } : { max_calls: ONE_CLICK_PROVIDER_CALL_LIMIT, max_cost_microunits: 0, cost_policy:{kind:"unknown_allowed"} })
    });
    const existing = await this.dependencies.metadata.get(request.task_session_id);
    if (!existing && !(await this.dependencies.metadata.save(metadata, null))) {
      await this.required(request.task_session_id);
    }
    if(observedIntent){
      const admittedMetadata=await this.required(request.task_session_id),state=await this.dependencies.entry.sessions.get(request.task_session_id);
      if(!state)throw Error("creation_initialization_owner_missing");
      const ready=await this.dependencies.entry.dependencies.resources?.resolve(admittedMetadata,{purpose:"selection",original:state.session,stage:"brief",...(signal?{signal}:{})});
      const styles=creationStyleBindings(ready?.pages??[],ready?.stylePins,ready?.styleRoot);
      if(state.document.resource_bindings.length===0&&styles.length){
        await this.dependencies.entry.sessions.reviseDocument({task_session_id:request.task_session_id,expected_revision:state.revision,operation_id:`readiness_bind_${intentDigest(request.task_session_id).slice(0,40)}`,document:{...rebindCreationStyles(state.document,ready!),revision:state.document.revision+1}});
      }
    }
  }
  private async schedule<T>(id:TaskSessionId, action:()=>Promise<T>):Promise<T> {
    const pending=(this.#continuations.get(id)??Promise.resolve()).catch(()=>undefined).then(action);
    this.#continuations.set(id,pending);
    try{return await pending;}finally{if(this.#continuations.get(id)===pending)this.#continuations.delete(id);}
  }
  private async seriesIterationFamily(id: TaskSessionId): Promise<SeriesIterationFamily | undefined> {
    const {entry, metadata} = this.dependencies;
    const [state, task] = await Promise.all([entry.sessions.get(id), metadata.get(id)]);
    if (!task) return undefined;
    if (state?.document.work_kind === "series") return {id};
    const child = await this.readOriginalSeriesChild(task);
    const parent = child && await this.readSeriesParent(task, child);
    if (!parent || !child) return undefined;
    const seriesId = productionIdSchema.safeParse(parent.input.series_id);
    return { id: parent.session.task_session_id, child, ...(seriesId.success ? { seriesId: seriesId.data } : {}) };
  }
  async withSeriesIteration<T>(id: TaskSessionId, signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>, options: {
    control?: boolean; nonblocking?: boolean; allowHistory?: boolean;
  } = {}): Promise<T> {
    const ownership = this.dependencies.ownership;
    if (!ownership) return run(signal);
    const family = await this.seriesIterationFamily(id);
    if (!family) return options.control ? ownership.withSessionControl(id, signal, run) : ownership.withSession(id, signal, run);
    // Use the stable episode node across regeneration. Siblings and the root
    // take distinct execution leases, while normal task controls remain available.
    const iterationKey = seriesFamilyIterationKey(family);
    const acquire = () => ownership.withSession(iterationKey, signal, active => ownership.withSession(id, active, async owned=>{
      const {child} = family;
      if (!options.allowHistory && child?.pipelineId === "short-drama" && this.dependencies.entry.dependencies.seriesIterationBaselines) {
        const state = await this.dependencies.entry.sessions.get(family.id);
        const current = state && (await this.dependencies.entry.readSeriesIteration(state, owned, child.proof.node_id))?.baselines.find(row => row.original.series_parent?.node_id === child.proof.node_id);
        if (current && current.task_session_id !== id) {
          const parent = await this.dependencies.metadata.get(family.id);
          const rootTask = current.original.series_parent?.task_id;
          const currentOrdinal = rootTask ? parent?.run_task_ids.indexOf(rootTask) ?? -1 : -1;
          const originalOrdinal = parent?.run_task_ids.indexOf(child.proof.task_id) ?? -1;
          if (currentOrdinal > originalOrdinal && originalOrdinal >= 0 && rootTask) {
            const root = await this.dependencies.entry.originalAdmission(rootTask);
            if (seriesRootInput(root,rootTask,parent?.project_id)?.series_id === family.seriesId) throw conflict();
          }
        }
      }
      return run(owned);
    }));
    return options.nonblocking || ownership.holdsSession?.(iterationKey) ? acquire() : this.schedule(iterationKey,acquire);
  }
  async withSeriesEpisodeIteration<T>(parentId: TaskSessionId, seriesId: string, nodeId: string, signal: AbortSignal,
      run: (active: AbortSignal) => Promise<T>): Promise<T> {
    const ownership = this.dependencies.ownership;
    if (!ownership) return run(signal);
    const key = seriesIterationKey(parentId, nodeId, seriesId);
    if (ownership.holdsSession?.(key)) return ownership.withSession(key, signal, run);
    return this.schedule(key, async () => {
      for (;;) {
        let acquired = false;
        try {
          return await ownership.withSession(key, signal, active => {
            acquired = true;
            return run(active);
          });
        } catch (error) {
          if (acquired || !isExecutionBusy(error)) throw error;
          await wait(1_000, undefined, { signal, ref: false });
        }
      }
    });
  }
  private seriesMessages() {
    return new FileSeriesConversationQueue(this.dependencies.entry.dependencies.root, parseSeriesMessage);
  }

  private async queueSeriesMessage(familyId: TaskSessionId, input: SeriesMessage, signal?: AbortSignal) {
    const { request } = input;
    const id = request.task_session_id;
    const operationId = input.kind === "new_intent" ? input.request.operation_id : input.request.idempotency_key;
    const store = this.seriesMessages();
    const previous = await store.get(familyId, operationId);
    if (previous) {
      if (intentDigest(previous.request) !== intentDigest(input)) throw conflict();
    } else {
      signal?.throwIfAborted();
      if (request.history_references) await resolveTaskHistoryReferences(this.taskHistorySource(), id, request.history_references, signal);
      const [state, metadata] = await Promise.all([this.dependencies.entry.sessions.get(id), this.editable(id)]);
      if (!state || (input.kind === "new_intent"
        ? input.request.expected_revision !== state.revision || input.request.document_revision !== state.document.revision || input.request.expected_metadata_revision !== metadata.revision
        : input.request.expected_revision !== metadata.revision)) throw conflict();
      await this.verifyMessageImages(request, signal);
      try {
        await store.put({ schema_version: 1, family_id: familyId, operation_id: operationId, created_at: this.dependencies.clock.now().toISOString(),
          work_id: state.document.id, request: input, status: "queued" }, async () => { signal?.throwIfAborted(); });
      } catch (error) {
        if (error instanceof Error && error.message === "series_conversation_queue_operation_conflict") throw conflict();
        throw error;
      }
    }
    try {
      return await this.publish(id, undefined, { reconcile: false });
    } finally {
      this.resumeSeriesMessages(familyId);
    }
  }

  private resumeSeriesMessages(familyId: TaskSessionId) {
    if (this.#automaticRecovery.signal.aborted) return;
    const pending = this.#seriesMessageDrains.get(familyId);
    if (pending) {
      pending.requested = true;
      return;
    }
    const wake = { requested: false };
    this.#seriesMessageDrains.set(familyId, wake);
    const lifetime = this.drainSeriesMessages(familyId).finally(() => {
      this.#seriesMessageDrains.delete(familyId);
      if (wake.requested) this.resumeSeriesMessages(familyId);
    });
    this.dependencies.ownership?.retain?.(lifetime);
    void lifetime.catch(() => undefined);
  }

  private async drainSeriesMessages(familyId: TaskSessionId) {
    const store = this.seriesMessages();
    const stopping = this.#automaticRecovery.signal;
    let retriedUnsent: string | undefined;
    while (!stopping.aborted) {
      const [message] = await store.listPending(familyId);
      if (!message || stopping.aborted) return;
      const id = message.request.request.task_session_id;
      let unsent = false;
      try {
        await this.withSeriesIteration(id, new AbortController().signal, async active => {
          if (stopping.aborted) return;
          // Other hosts can also wake the queue. Recheck its head after taking
          // the iteration lock, before binding a request to the latest work.
          const [head] = await store.listPending(familyId);
          if (head?.operation_id !== message.operation_id) return;
          try { await this.executeSeriesMessage(head, active); }
          catch (error) { unsent = error instanceof CreationModelNotDispatchedError; throw error; }
        });
      } catch (error) {
        if (stopping.aborted) return;
        if (unsent && retriedUnsent !== message.operation_id && !this.dependencies.entry.dependencies.resources?.signal?.aborted) {
          retriedUnsent = message.operation_id;
          continue;
        }
        if (isExecutionBusy(error)) {
          // A different host can still own this series or task after startup.
          await wait(1_000, undefined, { signal: stopping, ref: false }).catch(() => undefined);
          continue;
        }
        const current = await store.get(familyId, message.operation_id);
        if (current?.status === "queued" && await store.save(current, { ...current, status: "failed" })) {
          await this.publish(id, undefined, { reconcile: false });
        }
      }
    }
  }

  private async executeSeriesMessage(message: QueuedSeriesMessage, signal: AbortSignal) {
    const store = this.seriesMessages();
    const id = message.request.request.task_session_id;
    if (!message.execution_request) await this.reconcileBeforeCreationMessage(id, signal);
    const [state, metadata, family] = await Promise.all([
      this.dependencies.entry.sessions.get(id), this.editable(id), this.seriesIterationFamily(id),
    ]);
    if (!state || state.document.id !== message.work_id || !family || seriesFamilyIterationKey(family) !== message.family_id) throw conflict();
    const authorize = async () => {
      signal.throwIfAborted();
      const admission = this.dependencies.ownership?.currentSignal() ? this.dependencies.entry.recoveryAdmission() : undefined;
      await admission?.verify();
      admission?.assertActive?.();
    };
    let ready = message;
    if (!ready.execution_request) {
      const { request } = ready;
      const execution_request: SeriesMessage = request.kind === "new_intent"
        ? { kind: request.kind, request: { ...request.request, expected_metadata_revision: metadata.revision,
          expected_revision: state.revision, document_revision: state.document.revision } }
        : { kind: request.kind, request: { ...request.request, expected_revision: metadata.revision } };
      ready = { ...ready, execution_request };
      if (!await store.save(message, ready, authorize)) return;
    }
    const input = ready.execution_request!;
    if (input.kind === "new_intent") await this.creationNewIntentOwned(input.request, signal);
    else await this.sendOwned(input.request, signal, () => undefined);
    if (await store.save(ready, { ...ready, status: "accepted" }, authorize)) {
      await this.publish(id, undefined, { reconcile: false });
    }
  }

  private run(id:TaskSessionId, operation:string, signal?:AbortSignal){
    const owner=this.dependencies.ownership?.currentSignal();if(owner)signal=signal?AbortSignal.any([signal,owner]):owner;
    return this.schedule(id,()=>this.continueCurrent(id,operation,signal));
  }
  /** Read-only proof for the explicit Continue/Send controls. A cursor alone is
   * insufficient: model.request is already marked unknown while it is in flight. */
  async canRetryUnknownModel(id:TaskSessionId):Promise<boolean>{
    return (await this.unknownModelRecoveryStatus(id)).retry_available===true;
  }
  async unknownModelRecoveryStatus(id:TaskSessionId):Promise<{stopped?:true;retry_available?:true}>{
    const proof=await this.unknownModelRetryCandidate(id);
    return proof?{stopped:true,...(proof.currentContext?{retry_available:true as const}:{})}:{};
  }
  private async unknownModelRetryCandidate(id:TaskSessionId){
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return;
    const entry=this.dependencies.entry,metadata=await this.required(id),state=await entry.sessions.get(id),head=await entry.journal.readHead(id),cursor=head?.continuation;
    const conversation=cursor?.conversation,lane=conversation??cursor;
    if(metadata.phase==="planning"||!state||!cursor||cursor.status==="cancelled"||!lane?.active_request||lane.active_decision||lane.active_action||lane.active_compaction||!conversation&&cursor.unknown_compaction||
        !conversation&&(state.session.phase!=="working"||state.session.pending_review||state.pipeline_stage_review||cursor.status!=="active"||cursor.phase_feedback||requiresOperationReconciliation(state)))return;
    const events=await this.events(id);
    // The maintenance model has its own cursor. Recovering it never reconciles,
    // replays or clears an outer media action or a pending stage review.
    if(!conversation&&requiresContinuationReconciliation(cursor,events))return;
    const intent=await currentCreationIntent(entry,id),originalIntent=await currentCreationIntent(entry,id,cursor.continuation_id);
    if(intent?.grant.identity_digest!==originalIntent?.grant.identity_digest)return;
    const original=intent?.grant??await entry.initializations.get(id);
    if(!original||original.scope!==state.session.scope||original.project_id!==state.session.project_id||original.document.id!==state.document.id||
        taskOwnershipScope(metadata).kind!==state.session.scope||metadata.project_id!==state.session.project_id)return;
    if(events.some(event=>event.sequence>(intent?.activation.sequence??-1)&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."))return;
    const request=events.find(event=>event.event_id===lane.active_request!.event_id);
    const unknown=events.findLast(event=>event.payload.type==="model.unknown"&&event.payload.request_event_id===request?.event_id&&
      event.payload.continuation_id===cursor.continuation_id&&event.payload.conversation_id===conversation?.conversation_id);
    if(!request||request.payload.type!=="model.request"||request.payload.conversation_id!==conversation?.conversation_id||request.payload.continuation_id!==cursor.continuation_id||
        !unknown||unknown.sequence<=request.sequence||
        unknown.document_revision!==request.document_revision||unknown.stage!==request.stage||
        lane.active_request.document_revision!==request.document_revision||lane.active_request.stage!==request.stage)return;
    const currentContext=request.document_revision===state.document.revision&&request.stage===state.session.current_stage&&
      intentDigest(metadata.agent_composition??null)===intentDigest(original.agent_composition??null)&&
      (!conversation||conversation.binding.phase===state.session.phase&&conversation.binding.work_digest===intentDigest(state.document)&&
        conversation.binding.review_digest===intentDigest(state.session.pending_review??null)&&conversation.binding.policy_digest===intentDigest(state.session.execution_policy)&&
        conversation.binding.scope_digest===intentDigest({scope:state.session.scope,project_id:state.session.project_id??null}));
    return {state,head:head!,cursor,events,request,unknown,currentContext,conversation_id:conversation?.conversation_id};
  }
  private runExplicitModelRecovery(id:TaskSessionId,operation:string,grant:ExplicitProgress,signal?:AbortSignal){
    const owner=this.dependencies.ownership?.currentSignal();if(owner)signal=signal?AbortSignal.any([signal,owner]):owner;
    return this.schedule(id,async()=>{
      signal?.throwIfAborted();
      const proof=await this.unknownModelRetryCandidate(id);
      if(proof?.currentContext){
        const event=proof.events.find(event=>event.event_id===grant.event_id),event_id=`explicit_model_retry_${intentDigest(grant.event_id).slice(0,40)}`;
        // One durable user grant can recover only the unknown that preceded it.
        // Messages accepted before a late model failure cannot retry that failure.
        if(event?.payload.type===grant.type&&event.payload.text===grant.text&&event.sequence>proof.unknown.sequence&&
            event.document_revision===proof.state.document.revision&&event.stage===proof.state.session.current_stage&&
            !proof.events.some(event=>event.event_id===event_id)){
          const admission=this.dependencies.ownership?.currentSignal()?this.dependencies.entry.recoveryAdmission():undefined;
          await admission?.verify();admission?.signal.throwIfAborted();admission?.assertActive?.();signal?.throwIfAborted();
          const current=await this.dependencies.entry.sessions.get(id);
          if(!current||current.revision!==proof.state.revision)throw conflict();
          await this.dependencies.entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,
            sequence:proof.head.event_count,timestamp:this.dependencies.clock.now().toISOString(),document_revision:proof.request.document_revision,stage:proof.request.stage,
            payload:{type:"model.retry",continuation_id:proof.cursor.continuation_id,...(proof.conversation_id?{conversation_id:proof.conversation_id}:{}),request_event_id:proof.request.event_id,reason:"explicit_user_model_retry"}}),proof.head.revision);
        }
      }
      return this.continueCurrent(id,operation,signal,grant);
    });
  }
  private async continueCurrent(id: TaskSessionId, operation: string, signal?: AbortSignal,contextRetry?:ExplicitProgress) {
    if(this.#recoveryChats.has(id))return {status:"blocked" as const,reason:"creation_conversation_active"};
    this.#activeContinuations.add(id);
    try { await this.publish(id); return await this.progressCurrent(id,operation,signal,contextRetry); }
    finally { this.#activeContinuations.delete(id); }
  }
  private async inheritPlannerAllowance(id: TaskSessionId, predecessor: CreationContinuationV1, successorId: string,
      head: CreationJournalHeadV2, state: CreationStateV2, eventId: string, signal?: AbortSignal) {
    const entry = this.dependencies.entry;
    const admission = this.dependencies.ownership?.currentSignal() ? entry.recoveryAdmission() : undefined;
    await admission?.verify();
    if ((await entry.sessions.get(id))?.revision !== state.revision) throw conflict();
    admission?.signal.throwIfAborted();
    admission?.assertActive?.();
    signal?.throwIfAborted();
    return (await entry.journal.append(creationJournalEventSchema.parse({
      schema_version:2, task_session_id:id, event_id:eventId,
      sequence:head.event_count, timestamp:this.dependencies.clock.now().toISOString(),
      document_revision:state.document.revision, stage:state.session.current_stage,
      payload:{type:"continuation.start",continuation_id:successorId,quota_from_continuation_id:predecessor.continuation_id,
        ...(predecessor.execution_time ? {active_time_policy:predecessor.execution_time.policy} : {}),
        model_call_limit:predecessor.model_call_limit,tool_call_limit:predecessor.tool_call_limit},
    }),head.revision)).head;
  }
  private async progressCurrent(id: TaskSessionId, operation: string, signal?: AbortSignal,contextRetry?:ExplicitProgress) {
    const { entry } = this.dependencies;
    // Resolve both grants, cancellation and the matching user turn against one
    // validated journal snapshot. Long series histories are expensive to replay.
    const events = await this.events(id);
    const evidence = {root:entry.dependencies.root, journal:entry.journal,
      initializations:entry.initializations, admissions:entry.admissions};
    const intent = await resolveActivatedCreationIntentFromEvents(evidence,id,events);
    const cancelled = events.some(event => event.payload.type === "control.notice" &&
      event.payload.text === "The user cancelled future progression." && event.sequence > (intent?.activation.sequence ?? -1));
    if(cancelled)return {status:"blocked" as const,reason:"creation_cancelled_requires_new_intent"};
    let head=await entry.journal.readHead(id),cursor=head?.continuation;
    if ((head?.event_count ?? 0) !== events.length) throw conflict();
    const initial=await this.dependencies.entry.initializations.get(id);
    const owner=intent?.grant??initial;
    let admitted: CreationAdmissionV2 | undefined;
    const ownerPolicy=intent?.grant.local_tool_policy??initial?.local_tool_policy;
    if(!ownerPolicy){
      const current=await this.dependencies.entry.sessions.get(id);
      for(const operation of current?.operations??[]){
        admitted=await this.dependencies.entry.admissions.get(operation.id);
        if(admitted)break;
      }
    }
    const policy=ownerPolicy??admitted?.local_tool_policy;
    const originalIntent=cursor?await resolveActivatedCreationIntentFromEvents(evidence,id,events,cursor.continuation_id):undefined;
    const sameIntent=intent?.grant.identity_digest===originalIntent?.grant.identity_digest;
    const successorId=`continue_${hash(operation).slice(0, 40)}`;
    if(cursor&&!sameIntent&&intent){
      const state=await entry.sessions.get(id);
      // Only a separately activated user grant may retire an old model request.
      // Action receipts and nested review lanes retain their original owner.
      if(!state||requiresOperationReconciliation(state,supersededFailedImageOperations(state,intent.grant.isolated_cloud_operation))||requiresContinuationReconciliation(cursor,events))
        return {status:"blocked" as const,reason:"creation_operation_reconciliation_required"};
      const append=async(payload:CreationJournalEventV2["payload"],event_id:string)=>{
        signal?.throwIfAborted();
        const result=await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:head!.event_count,timestamp:this.dependencies.clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload}),head!.revision);
        head=result.head;
      };
      if(cursor.status==="active")await append({type:"continuation.cancel",continuation_id:cursor.continuation_id,reason:"superseded_by_authorized_intent"},`intent_retire_${intentDigest(intent.grant.operation_id).slice(0,40)}`);
      if(settledCancelledCreationConversation(cursor))await append({type:"conversation.finish",continuation_id:cursor.continuation_id,conversation_id:cursor.conversation!.conversation_id,reason:"cancelled"},`intent_close_${intentDigest(intent.grant.operation_id).slice(0,40)}`);
      // Persist the successor explicitly: a cancelled runner never starts one.
      // The old request and retained time reservation remain in the journal.
      const activeTime=policy?.schema_version===2?policy.active_time:cursor.execution_time?.policy;
      await append({type:"continuation.start",continuation_id:successorId,model_call_limit:policy?.schema_version===2?policy.max_model_calls:8,tool_call_limit:policy?.schema_version===2?policy.max_tool_calls:8,...(activeTime?{active_time_policy:activeTime}:{})},`intent_continue_${intentDigest(intent.grant.operation_id).slice(0,40)}`);
      cursor=head!.continuation;
    }
    let active=cursor&&(sameIntent||intent)?cursor:undefined;
    if(active?.status==="finished"&&sameIntent&&contextRetry?.type==="control.notice"){
      const proof=await failedCreationContinue(this.dependencies.entry,id,contextRetry,signal);
      if(proof){
        if(head?.revision!==proof.head.revision)throw conflict();
        head=await this.inheritPlannerAllowance(id,proof.cursor,successorId,head,proof.state,
          `failed_continue_${intentDigest(contextRetry.event_id).slice(0,40)}`,signal);
        active=head.continuation;
      }
    }
    if(!active || active.status!=="active"&&!active.conversation){
      let userSequence=-1,answered=false,continuationSequence=-1,controlSequence=-1,successorStarted=false,yieldedReply=false;
      const requests=new Map<string,number>(),decisions=new Map<string,number>();
      for(const event of events){
        const payload=event.payload;
        if(payload.type==="continuation.start"){
          if(payload.continuation_id===active?.continuation_id)continuationSequence=event.sequence;
          if(payload.continuation_id===successorId)successorStarted=true;
        }
        if(payload.type==="continuation.yield"&&payload.continuation_id===active?.continuation_id)yieldedReply=payload.reason==="reply";
        if(payload.type==="control.notice")controlSequence=event.sequence;
        if(event.event_id===operation&&payload.type==="user.message")userSequence=event.sequence;
        if(payload.type==="model.request")requests.set(event.event_id,event.sequence);
        if(payload.type==="model.decision"){const sequence=requests.get(payload.request_event_id);if(sequence!==undefined)decisions.set(event.event_id,sequence);}
        if(payload.type==="assistant.response"&&userSequence>=0&&(decisions.get(payload.decision_event_id)??-1)>userSequence)answered=true;
      }
      // The durable response names its actual decision/request. A response to an
      // older request cannot consume feedback that arrived while that model ran.
      // Runner reserves model.request against the context head revision with CAS,
      // so a later request sequence proves this user event entered that context.
      if(answered)return{status:"yielded" as const,reason:"user_message_already_answered"};
      // A reply can yield after feedback that its original request never saw.
      // Only that durable, uncovered user event may own a successor; outcomes,
      // review lanes and unresolved receipts must keep their existing cursor.
      // Library maintenance runs as a nested conversation under the original
      // cursor and allowance; a new continuation ID cannot open that lane.
      const maintenance=contextRetry?.type==="user.message"&&isCreationResourceMaintenance(contextRetry.text);
      // A failed turn can lose ownership before writing its control notice.
      // Only an actual reply gives the next user message a fresh allowance.
      const freshTurn=yieldedReply&&continuationSequence>=0&&userSequence>continuationSequence&&controlSequence<=continuationSequence;
      if (!maintenance && !freshTurn && sameIntent && !successorStarted && active && contextRetry && head &&
          (active.status === "yielded" || active.status === "cancelled")) {
        const handoff = plannerHandoff(events, active, contextRetry);
        if (handoff && !requiresContinuationReconciliation(active, events)) {
          const current = await entry.sessions.get(id);
          const latest = events.at(-1)!;
          if (current?.session.phase === "working" && !current.session.pending_review && !current.pipeline_stage_review &&
              current.document.revision === latest.document_revision && current.session.current_stage === latest.stage &&
              !requiresOperationReconciliation(current, supersededFailedImageOperations(current, intent?.grant.isolated_cloud_operation))) {
            const original = owner ?? admitted;
            const overrides = (owner ? owner.agent_composition : (await this.required(id)).agent_composition)?.model_overrides;
            if (original && (handoff === "interrupted" || await this.dependencies.planningModelChanged?.({
              task_session_id:id, continuation_id:active.continuation_id, original_owner_digest:original.identity_digest,
              ...(overrides ? {model_overrides:overrides} : {}),
            }))) {
              head = await this.inheritPlannerAllowance(id,active,successorId,head,current,
                `planner_continue_${intentDigest(contextRetry.event_id).slice(0,40)}`,signal);
              active = head.continuation;
            }
          }
        }
      }
      if(!maintenance&&freshTurn&&active?.status==="yielded"&&!active.active_request&&!active.active_decision&&!active.active_action&&
          !active.conversation&&!active.phase_feedback&&!successorStarted&&
          !active.execution_time?.reservations.some(reservation=>reservation.kind==="model"&&reservation.retained)&&
          !requiresContinuationReconciliation(active,events)){
        const current=await this.dependencies.entry.sessions.get(id);
        const superseded = current && supersededFailedImageOperations(current,intent?.grant.isolated_cloud_operation);
        const uncertain=current?.operations.some(operation=>{
          const outcome=operation.late_outcome??operation.outcome;
          return operation.status==="unknown"||operation.status==="dispatched"||outcome?.status==="unknown"||
            operation.status==="cancelled"&&operation.dispatched_at!==undefined&&
              !["succeeded","failed","cancelled"].includes(outcome?.status??"unknown")||
            !superseded?.has(operation.id) && operation.provider_calls?.some(unresolvedProviderCall);
        });
        if(current?.session.phase==="working"&&!current.session.pending_review&&!uncertain&&
            (await this.dependencies.entry.journal.readHead(id))?.revision===head?.revision)active=undefined;
      }
    }
    const result = await this.dependencies.entry.controller.continue({
      task_session_id: id,
      continuation_id: active?.continuation_id??successorId,
      model_call_limit: active?active.model_call_limit:(policy?.schema_version===2?policy.max_model_calls:8),
      tool_call_limit: active?active.tool_call_limit:(policy?.schema_version===2?policy.max_tool_calls:8),
      signal: signal ?? new AbortController().signal,
      on_continuation_resumed: async () => { await this.publish(id, undefined, {reconcile:false}); },
      ...(contextRetry?{context_retry:contextRetry}:{})
    });
    if (result.status === "blocked" && !(result.cause instanceof CreationModelNotDispatchedError)) {
      const reason = /^[a-z0-9_]{1,64}$/u.test(result.reason) ? result.reason : "creator_unavailable";
      await this.dependencies.entry.controller.recordIntent({
        task_session_id: id,
        operation_id: `${operation}:blocked:${reason}`,
        text: `Creation capability unavailable: ${reason}`
      });
    }
    return result;
  }
  private async invalidatePlanning(current: TaskSessionV1) {
    const binding = current.current_agent_session_id ? await this.dependencies.entry.planning.getBinding(current.current_agent_session_id) : undefined;
    const pending = current.current_planning_operation_id ? await this.dependencies.entry.planning.getAttempt(current.current_planning_operation_id) : undefined;
    if (current.current_agent_session_id && !binding || current.current_planning_operation_id && !pending) {
      if(await canRetireStandaloneApproval(this.dependencies.entry,current))return this.save(current,{
        current_agent_session_id:undefined,current_planning_operation_id:undefined,phase:"conversing"
      });
      throw Error("creation_plan_result_unknown");
    }
    const stale = binding !== undefined && !(await this.dependencies.entry.planningOriginCurrent(binding.attempt)) ||
      pending !== undefined && !(await this.dependencies.entry.planningOriginCurrent(pending));
    if (stale && binding && !current.current_planning_operation_id) {
      const state = await this.dependencies.entry.sessions.get(current.task_session_id);
      const policy = state?.session.execution_policy;
      if (state && policy?.mode === "plan_review" && policy.approved_plan_revision !== null) {
        // Execution and feedback advance beyond the planning snapshot. Only the
        // current plan's original durable approval can retain its metadata link.
        let selectedApproval = -1, lastApproval = -1;
        for (const operation of state.operations) {
          const admission = await this.dependencies.entry.admissions.get(operation.id);
          if (!admission || admission.source.kind !== "approved_plan" || "kind" in admission.request ||
              admission.source.plan_revision !== policy.approved_plan_revision ||
              admission.task_session_id !== current.task_session_id || admission.scope !== taskOwnershipScope(current).kind || admission.project_id !== current.project_id ||
              admission.identity_digest !== intentDigest(creationAdmissionIdentity(admission)) || admission.input_digest !== intentDigest(admission.request)) continue;
          const approvalOperation = `approve_${intentDigest(admission.operation_id)}`;
          const receipt = state.receipts.find(row => row.operation_id === approvalOperation);
          if (!receipt || receipt.document_revision !== admission.document.revision ||
              receipt.command_identity !== intentDigest({kind:"set_policy",task_session_id:current.task_session_id,operation_id:approvalOperation,execution_policy:policy})) continue;
          lastApproval = Math.max(lastApproval, receipt.revision);
          const bundle = admission.source.bundle;
          if (binding.agent_session_id !== current.current_agent_session_id || bundle.agent_session_id !== binding.agent_session_id ||
              bundle.plan_id !== binding.plan_id || bundle.bundle_digest !== binding.bundle_digest || bundle.context_digest !== binding.context_digest ||
              binding.attempt.task_session_id !== current.task_session_id || binding.attempt.scope !== admission.scope || binding.attempt.project_id !== admission.project_id ||
              admission.input_revision !== binding.attempt.input_revision || intentDigest(admission.document) !== intentDigest(binding.attempt.document) ||
              bundle.execution_request.kind !== admission.request.pipeline_id || intentDigest(bundle.execution_request.input) !== intentDigest(admission.request.input) ||
              operation.cancel_requested_at || operation.input_digest !== admission.input_digest || operation.input_revision !== admission.input_revision ||
              operation.document_revision !== admission.document.revision || operation.capability !== admission.request.pipeline_id ||
              intentDigest(operation.resource_versions) !== intentDigest(admission.document.resource_bindings) ||
              intentDigest(operation.authorization) !== intentDigest(creationAdmissionAuthorization(admission))) continue;
          selectedApproval = receipt.revision;
        }
        if (selectedApproval >= 0 && selectedApproval === lastApproval) return current;
      }
    }
    return stale ? this.save(current, {
      current_agent_session_id: undefined,
      current_planning_operation_id: undefined,
      phase: "conversing"
    }) : current;
  }
  private async publishPlanningResult(binding: CreationPlanningBindingV2, result: Awaited<ReturnType<TaskSessionPlannerPort["plan"]>>) {
    if (result.agent_session_id !== binding.agent_session_id || result.plan?.bundle_digest !== binding.bundle_digest || result.plan.context_digest !== binding.context_digest || result.plan.plan_id !== binding.plan_id) throw Error("creation_plan_identity_conflict");
    const current = await this.required(binding.attempt.task_session_id);
    const active = current.current_planning_operation_id === binding.attempt.operation_id || current.current_agent_session_id === binding.agent_session_id;
    const valid = active && (await this.dependencies.entry.planningOriginCurrent(binding.attempt));
    const history = [...new Set([...current.agent_session_ids, binding.agent_session_id])];
    if (valid && current.current_agent_session_id !== binding.agent_session_id || history.length !== current.agent_session_ids.length || current.current_planning_operation_id === binding.attempt.operation_id) {
      await this.save(current, {
        agent_session_ids: history,
        ...(valid ? {
          current_agent_session_id: binding.agent_session_id,
          current_planning_operation_id: undefined,
          phase: result.status === "awaiting_approval" ? "awaiting_approval" : "conversing"
        } : current.current_planning_operation_id === binding.attempt.operation_id ? {
          current_planning_operation_id: undefined,
          phase: "conversing"
        } : {})
      });
    }
    return this.publish(current.task_session_id);
  }
  async send(raw: ipc.TaskSessionSendRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    const followup=isCollaborationAddress(raw.message);
    if (followup && (raw.conversation_only || raw.recovery_control || raw.history_references || raw.images?.length))
      throw Error("collaboration_followup_unavailable");
    if(raw.conversation_only) {
      const request=ipc.taskSessionSendRequestSchema.parse(raw);
      const id=request.task_session_id;
      if(this.#recoveryChats.has(id))throw executionBusy();
      const chat={operationId:request.idempotency_key,controller:new AbortController()};
      this.#recoveryChats.set(id,chat);
      const clear=()=>{if(this.#recoveryChats.get(id)===chat)this.#recoveryChats.delete(id);};
      const respond=async (active:AbortSignal)=>{
        try { await this.sendRecoveryChat(request,active,chat); }
        finally { clear(); }
        return this.publish(id,undefined,{reconcile:false});
      };
      const active=signal??new AbortController().signal;
      try { return await (ownership?ownership.withSession(id,active,respond):respond(active)); }
      finally { clear(); }
    }
    if(!ownership)return this.sendOwned(raw,signal);
    if (!raw.recovery_control && !followup) {
      const family = await this.seriesIterationFamily(raw.task_session_id);
      if (family) return this.queueSeriesMessage(seriesFamilyIterationKey(family), parseSeriesMessage({ kind: "send", request: raw }), signal);
    }
    return this.withUnsentRetry(ownership,raw.task_session_id,signal,
      (active,accept)=>this.sendOwned(raw,active,accept),raw.recovery_control?"session_control":"iteration_control");
  }

  private withUnsentRetry(
    ownership: NonNullable<CreationTaskSessionServiceDependencies["ownership"]>,
    id: TaskSessionId, signal: AbortSignal | undefined,
    execute: (active: AbortSignal, accept: (detail: ipc.TaskSessionDetailViewV1) => void) => Promise<ipc.TaskSessionDetailViewV1>,
    lease: "session_control" | "iteration_control" | "iteration" = "iteration_control",
  ) {
    return ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(async accept=>{
      for(let attempt=0;attempt<2;attempt++){
        let unsent=false;
        try{
          const run=async (ownerSignal:AbortSignal)=>{
            const active=AbortSignal.any([ownerSignal,...(signal?[signal]:[]),...(attempt?[this.#automaticRecovery.signal]:[])]);
            active.throwIfAborted();
            try {accept(await execute(active,accept));}
            catch(error){unsent=error instanceof CreationModelNotDispatchedError;throw error;}
          };
          return await (lease==="session_control"
            ? ownership.withSessionControl(id,new AbortController().signal,run)
            : this.withSeriesIteration(id,new AbortController().signal,run,{control:lease==="iteration_control"}));
        }catch(error){
          // Native release may replace the original error while joining the lost
          // helper. Only the sealed pre-dispatch proof above permits this retry.
          if(!unsent||attempt!==0||this.#automaticRecovery.signal.aborted||signal?.aborted||this.dependencies.entry.dependencies.resources?.signal?.aborted)throw error;
        }
      }
    });
  }
  private async sendOwned(raw: ipc.TaskSessionSendRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request = ipc.taskSessionSendRequestSchema.parse(raw);
    if (isCollaborationAddress(request.message)) return this.schedule(request.task_session_id,
      ()=>this.sendCollaborationFollowup(request,signal,accept));
    const metadata = await this.editable(request.task_session_id);
    if (request.recovery_control) {
      if(request.images?.length)throw Error("task_recovery_control_invalid");
      return this.recordRecoveryControl(request, metadata, signal);
    }
    if(this.#recoveryChats.has(request.task_session_id))throw executionBusy();
    requireResolvedCreationSelections(metadata);
    const events = await this.events(request.task_session_id);
    if (metadata.revision !== request.expected_revision && !events.some(event => event.event_id === request.idempotency_key)) throw conflict();
    const history_quotes = request.history_references
      ? await resolveTaskHistoryReferences(this.taskHistorySource(), request.task_session_id, request.history_references, signal) : undefined;
    await this.reconcileBeforeCreationMessage(request.task_session_id, signal);
    await this.requireCurrentCreationIntent(metadata);
    await this.verifyMessageImages(request,signal);
    await this.dependencies.entry.controller.send({
      task_session_id: request.task_session_id,
      event_id: request.idempotency_key,
      text: request.message,
      ...(history_quotes ? {history_quotes} : {}),
      ...(request.images?.length?{images:request.images}:{}),
    });
    await this.invalidatePlanning(await this.required(request.task_session_id));
    await this.dependencies.metadata.updateLatestUserMessage(request.task_session_id, request.message);
    await this.acceptCreationProgress(request.task_session_id,accept);
    await this.retryPendingResources(request.task_session_id,signal);
    const result=await this.runExplicitModelRecovery(request.task_session_id,request.idempotency_key,{event_id:request.idempotency_key,type:"user.message",text:request.message},signal);
    if(result?.cause instanceof CreationModelNotDispatchedError)throw result.cause;
    return this.publish(request.task_session_id);
  }
  /** A directed question may spend the original allowance only. Never use it
   * to reconcile work, invalidate a plan, resume production or refresh grants. */
  private async sendCollaborationFollowup(request:ipc.TaskSessionSendRequestV1,signal?:AbortSignal,
    accept?: (detail:ipc.TaskSessionDetailViewV1)=>void) {
    const {entry}=this.dependencies, id=request.task_session_id;
    const [metadata,state,{head,events}]=await Promise.all([
      this.editable(id),entry.sessions.get(id),entry.journal.snapshot(id),
    ]);
    const previous=events.find(row=>row.event_id===request.idempotency_key);
    if(previous) {
      if(previous.payload.type!=="user.message" || previous.payload.text!==request.message || previous.payload.images?.length)
        throw conflict();
      return this.publish(id,undefined,{reconcile:false});
    }
    if(metadata.revision!==request.expected_revision || head?.event_count!==events.length) throw conflict();
    requireResolvedCreationSelections(metadata);
    await this.requireCurrentCreationIntent(metadata);
    const cursor=head?.continuation;
    if(!state || !cursor || cursor.status==="cancelled" || cursor.active_request || cursor.active_decision ||
       cursor.active_compaction || cursor.unknown_compaction || cursor.conversation ||
       metadata.phase==="planning" || metadata.phase==="awaiting_approval" ||
       requiresContinuationReconciliation(cursor,events) || requiresOperationReconciliation(state) ||
       await this.taskExecutionActive(metadata,state)) throw Error("collaboration_followup_unavailable");
    const intent=await currentCreationIntent(entry,id);
    if(intent?.grant.identity_digest!==(await currentCreationIntent(entry,id,cursor.continuation_id))?.grant.identity_digest ||
       events.some(row=>row.sequence>(intent?.activation.sequence??-1) && row.payload.type==="control.notice" &&
         row.payload.text==="The user cancelled future progression.")) throw Error("collaboration_followup_unavailable");
    const grant={event_id:request.idempotency_key,type:"user.message" as const,text:request.message};
    const active=signal??new AbortController().signal;
    active.throwIfAborted();
    await entry.controller.send({task_session_id:id,event_id:grant.event_id,text:grant.text});
    this.#activeContinuations.add(id);
    try {
      if(accept)accept(await this.publish(id,undefined,{reconcile:false}));
      const result=await entry.controller.continue({task_session_id:id,continuation_id:cursor.continuation_id,
        model_call_limit:cursor.model_call_limit,tool_call_limit:cursor.tool_call_limit,context_retry:grant,signal:active});
      if(result.status==="blocked") await entry.controller.recordIntent({task_session_id:id,
        operation_id:`${request.idempotency_key}:blocked`,text:"Creation capability unavailable: collaboration_followup_unavailable"});
    } finally {this.#activeContinuations.delete(id);}
    return this.publish(id,undefined,{reconcile:false});
  }
  private async taskExecutionActive(metadata:TaskSessionV1,state:CreationStateV2,chat?:RecoveryChat) {
    const id=metadata.task_session_id,entry=this.dependencies.entry;
    const currentChat=this.#recoveryChats.get(id);
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id)||this.#localProductionResumes.has(id)||
        currentChat&&currentChat!==chat||entry.dependencies.approved?.isPreparingApproval?.(id))return true;
    const nativeTasks=new Set(metadata.run_task_ids);
    for(const operation of state.operations){
      const task=taskIdSchema.safeParse(operation.provider_receipt);
      if(operation.provider_id==="desktop_pipeline"&&task.success)nativeTasks.add(task.data);
    }
    if([...nativeTasks].some(task=>{
      const phase=this.#batchActivities.get(task)?.phase;
      return phase==="running"||phase==="cancelling";
    }))return true;
    const owner=this.dependencies.ownership;
    if(owner?.isTaskActive)return [...nativeTasks].some(task=>owner.isTaskActive!(task));
    const runs=await Promise.all([...nativeTasks].map(task=>entry.dependencies.tasks.loadRun(task)));
    return runs.some(run=>run?.status==="pending"||run?.status==="running");
  }
  private async sendRecoveryChat(request:ipc.TaskSessionSendRequestV1,signal:AbortSignal,chat:RecoveryChat) {
    const id=request.task_session_id,entry=this.dependencies.entry,respond=this.dependencies.recoveryChat;
    if(!respond)throw Error("creation_conversation_unavailable");
    const [metadata,state,{head,events}]=await Promise.all([this.editable(id),entry.sessions.get(id),entry.journal.snapshot(id)]);
    if(!state||state.session.scope!==taskOwnershipScope(metadata).kind||state.session.project_id!==metadata.project_id||
        (head?.event_count??0)!==events.length)throw conflict();
    const previous=events.find(event=>event.event_id===request.idempotency_key);
    const payload={type:"recovery.chat.message" as const,text:request.message,...(request.images?.length?{images:request.images}:{})};
    if(previous&&intentDigest(previous.payload)!==intentDigest(payload)||!previous&&metadata.revision!==request.expected_revision)throw conflict();
    if(events.some(event=>event.payload.type==="recovery.chat.reply"&&event.payload.message_event_id===request.idempotency_key))return;
    if(this.#recoveryChats.get(id)!==chat||await this.taskExecutionActive(metadata,state,chat))throw executionBusy();
    const {controller}=chat;
    const lifetime=AbortSignal.any([signal,this.#automaticRecovery.signal]);
    const active=AbortSignal.any([lifetime,controller.signal]);
    let message=previous;
    try{
      const owner=entry.recoveryAdmission();
      if(!message){
        await this.verifyMessageImages(request,active);
        active.throwIfAborted();
        await checkCreationCommitAdmission(owner);
        const committed=await entry.journal.append(creationJournalEventSchema.parse({
          schema_version:2,task_session_id:id,event_id:request.idempotency_key,sequence:head?.event_count??0,
          timestamp:this.dependencies.clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,payload,
        }),head?.revision??null);
        message=committed.event;
      }
      const deadline=AbortSignal.timeout(RECOVERY_CHAT_TIMEOUT_MS);
      const modelSignal=AbortSignal.any([active,deadline]);
      const interrupted=Promise.withResolvers<never>();
      const abort=()=>interrupted.reject(modelSignal.reason);
      modelSignal.addEventListener("abort",abort,{once:true});
      let reply:string;
      try{
        modelSignal.throwIfAborted();
        reply=await Promise.race([respond(state,metadata,events,message,modelSignal),interrupted.promise]);
        if(!reply.trim())throw Error("creation_conversation_empty");
      }catch{
        active.throwIfAborted();
        reply=state.document.brief.language.startsWith("zh")
          ?"本次 Agent 回复未能完成。可以直接发送下一条消息，已保存的作品和制作记录仍可查看。"
          :"The Agent could not finish this reply. You can send another message. The saved work and production history are available.";
      }finally{
        modelSignal.removeEventListener("abort",abort);
      }
      const latest=await entry.journal.readHead(id);
      active.throwIfAborted();
      await checkCreationCommitAdmission(owner);
      const timestamp=this.dependencies.clock.now().toISOString();
      await entry.journal.append(creationJournalEventSchema.parse({
        schema_version:2,task_session_id:id,event_id:`recovery_reply_${intentDigest(message.event_id).slice(0,40)}`,
        sequence:latest?.event_count??0,timestamp,document_revision:message.document_revision,stage:message.stage,
        payload:{type:"recovery.chat.reply",message_event_id:message.event_id,text:reply.trim().slice(0,65536)},
      }),latest?.revision??null);
    }catch(error){
      if(!controller.signal.aborted||lifetime.aborted||!message)throw error;
    }
  }
  private async verifyMessageImages(request:{task_session_id:string;images?:readonly import("@onepix/domain").TaskMessageImage[] | undefined},signal?:AbortSignal) {
    if(!request.images?.length)return;
    const contexts=await resolveCreationFileContexts(this.dependencies.entry,request.task_session_id,request.images.map(image=>image.reference),signal??new AbortController().signal);
    if(contexts.some((context,index)=>context.media_type!==request.images![index]!.media_type||context.media?.artifact.kind!=="image"))throw Error("message_image_reference_invalid");
  }
  private async recordRecoveryControl(request: ipc.TaskSessionSendRequestV1, metadata: TaskSessionV1, signal?: AbortSignal) {
    const recovery = request.recovery_control!;
    signal?.throwIfAborted();
    if (metadata.kind !== "agent" || new TextEncoder().encode(request.message).byteLength > 512 || request.idempotency_key === recovery.original_operation_id) throw Error("task_recovery_control_invalid");
    const previous = metadata.recovery_messages?.find(message => message.idempotency_key === request.idempotency_key);
    if (previous) {
      if (previous.original_operation_id !== recovery.original_operation_id || previous.message !== request.message || previous.after_sequence !== recovery.after_sequence || previous.timestamp !== (recovery.sent_at ?? previous.recorded_at)) throw Error("task_recovery_control_conflict");
      return this.publish(metadata.task_session_id, undefined, {reconcile: false});
    }
    if (metadata.revision !== request.expected_revision) throw conflict();
    const state = await this.dependencies.entry.sessions.get(metadata.task_session_id);
    const planning = await this.dependencies.entry.planning.getAttempt(recovery.original_operation_id);
    const events = await this.events(metadata.task_session_id);
    const known = planning?.task_session_id === metadata.task_session_id ||
      state?.receipts.some(receipt => receipt.operation_id === recovery.original_operation_id) ||
      state?.operations.some(operation => operation.id === recovery.original_operation_id) ||
      events.some(event => (event.payload.type === "user.production_assessment" || event.payload.type === "user.series_assessment") && event.payload.request.operation_id === recovery.original_operation_id) ||
      events.some(event => {
        if (event.task_session_id !== metadata.task_session_id || event.event_id !== `control_${hash(recovery.original_operation_id)}`) return false;
        if (event.payload.type === "local.production.resume.accepted") return event.payload.operation_id === recovery.original_operation_id;
        if (event.payload.type === "planning.retry") return event.payload.operation_id === recovery.original_operation_id;
        if (event.payload.type !== "control.notice" || event.payload.restart_recovery !== true || !event.payload.text.startsWith("Continue creation: ")) return false;
        try {
          const original = ipc.taskSessionCreationContinueRequestSchema.parse(JSON.parse(event.payload.text.slice("Continue creation: ".length)));
          return original.task_session_id === metadata.task_session_id && original.operation_id === recovery.original_operation_id && event.payload.text === `Continue creation: ${canonicalJson(original)}`;
        } catch { return false; }
      });
    if (!known) throw Error("task_recovery_original_operation_missing");
    if (recovery.after_sequence !== -1 && !events.some(event => event.sequence === recovery.after_sequence)) throw Error("task_recovery_anchor_invalid");
    if ((metadata.recovery_messages?.length ?? 0) >= 128) throw Error("task_recovery_history_full");
    signal?.throwIfAborted();
    const recordedAt = this.dependencies.clock.now().toISOString();
    // sent_at is display-only client time. Audit uses host time; neither field
    // is appended to the creator journal or used for execution accounting.
    await this.save(metadata, {recovery_messages: [...(metadata.recovery_messages ?? []), {
      idempotency_key: request.idempotency_key,
      original_operation_id: recovery.original_operation_id,
      message: request.message,
      timestamp: recovery.sent_at ?? recordedAt,
      recorded_at: recordedAt,
      after_sequence: recovery.after_sequence,
    }]});
    return this.publish(metadata.task_session_id, undefined, {reconcile: false});
  }
  /** Only a fresh explicit message retries its original readiness; reads and startup never prepare. */
  private async retryPendingResources(id:TaskSessionId,signal?:AbortSignal){
    const entry=this.dependencies.entry,state=await entry.sessions.get(id);
    if(!state||state.session.phase!=="working"||state.session.pending_review||requiresOperationReconciliation(state))return;
    const intent=await currentCreationIntent(entry,id),original=intent?.grant??await entry.initializations.get(id),selection=original?.resource_selection_intent;
    if(!selection||!creationStyleBindingsFromIntent(selection).length)return;
    const operation=intent?`intent_readiness_${intentDigest(intent.grant.operation_id).slice(0,40)}`:`readiness_bind_${intentDigest(id).slice(0,40)}`;
    // A completed preparation belongs to this exact accepted intent. Do not
    // prepare its old style again merely to answer a later maintenance message.
    if(state.receipts.some(receipt=>receipt.operation_id===operation))return;
    const events=await this.events(id),cursor=(await entry.journal.readHead(id))?.continuation;
    if(cursor?.active_request||cursor?.active_decision||requiresContinuationReconciliation(cursor,events)||events.some(event=>event.sequence>(intent?.activation.sequence??-1)&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."))return;
    const task=await this.required(id),owner=await authenticateCreationPreparationOwner(entry,this.dependencies.metadata,task,signal??new AbortController().signal);
    try{
      if(intent){await this.prepareIntentResources(intent.grant,signal);return;}
      const ready=await entry.dependencies.resources?.resolve(task,{purpose:"selection",original:state.session,stage:state.session.current_stage,...(signal?{signal}:{})});
      await owner.check();
      const current=await entry.sessions.get(id);
      if(!current||current.revision!==state.revision)throw conflict();
      if(current.receipts.some(receipt=>receipt.operation_id===operation))return;
      await entry.sessions.reviseDocument({task_session_id:id,expected_revision:current.revision,operation_id:operation,document:{...rebindCreationStyles(current.document,ready!),revision:current.document.revision+1}});
    }catch(error){
      if(!(error instanceof CreationResourcePreparationUnavailable))throw error;
      await owner.check();
      // Maintenance remains available; generation still demands the same exact proof.
    }
  }
  private async acceptCreationProgress(id: TaskSessionId, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    // Durable intent is acknowledged independently of its later model reply.
    // Only the original reply can declare planning readiness.
    if(accept)accept(await this.publish(id));
  }

  /** An explicit replay may deliver feedback saved before the Creator was called. */
  private async continueFromPlanningFeedback(event:CreationJournalEventV2,signal?:AbortSignal,workId?:string) {
    const {task_session_id:id,payload}=event;
    if(payload.type!=="planning.preflight"&&payload.type!=="planning.observation"||this.#activeContinuations.has(id))return;
    const {entry}=this.dependencies;
    const state=await entry.sessions.get(id),head=await entry.journal.readHead(id),events=await this.events(id);
    if(!state||!head||head.event_count!==events.length||events[event.sequence]?.event_id!==event.event_id||state.session.phase!=="working"||state.session.pending_review||
       state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision!==null||
       event.document_revision!==state.document.revision||event.stage!==state.session.current_stage||workId!==undefined&&workId!==state.document.id||
       head.continuation?.status==="cancelled"||head.continuation?.status==="finished"||
       payload.type==="planning.preflight"&&payload.work_id!==state.document.id||
       events.findLast(row=>row.payload.type==="user.message")?.event_id!==payload.user_message_event_id)return;
    const later=events.slice(event.sequence+1);
    if(later.length>1||later.some(row=>row.payload.type!=="continuation.resume"||row.payload.reason!=="authorized_work_progression"||
       row.payload.continuation_id!==head.continuation?.continuation_id||row.document_revision!==event.document_revision||row.stage!==event.stage))return;
    if(requiresOperationReconciliation(state)||requiresContinuationReconciliation(head.continuation,events))return;
    try { await this.requireCurrentCreationIntent(await this.required(id)); }
    catch(error) { if(error instanceof Error&&error.message==="creation_new_intent_required")return; throw error; }
    if((await entry.journal.readHead(id))?.revision!==head.revision||this.#activeContinuations.has(id))return;
    signal?.throwIfAborted();
    await this.continueCurrent(id,event.event_id,signal);
  }

  private async retryableSeriesPlanningFailure(metadata:TaskSessionV1,state:CreationStateV2,head:CreationJournalHeadV2|undefined,events:readonly CreationJournalEventV2[],signal?:AbortSignal) {
    const {document,session}=state,policy=session.execution_policy,cursor=head?.continuation,id=metadata.task_session_id;
    if(metadata.kind!=="agent"||metadata.current_agent_session_id||metadata.current_planning_operation_id||
        this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id)||
        !["idle","conversing","draft"].includes(metadata.phase)||document.work_kind!=="series"||
        session.phase!=="working"||session.pending_review||state.pipeline_stage_review||policy.mode!=="plan_review"||
        policy.approved_plan_revision!==null||head?.event_count!==events.length||cursor?.status!=="yielded"||
        cursor.active_request||cursor.active_decision||cursor.active_compaction||cursor.unknown_compaction||
        requiresOperationReconciliation(state)||requiresContinuationReconciliation(cursor,events))return;
    const failure=events.findLast(event=>event.payload.type==="planning.observation"||event.payload.type==="planning.preflight");
    const user=events.findLast(event=>event.payload.type==="user.message");
    if(failure?.payload.type!=="planning.observation"||failure.payload.code!=="invalid_model_output"||
        !failure.payload.retryable||failure.payload.diagnostic.stage!=="plan_validation"||
        failure.document_revision!==document.revision||failure.stage!==session.current_stage||
        failure.payload.agent_session_id!==metadata.agent_session_ids.at(-1)||failure.payload.user_message_event_id!==user?.event_id||
        events.some(event=>event.sequence>failure.sequence&&event.payload.type==="control.notice"&&
          !event.payload.text.startsWith("Continue creation: ")&&!event.payload.text.startsWith("Creation capability unavailable: ")))return;
    const entry=this.dependencies.entry;
    const attempt=await entry.planning.getAttempt(failure.payload.operation_id);
    const result=await this.dependencies.planner.get(failure.payload.agent_session_id,signal);
    if(!attempt||!result?.original_generate||attempt.scope!==taskOwnershipScope(metadata).kind||attempt.project_id!==metadata.project_id||
        attempt.metadata_revision!==result.original_generate.expected_revision||intentDigest(attempt.document)!==intentDigest(document))return;
    try { assertOriginalPlanningFeedback({...failure,payload:failure.payload},attempt,result.original_generate,result); }
    catch(error) {
      if(error instanceof Error&&error.message==="creation_plan_feedback_identity_conflict")return;
      throw error;
    }
    return failure;
  }

  async generate(raw: ipc.TaskSessionGenerateHostRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    if(!ownership)return this.generateOwned(raw,signal);
    return ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(async accept=>{
      const previous=await this.dependencies.entry.planning.getAttempt(raw.idempotency_key);
      const run=async(ownerSignal:AbortSignal)=>{const result=await this.generateOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);accept(result);};
      return this.withSeriesIteration(raw.task_session_id,new AbortController().signal,run,{control:Boolean(previous)});
    });
  }
  private async generateOwned(raw: ipc.TaskSessionGenerateHostRequestV1, signal?:AbortSignal, accept?: (detail:ipc.TaskSessionDetailViewV1)=>void) {
    const hostRequest = ipc.taskSessionGenerateHostRequestSchema.parse(raw);
    if(this.#recoveryChats.has(hostRequest.task_session_id))throw executionBusy();
    const {
      host_selection,
      ...request
    } = hostRequest;
    let current = await this.editable(request.task_session_id);
    requireResolvedCreationSelections(current);
    const previous = await this.dependencies.entry.planning.getAttempt(request.idempotency_key);
    if (previous) {
      if (previous.task_session_id !== request.task_session_id) throw Error("creation_plan_identity_conflict");
      const observed=await retainedPlanningFeedback(this.dependencies.entry,request.task_session_id,request.idempotency_key);
      if(observed){
        const failed=await this.dependencies.planner.get(observed.payload.agent_session_id,signal);
        if(!failed||!current.agent_session_ids.includes(failed.agent_session_id)||previous.scope!==taskOwnershipScope(current).kind||previous.project_id!==current.project_id)throw Error("creation_plan_feedback_identity_conflict");
        assertOriginalPlanningFeedback(observed,previous,request,failed);
        await this.continueFromPlanningFeedback(observed,signal,previous.document.id);
        return this.publish(request.task_session_id);
      }
      const origin = this.planningGenerateOrigin(previous, hostRequest);
      const planned = await this.dependencies.planner.recoverGenerate(hostRequest, signal, origin);
      let result = await this.dependencies.entry.planning.getResult(request.idempotency_key);
      if (!result && planned.status === "awaiting_approval" && planned.plan) {
        await origin.check();
        result = {
          schema_version: 2, attempt: previous, agent_session_id: planned.agent_session_id,
          plan_id: planned.plan.plan_id, bundle_digest: planned.plan.bundle_digest,
          context_digest: planned.plan.context_digest, created_at: previous.created_at,
        };
      }
      if (!result) {
        if(!planned.plan&&["idle","planning","preparing"].includes(planned.status??"")&&current.phase==="planning"&&current.current_planning_operation_id===previous.operation_id){
          await origin.check();const claimed=await this.publish(request.task_session_id);accept?.(claimed);return claimed;
        }
        if (planned.plan || !["failed", "cancelled", "rejected", "stale"].includes(planned.status ?? "")) {
          throw Error("creation_plan_result_unknown");
        }
        await origin.check();
        const latest = await this.required(request.task_session_id);
        if (latest.phase === "planning" && latest.current_planning_operation_id === previous.operation_id) {
          await this.save(latest, {
            phase: "conversing",
            current_planning_operation_id: undefined,
            agent_session_ids: [...new Set([...latest.agent_session_ids, planned.agent_session_id])],
          });
        }
        const feedback=await retainPlanningFeedback({entry:this.dependencies.entry,attempt:previous,request,result:planned,check:origin.check,signal:signal??new AbortController().signal,now:()=>this.dependencies.clock.now()});
        if(feedback?.respond)await this.continueFromPlanningFeedback(feedback.event,signal,previous.document.id);
        return this.publish(request.task_session_id);
      }
      await this.dependencies.entry.planning.saveBinding(result);
      return this.publishPlanningResult(result, planned);
    }
    const preflightEventId=`planning_preflight_${hash(request.idempotency_key).slice(0,40)}`;
    const checkedEvents=current.kind==="agent"?await this.events(request.task_session_id):undefined;
    const preflight=checkedEvents?.find(event=>event.event_id===preflightEventId);
    if(preflight){
      if(preflight.payload.type!=="planning.preflight"||preflight.payload.operation_id!==request.idempotency_key||preflight.payload.request_digest!==intentDigest(request))throw conflict();
      await this.continueFromPlanningFeedback(preflight,signal);
      return this.publish(request.task_session_id);
    }
    if (current.revision !== request.expected_revision) throw conflict();
    let state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (!state) throw Error("creation_session_missing");
    const retryEvent=checkedEvents?.findLast(event=>event.payload.type==="planning.retry"&&seriesPlanningRetryOperationId(event)===request.idempotency_key);
    if(retryEvent?.payload.type==="planning.retry"&&checkedEvents){
      const head=await this.dependencies.entry.journal.readHead(request.task_session_id);
      const failure=await this.retryableSeriesPlanningFailure(current,state,head,checkedEvents,signal);
      if(checkedEvents.findLast(creationExecutionEvent)!==retryEvent||retryEvent.payload.metadata_revision!==current.revision||
          retryEvent.payload.expected_revision!==state.revision||failure?.event_id!==retryEvent.payload.failure_event_id)throw conflict();
    }
    if (state.session.execution_policy.mode === "interactive") {
      await this.run(request.task_session_id, request.idempotency_key, signal);
      return this.publish(request.task_session_id);
    }
    await this.requireCurrentCreationIntent(current);
    const stoppedRun = current.run_task_ids.at(-1);
    if (stoppedRun && requiresOperationReconciliation(state) && await this.dependencies.entry.reconcileTerminalProviderFailure(
      request.task_session_id, stoppedRun, signal ?? new AbortController().signal,
    )) {
      state = await this.dependencies.entry.sessions.get(request.task_session_id);
      if (!state) throw Error("creation_session_missing");
    }
    const head = await this.dependencies.entry.journal.readHead(request.task_session_id),cursor=head?.continuation;
    const readinessEvents=checkedEvents&&checkedEvents.length===head?.event_count?checkedEvents:await this.events(request.task_session_id);
    if (cursor?.active_request || cursor?.active_decision || cursor?.active_compaction || cursor?.unknown_compaction || requiresOperationReconciliation(state) ||
        requiresContinuationReconciliation(cursor, readinessEvents)) throw conflict();
    const issues=creationContinuityReadiness(state.document);
    if(issues.length){
      const user=readinessEvents.findLast(event=>event.payload.type==="user.message"),entry=this.dependencies.entry;
      if(!head||head.event_count!==readinessEvents.length||!user||current.kind!=="agent"||!entry.controller.dependencies.runners||
         !["idle","conversing","draft"].includes(current.phase)||cursor?.status==="cancelled"||cursor?.status==="finished"||
         state.session.phase!=="working"||state.session.pending_review||state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision!==null){
        throw Error(`creation_continuity_not_ready:${issues[0]!.code}`);
      }
      if((await entry.sessions.get(request.task_session_id))?.revision!==state.revision)throw conflict();
      signal?.throwIfAborted();
      const saved=await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:request.task_session_id,
        event_id:preflightEventId,sequence:head.event_count,timestamp:this.dependencies.clock.now().toISOString(),document_revision:state.document.revision,stage:state.session.current_stage,
        payload:{type:"planning.preflight",operation_id:request.idempotency_key,request_digest:intentDigest(request),user_message_event_id:user.event_id,work_id:state.document.id,issues:issues.slice(0,16)},
      }),head.revision);
      accept?.(await this.publish(request.task_session_id,undefined,{reconcile:false}));
      await this.continueFromPlanningFeedback(saved.event,signal);
      return this.publish(request.task_session_id);
    }
    current = await this.invalidatePlanning(current);
    if (current.phase === "planning") throw Error("creation_plan_result_unknown");
    if (current.current_agent_session_id && current.phase === "awaiting_approval") return this.get({
      schema_version: 1,
      task_session_id: current.task_session_id
    });
    const planHead = await this.dependencies.entry.journal.readHead(current.task_session_id);
    const events = await this.events(current.task_session_id);
    if (!events.some(event => event.payload.type === "user.message")) throw Error("creation_message_required");
    if ((await this.dependencies.entry.journal.readHead(current.task_session_id))?.revision !== planHead?.revision) throw Error("creation_plan_intent_changed");
    const sourceComposition = currentTaskComposition(current.agent_composition);
    if (!sourceComposition) throw Error("creation_resource_selection_unresolved");
    const owner=await authenticateCreationPreparationOwner(this.dependencies.entry,this.dependencies.metadata,current,signal??new AbortController().signal);
    const activeIntent=await currentCreationIntent(this.dependencies.entry,current.task_session_id);
    const original=owner.owner.kind==="intent"?activeIntent?.grant:owner.owner.kind==="initialization"?await this.dependencies.entry.initializations.get(current.task_session_id):await this.dependencies.entry.admissions.get(owner.owner.operation_id);
    if(!original||original.identity_digest!==owner.owner.identity_digest)throw Error("creation_plan_original_budget_missing");
    const {owner_id:parentOwner}=await this.dependencies.entry.originalCallAllowance(original);
    if(state.parent_allowance&&state.parent_allowance.owner_id!==parentOwner)throw Error("creation_plan_parent_budget_owner_changed");
    const planCalls=Math.min(MAX_TOOL_CALLS,original.budget.max_calls??MAX_TOOL_CALLS,state.parent_allowance?.max_calls??MAX_TOOL_CALLS);
    await owner.check();
    const planningWork = await creationPlanningWorkSnapshot(state.document);
    const planningPipeline = creationPlanningPipeline(state.document);
    const retainSeriesRecipe = retryEvent?.payload.type === "planning.retry" &&
      events.findLast(creationExecutionEvent)?.event_id === retryEvent.event_id &&
      state.document.work_kind === "series" && state.document.series.delivery !== undefined &&
      typeof this.dependencies.entry.dependencies.series?.authorizeRead === "function";
    const conditioningReferences: ArtifactRef[] = [];
    if (this.dependencies.canConditionImage && planningWork?.native_continuity && state.document.work_kind === "video") {
      const scope = current.project_id ? { kind: "project" as const, project_id: current.project_id } : { kind: "global" as const };
      const locked = new Set(state.document.continuity?.visual_pins.filter(pin => pin.locked && pin.kind === "character").map(pin => pin.id));
      const originals = new Map(planningWork.native_continuity.visuals.filter(visual => visual.role === "reference_image" && locked.has(visual.pin_id))
        .map(visual => [canonicalCreationValue(visual.artifact), visual.artifact]));
      const active = signal ?? new AbortController().signal;
      for (const artifact of originals.values()) {
        const available = await this.dependencies.canConditionImage({
          task_session_id: current.task_session_id, artifact, document_revision: state.document.revision, scope,
          read_global_asset: original.local_tool_policy?.asset_access?.read_global === true,
          asset_references: original.local_tool_policy?.asset_access?.references,
        }, active);
        if (available) conditioningReferences.push(artifact);
      }
      await owner.check();
    }
    const seriesImages:PlanningAdoptedImage[]=[];
    if(state.document.work_kind==="series"&&this.dependencies.adoptedImages){
      const scope=current.project_id?{kind:"project" as const,project_id:current.project_id}:{kind:"global" as const};
      const images=await this.dependencies.adoptedImages(current.task_session_id,state.document.revision,signal??new AbortController().signal);
      for(const image of images)if(image.binding?.origin.kind==="asset-version"&&(image.version.scope.kind==="global"?original.local_tool_policy?.asset_access?.read_global:sameResourceScope(image.version.scope,scope)))seriesImages.push(image);
      await owner.check();
    }
    const seriesAssets=new Map<string,{version:PlanningAdoptedImage["version"];definition:NonNullable<PlanningAdoptedImage["asset"]>["definition"];recipe:NonNullable<PlanningAdoptedImage["asset"]>["recipe"];sources:NonNullable<PlanningAdoptedImage["binding"]>[]}>();
    for(const image of seriesImages){
      if(!image.asset||image.binding?.origin.kind!=="asset-version")continue;
      const key=canonicalCreationValue({version:image.version,adoption:image.binding.origin.adoption});
      const asset=seriesAssets.get(key)??{version:image.version,...image.asset,sources:[]};
      asset.sources.push(image.binding);seriesAssets.set(key,asset);
    }
    const nativeTemplates = planningPipeline === "short-drama" || planningPipeline === "series-production"
      ? await this.dependencies.nativeTemplates?.()
      : undefined;
    if (nativeTemplates) await owner.check();
    const seriesAudioSources = state.document.work_kind === "series"
      ? state.document.artifacts.filter(row => row.kind === "audio").slice(-32).map(({ id, revision, content }) => ({ id, revision, artifact: content }))
      : [];
    const seriesIteration = await this.dependencies.entry.readSeriesIteration(state,signal);
    const episodeBaselines = seriesIteration ? seriesIterationPlanningFacts(seriesIteration.baselines) : [];
    // Planning can start after the conversation has finished. Verify access again before reusing its quotes.
    const planningUser = events.findLast(event => event.payload.type === "user.message")?.payload;
    if (planningUser?.type === "user.message" && planningUser.history_quotes?.length) {
      const references = planningUser.history_quotes.map(({task_session_id, sequence, sha256, offset, archived}) =>
        ({task_session_id, sequence, sha256, ...(offset ? {offset} : {}), include_archived: archived}));
      await resolveTaskHistoryReferences(this.taskHistorySource(), current.task_session_id, references, signal);
      await owner.check();
    }
    const planningContext=creationPlanningContext(events,state.document,{
      language:"zh-CN",
      current_work_ref:{id:state.document.id,revision:state.document.revision,digest:createHash("sha256").update(canonicalCreationValue(state.document)).digest("hex")},
      ...(planningWork?{creation_work:{...planningWork,...(conditioningReferences.length?{asset_conditioning_references:conditioningReferences}:{})}}:{}),
      ...(planningPipeline === "short-drama" && nativeTemplates?.length ? { native_templates: nativeTemplates } : {}),
      ...(state.document.work_kind==="asset_preparation"?{native_work:{schema_version:1,work_kind:state.document.work_kind,...(state.document.preparation?{preparation:state.document.preparation}:{})}}:
        state.document.work_kind==="series"?{native_work:{schema_version:1,work_kind:state.document.work_kind,series:state.document.series,...(retainSeriesRecipe?{retained_retry:true}:{}),...(nativeTemplates?{native_templates:nativeTemplates}:{}),...(seriesAudioSources.length?{audio_sources:seriesAudioSources}:{}),...(episodeBaselines.length?{episode_baselines:episodeBaselines}:{}),...(seriesImages.length?{adopted_images:seriesImages.map(({asset:_asset,...image})=>image)}:{}),...(seriesAssets.size?{adopted_assets:[...seriesAssets.values()]}:{})}}:{}),
    });
    const submittedRequest: ipc.AgentPlanningSubmittedRequestV1 = {
      task_session_id: current.task_session_id,
      request: {
        schema_version: 1,
        goal: planningContext.goal,
        budget: {
          max_approval_points: 3,
          max_cost_microunits: 0,
          // Contain the shared maximum provider request and its settlement.
          max_time_ms: providerRequestTimeoutPolicy.max_ms + providerRequestTimeoutPolicy.settlement_ms,
          max_tool_calls: planCalls
        },
        capability_requirements: [planningPipeline === "asset-preparation"||planningPipeline === "series-production"||planningPipeline === "short-drama" ? planningPipeline : "video-generation"],
        constraints: constraintsSchema.parse({
          ...planningContext.constraints,
        }),
        context_scopes: current.project_id ? [{
          id: current.project_id,
          kind: "project"
        }] : [{
          id: "local",
          kind: "user"
        }],
        desired_artifact_kinds: [state.document.work_kind==="asset_preparation"?"image":"video"],
        preferred_pipeline: {
          id: planningPipeline,
          version: "1.0.0"
        },
        prompt_version: "1.0.0",
        skill_set_version: "1.0.0",
        source_guidance: sourceComposition.source_selections,
        ...(sourceComposition.file_references?.length?{file_references:sourceComposition.file_references}:{}),
        ...(current.agent_composition?.model_overrides ? {
          model_overrides: current.agent_composition.model_overrides
        } : {})
      },
      workspace: {
        display_title: current.display_title,
        output_policy: current.output_policy,
        ...(current.project_id ? {
          project_id: current.project_id
        } : {})
      }
    };
    const attempt = await this.dependencies.entry.planning.saveAttempt({
      schema_version: 2,
      operation_id: request.idempotency_key,
      task_session_id: current.task_session_id,
      scope: state.session.scope,
      ...(state.session.project_id ? {
        project_id: state.session.project_id
      } : {}),
      document: state.document,
      input_revision: state.document.revision,
      aggregate_revision: state.revision,
      model_call_count:state.model_calls?.length??0,
      ...(seriesIteration?{series_iteration_digest:seriesIteration.digest}:{}),
      metadata_revision: request.expected_revision,
      resource_catalog_revision: state.session.resource_catalog_revision,
      journal_revision: planHead?.revision ?? null,
      request_digest: createHash("sha256").update(canonicalJson({
        ...submittedRequest,
        host_selection
      })).digest("hex"),
      created_at: this.dependencies.clock.now().toISOString()
    });
    await this.save(current, {
      phase: "planning",
      current_planning_operation_id: request.idempotency_key
    });
    if (!(await this.dependencies.entry.planningOriginCurrent(attempt))) throw Error("creation_plan_intent_changed");
    const origin = this.planningGenerateOrigin(attempt, hostRequest);
    const active={operation_id:attempt.operation_id,request:hostRequest,origin,controller:new AbortController(),finished:Promise.withResolvers<void>()};
    this.#planningRuns.set(request.task_session_id,active);
    try {
    await origin.check();
    accept?.(await this.publish(request.task_session_id));
    const planned = await this.dependencies.planner.plan({
      ...submittedRequest,
      host_selection
    }, signal?AbortSignal.any([signal,active.controller.signal]):active.controller.signal, origin);
    await origin.check();
    if (!planned.plan) {
      const latest = await this.required(current.task_session_id);
      await this.save(latest, {
        agent_session_ids: [...new Set([...latest.agent_session_ids, planned.agent_session_id])],
        ...(latest.current_planning_operation_id === attempt.operation_id ? {
          current_planning_operation_id: undefined,
          phase: "conversing"
        } : {})
      });
      const activeSignal=signal?AbortSignal.any([signal,active.controller.signal]):active.controller.signal;
      const feedback=await retainPlanningFeedback({entry:this.dependencies.entry,attempt,request,result:planned,check:origin.check,signal:activeSignal,now:()=>this.dependencies.clock.now()});
      if(feedback?.respond)await this.continueFromPlanningFeedback(feedback.event,activeSignal,attempt.document.id);
      return await this.publish(current.task_session_id);
    }
    const binding = await this.dependencies.entry.planning.saveBinding({
      schema_version: 2,
      attempt,
      agent_session_id: planned.agent_session_id,
      plan_id: planned.plan.plan_id,
      bundle_digest: planned.plan.bundle_digest,
      context_digest: planned.plan.context_digest,
      // The original admission time also makes an exact concurrent recovery identical.
      created_at: attempt.created_at
    });
    return await this.publishPlanningResult(binding, planned);
    } catch(error) {
      if(!active.controller.signal.aborted)throw error;
      const latest=await this.required(request.task_session_id);
      if(latest.current_planning_operation_id===attempt.operation_id)await this.save(latest,{phase:"conversing",current_planning_operation_id:undefined});
      return await this.publish(request.task_session_id);
    } finally {
      if(this.#planningRuns.get(request.task_session_id)===active)this.#planningRuns.delete(request.task_session_id);
      active.finished.resolve();
    }
  }

  private planningGenerateOrigin(attempt: CreationPlanningAttemptV2, trigger: ipc.TaskSessionGenerateHostRequestV1): PlanningGenerateOrigin {
    const check = async () => {
      const retained = await this.dependencies.entry.planning.getAttempt(trigger.idempotency_key);
      if (!retained || canonicalJson(retained) !== canonicalJson(attempt) ||
          attempt.operation_id !== trigger.idempotency_key || attempt.task_session_id !== trigger.task_session_id ||
          attempt.project_id !== trigger.host_selection.host_request.workspace.project_id) {
        throw Error("creation_plan_identity_conflict");
      }
      if (!(await this.dependencies.entry.planningOriginCurrent(attempt))) throw Error("creation_plan_intent_changed");
    };
    return { operation_id: attempt.operation_id, task_session_id: attempt.task_session_id, request_digest: attempt.request_digest, check };
  }
  async approve(raw: ipc.TaskSessionApproveRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>this.withSeriesIteration(raw.task_session_id,signal??new AbortController().signal,async ownerSignal=>{const result=await this.approveOwned(raw,ownerSignal);accept(result);})):this.approveOwned(raw,signal);
  }
  private async approveOwned(raw: ipc.TaskSessionApproveRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionApproveRequestSchema.parse(raw);
    const current = await this.required(request.task_session_id);
    if (!current.current_agent_session_id) throw Error("creation_plan_unavailable");
    if (current.revision !== request.expected_revision) {
      const state = await this.dependencies.entry.sessions.get(current.task_session_id);
      let approved = false;
      for (const operation of state?.operations ?? []) {
        const admission = await this.dependencies.entry.admissions.get(operation.id);
        if (admission?.source.kind === "approved_plan" && admission.source.bundle.agent_session_id === current.current_agent_session_id) approved = true;
      }
      if (!approved) throw conflict();
    }
    await this.dependencies.planner.approve(current.current_agent_session_id, signal);
    return this.publish(current.task_session_id);
  }
  async reject(raw: ipc.TaskSessionRejectRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.rejectOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.rejectOwned(raw,signal);
  }
  private async rejectOwned(raw: ipc.TaskSessionRejectRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionRejectRequestSchema.parse(raw);
    const current = await this.required(request.task_session_id);
    if (current.revision !== request.expected_revision) throw conflict();
    if (current.current_agent_session_id) await this.dependencies.planner.reject(current.current_agent_session_id, request.reason, signal);
    await this.save(current, {
      phase: "conversing"
    });
    return this.publish(current.task_session_id);
  }
  async cancel(raw: ipc.TaskSessionCancelRequestV1, signal?:AbortSignal) {
    if (raw.queued_message_id) {
      const request = ipc.taskSessionCancelRequestSchema.parse(raw);
      const store = this.seriesMessages();
      const message = (await store.list(undefined, request.task_session_id)).find(row => row.operation_id === request.queued_message_id);
      if (!message) throw conflict();
      if (message.status !== "cancelled") {
        if (message.status !== "queued" || message.execution_request) throw conflict();
        const saved = await store.save(message, { ...message, status: "cancelled" }, async () => { signal?.throwIfAborted(); });
        if (!saved) throw conflict();
      }
      return this.publish(request.task_session_id, undefined, { reconcile: false });
    }
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSessionControl(raw.task_session_id,new AbortController().signal,ownerSignal=>this.cancelOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.cancelOwned(raw,signal);
  }
  private async cancelOwned(raw: ipc.TaskSessionCancelRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionCancelRequestSchema.parse(raw);
    signal?.throwIfAborted();
    const current = await this.required(request.task_session_id);
    const chat=this.#recoveryChats.get(request.task_session_id);
    if(request.conversation_only){
      if(chat?.operationId===request.idempotency_key)chat.controller.abort(Error("creation_conversation_cancelled"));
      return this.publish(request.task_session_id,undefined,{reconcile:false});
    }
    if (current.revision !== request.expected_revision) throw conflict();
    if(chat)throw executionBusy();
    const active=this.#planningRuns.get(request.task_session_id);
    if(active){
      let original:Awaited<ReturnType<CreationTaskSessionPlannerPort["recoverGenerate"]>>|undefined;
      try{original=await this.dependencies.planner.recoverGenerate(active.request,signal,active.origin);}catch{signal?.throwIfAborted();}
      active.controller.abort(Error("planning_cancelled_by_user"));
      if(original)await this.dependencies.planner.cancel(original.agent_session_id,signal);
      await active.finished.promise;
      if(!original){try{original=await this.dependencies.planner.recoverGenerate(active.request,signal,active.origin);}catch{signal?.throwIfAborted();}if(original)await this.dependencies.planner.cancel(original.agent_session_id,signal);}
      const latest=await this.required(request.task_session_id);
      if(original&&!latest.agent_session_ids.includes(original.agent_session_id))await this.save(latest,{agent_session_ids:[...latest.agent_session_ids,original.agent_session_id]});
    }
    await this.dependencies.entry.controller.cancel({
      task_session_id: request.task_session_id,
      operation_id: request.idempotency_key
    });
    return this.publish(request.task_session_id);
  }
  async update(raw: ipc.TaskSessionUpdateRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    const request=ipc.taskSessionUpdateRequestSchema.parse(raw);
    if(ownership&&!ownership.currentSignal()){
      const state=await this.dependencies.entry.sessions.get(request.task_session_id);
      // Terminal work can be editable while its original execution is still
      // releasing snapshots. Join outside a control child, then acquire again
      // and let updateOwned re-read scope and CAS before recording this intent.
      if(state?.operations.length&&!state.operations.some(operation=>["prepared","dispatched","running","unknown"].includes(operation.status))){
        await ownership.joinSession(request.task_session_id,signal??new AbortController().signal);
      }
    }
    return this.withSeriesIteration(request.task_session_id,signal??new AbortController().signal,active=>this.updateOwned(request,active));
  }
  private async updateOwned(raw: ipc.TaskSessionUpdateRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionUpdateRequestSchema.parse(raw);
    signal?.throwIfAborted();
    if (request.archived !== undefined) {
      const stored = await this.storedSession(request.task_session_id);
      await setTaskArchive(this.dependencies.metadata, stored,
        {expected_revision: request.expected_revision, archived: request.archived}, this.dependencies.clock,
        async () => (await this.readSummary(stored, signal)).can_archive === true &&
          await this.familySettled(stored, signal), conflict);
      return this.publish(request.task_session_id, undefined, {reconcile: false});
    }
    const current = await this.editable(request.task_session_id);
    if (request.run_task_id) {
      const workspace = await this.dependencies.entry.dependencies.workspaces.load(request.run_task_id);
      if (!workspace || workspace.project_id !== current.project_id || workspace.output_policy !== current.output_policy) throw Error("creation_run_scope_mismatch");
      const admission = await this.dependencies.entry.admissions.get(`direct_${hash(request.run_task_id).slice(0, 40)}`);
      if (admission && admission.task_session_id !== current.task_session_id) throw Error("creation_run_owner_mismatch");
    }
    const changes = {
      ...(request.display_title ? {
        display_title: request.display_title
      } : {}),
      ...(request.draft ? {
        manual_draft: request.draft
      } : {}),
      ...(request.agent_composition ? {
        agent_composition: request.agent_composition
      } : {}),
      ...(request.run_task_id ? {
        run_task_ids: [...new Set([...current.run_task_ids, request.run_task_id])]
      } : {})
    };
    if (current.revision !== request.expected_revision) {
      if (Object.entries(changes).every(([key, value]) => JSON.stringify(current[key as keyof TaskSessionV1]) === JSON.stringify(value))) return this.get({
        schema_version: 1,
        task_session_id: current.task_session_id
      });
      throw conflict();
    }
    await this.dependencies.entry.controller.recordIntent({
      task_session_id: current.task_session_id,
      operation_id: request.idempotency_key,
      text: `The user requested a task settings change. Request digest: ${hash(changes)}`
    });
    await this.save(current, changes);
    return this.publish(current.task_session_id);
  }
  async creationBudgetExpand(raw:ipc.TaskSessionCreationBudgetExpandRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.creationBudgetExpandOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.creationBudgetExpandOwned(raw,signal);
  }
  private async creationBudgetExpandOwned(raw:ipc.TaskSessionCreationBudgetExpandRequestV1, signal?:AbortSignal){
    const request=ipc.taskSessionCreationBudgetExpandRequestSchema.parse(raw),entry=this.dependencies.entry;
    return this.schedule(request.task_session_id,async()=>{
      const state=await entry.sessions.get(request.task_session_id),metadata=await this.required(request.task_session_id);
      const initial=await entry.initializations.get(request.task_session_id),original=initial??(state?.operations[0]?await entry.admissions.get(state.operations[0].id):undefined);
      if(!state||!original||state.parent_allowance?.owner_id!==original.identity_digest||state.document.id!==original.document.id||metadata.project_id!==state.session.project_id)throw Error("creation_allowance_original_missing");
      const check=async()=>{signal?.throwIfAborted();const owner=await new FileWorkspaceOwnerStore(entry.dependencies.root).get(request.task_session_id);if(owner&&(owner.revoked||owner.original_sha256!==original.identity_digest))throw Error("creation_work_access_denied");};
      await check();const {schema_version:_schema,...input}=request;await entry.sessions.expandAllowance(input,check);return this.publish(request.task_session_id);
    });
  }
  async creationNewIntent(raw:ipc.TaskSessionCreationNewIntentRequestV1, signal?:AbortSignal) {
    if (isCollaborationAddress(raw.message)) throw Error("collaboration_followup_requires_send");
    const ownership=this.dependencies.ownership;
    if (ownership) {
      const family = await this.seriesIterationFamily(raw.task_session_id);
      if (family) return this.queueSeriesMessage(seriesFamilyIterationKey(family), parseSeriesMessage({ kind: "new_intent", request: raw }), signal);
    }
    return ownership ? this.withUnsentRetry(ownership,raw.task_session_id,signal,
      (active,accept)=>this.creationNewIntentOwned(raw,active,accept),"iteration") : this.creationNewIntentOwned(raw,signal);
  }
  private async reconcileBeforeCreationMessage(id: TaskSessionId, signal?: AbortSignal) {
    await this.reconcileRejectedFeedback(id, signal);
    await this.reconcileCancelledResearch(id, signal);
    await this.finishNativeCompletion(id, signal);
  }

  private async creationNewIntentOwned(raw:ipc.TaskSessionCreationNewIntentRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request=ipc.taskSessionCreationNewIntentRequestSchema.parse(raw);
    if (isCollaborationAddress(request.message)) throw Error("collaboration_followup_requires_send");
    signal?.throwIfAborted();
    return this.schedule(request.task_session_id,async()=>{
      await this.editable(request.task_session_id);
      const history_quotes = request.history_references
        ? await resolveTaskHistoryReferences(this.taskHistorySource(), request.task_session_id, request.history_references, signal) : undefined;
      await this.reconcileBeforeCreationMessage(request.task_session_id, signal);
      const entry=this.dependencies.entry,store=new FileCreationIntentStore(entry.dependencies.root);
      let grant=await store.get(request.operation_id);
      if(grant&&grant.request_digest!==intentDigest(request))throw conflict();
      let metadata=await this.required(request.task_session_id);
      if(!grant){
        const before=await entry.sessions.get(request.task_session_id);
        if (before && (before.revision!==request.expected_revision || metadata.revision!==request.expected_metadata_revision ||
            before.document.revision!==request.document_revision)) {
          throw Object.assign(conflict(),{current:{revision:before.revision,metadata_revision:metadata.revision,
            document_revision:before.document.revision}});
        }
        await this.reconcileCancelledUnadmittedAction(request,signal);
        const state=await this.creationDocumentCommand(request);
        if (metadata.revision !== request.expected_metadata_revision) throw conflict();
        await this.verifyMessageImages(request,signal);
        const stoppedRun = metadata.run_task_ids.at(-1);
        const active = signal ?? new AbortController().signal;
        const retainedAudio = stoppedRun ? await this.readRetainedAudioSetupFailure(state, stoppedRun, active) : undefined;
        const stoppedComposition = await this.readCancelledLocalComposition(request.task_session_id);
        let readyState = stoppedComposition ? await this.reconcileCancelledLocalComposition(stoppedComposition, state, active) : state;
        if (stoppedRun && requiresOperationReconciliation(readyState)) {
          const observed = retainedAudio
            ? (await entry.reconcileRetainedAudioSetupFailure(readyState, stoppedRun, retainedAudio, active)).status === "failed"
            : await entry.reconcileTerminalProviderFailure(request.task_session_id, stoppedRun, active);
          if (observed) readyState = await entry.sessions.get(request.task_session_id) ?? readyState;
        }
        const isolated=requiresOperationReconciliation(readyState) ? await isolateCloudEdit(entry,readyState,request,active) : undefined;
        if (isolated) readyState=await entry.sessions.get(request.task_session_id) ?? readyState;
        if(requiresOperationReconciliation(readyState,supersededFailedImageOperations(readyState,isolated)) ||
            requiresContinuationReconciliation((await entry.journal.readHead(request.task_session_id))?.continuation,await this.events(request.task_session_id))) {
          const pending=readyState.operations.flatMap(op=>op.provider_calls??[]).filter(unresolvedProviderCall);
          throw Object.assign(Error("task_session_conflict"),{
            code:pending.length ? "PROVIDER_RESULT_UNRESOLVED" : "ACTION_RESULT_UNRESOLVED",
            ...(pending.length===1 && {blocking_task_id:pending[0]!.provider_task_id}),
          });
        }
        const initial=await entry.initializations.get(request.task_session_id);
        const original=initial??(state.operations[0]?await entry.admissions.get(state.operations[0].id):undefined);
        if(!original||original.task_session_id!==request.task_session_id||original.document.id!==state.document.id)throw Error("creation_intent_owner_missing");
        const selected={...metadata,agent_composition:request.agent_composition};
        requireResolvedCreationSelections(selected);
        // Settings can already contain the pending choice. Only the preceding
        // admitted intent proves which selection owns the current work root.
        const previousIntent=(await currentCreationIntent(entry,request.task_session_id))?.grant;
        const authority=previousIntent??initial;
        const {agent_composition:_editedComposition,...metadataOwner}=metadata;
        const authorizedMetadata={...metadataOwner,...(authority?.agent_composition?{agent_composition:authority.agent_composition}:{})};
        let retainedPreparation:Awaited<ReturnType<typeof authenticateCreationPreparationOwner>>|undefined;
        if(isCreationResourceMaintenance(request.message)&&authority?.resource_selection_intent&&canonicalJson(currentTaskComposition(authorizedMetadata.agent_composition)?.source_selections??null)===canonicalJson(currentTaskComposition(selected.agent_composition)?.source_selections??null)){
          const candidate=await authenticateCreationPreparationOwner(entry,this.dependencies.metadata,metadata,signal??new AbortController().signal);
          if(candidate.adopted&&candidate.readinessProof){await candidate.check();retainedPreparation=candidate;}
        }
        const resource_selection_intent=retainedPreparation?.intent??await entry.dependencies.resources?.observe?.(selected,signal,retainedCreationStyleRoot(authorizedMetadata,selected,state.document,authority?.resource_selection_intent));
        const resources=resource_selection_intent?[]:(await entry.dependencies.resources?.resolve(selected,{purpose:"selection",original_metadata:metadata,original:state.session,stage:state.session.current_stage,...(signal?{signal}:{})}))?.pages??[];
        const policy=request.creation_authorization.execution_policy;
        const stoppedSource=stoppedComposition?.admission.source;
        const previousAudioBase=previousIntent?.retained_final_composition===true && stoppedSource?.kind==="stage" &&
          stoppedSource.authorization.kind==="intent" && stoppedSource.authorization.identity_digest===previousIntent.identity_digest &&
          stoppedSource.authorization.operation_id===previousIntent.operation_id
          ? await retainedFinalAudioBase(entry,previousIntent)
          : undefined;
        const retainedAudioBase=retainedAudio??(previousAudioBase && state.document.work_kind==="video" && matchesRetainedAudioDelta(previousAudioBase,state.document)
          ? {document_revision:previousAudioBase.revision,document_digest:intentDigest(previousAudioBase)} : undefined);
        const retainedComposition=policy.mode==="plan_review"&&(readyState.session.phase==="completed"||retainedAudioBase!==undefined)&&
          state.document.work_kind==="video"&&request.creation_authorization.capabilities.includes("creation.compose")&&
          !isCreationResourceMaintenance(request.message);
        const audioBase = retainedComposition && retainedAudioBase ? {
          document_revision: retainedAudioBase.document_revision, document_digest: retainedAudioBase.document_digest,
        } : undefined;
        const analysisScope=await captureCreationAnalysisScope(entry,{task_session_id:request.task_session_id,work_id:state.document.id,scope:state.session.scope==="project"?{kind:"project",project_id:state.session.project_id!}:{kind:"global"},authorization:request.creation_authorization,...(original.analysis_scope?{original:original.analysis_scope}:{})});
        const input={...(isolated ? {isolated_cloud_operation:isolated} : {}),...(retainedComposition?{retained_final_composition:true as const}:{}),...(audioBase?{retained_final_audio_base:audioBase}:{}),...(retainedPreparation?.readinessProof?{retained_resource_readiness:retainedPreparation.readinessProof}:{}),...(analysisScope?{analysis_scope:analysisScope}:{}),operation_id:request.operation_id,request_digest:intentDigest(request),user_event_id:request.operation_id,original_metadata:metadata,
          ...(resource_selection_intent?{resource_selection_intent}:{}),
          original_owner:{source:initial?"initialization" as const:"admission" as const,operation_id:original.operation_id,identity_digest:original.identity_digest},
          task_session_id:request.task_session_id,scope:state.session.scope,...(state.session.project_id?{project_id:state.session.project_id}:{}),
          kind:metadata.kind,display_title:metadata.display_title,output_policy:metadata.output_policy,
          agent_composition:request.agent_composition,initial_message:request.message,document:state.document,
          ...(original.local_tool_policy?{local_tool_policy:creationAssetPolicy(original.local_tool_policy,request.creation_authorization)}:{}),
          creation_authorization:request.creation_authorization,
          ...(request.research_authorization ? {research_authorization:request.research_authorization} : {}),
          execution_policy:policy.mode==="direct"?{schema_version:1 as const,mode:"direct" as const,submitted_input_revision:state.document.revision}:policy.mode==="plan_review"?{schema_version:1 as const,mode:"plan_review" as const,approved_plan_revision:null}:{schema_version:1 as const,...policy},
          resource_catalog_revision:state.session.resource_catalog_revision,resources:resources.map(creationAppliedResourceProof),models:[],
          budget:{...request.creation_authorization.budget,max_cost_microunits:request.creation_authorization.budget.cost_policy?.kind==="bounded"?request.creation_authorization.budget.cost_policy.max_cost_microunits:0}};
        if (canonicalJson(await this.required(request.task_session_id)) !== canonicalJson(metadata) ||
            audioBase && (await entry.sessions.get(request.task_session_id))?.revision !== readyState.revision) throw conflict();
        grant=await store.save(creationIntentGrantSchema.parse({...input,schema_version:2,created_at:this.dependencies.clock.now().toISOString(),identity_digest:intentDigest(input)}));
        if (canonicalJson(await this.required(request.task_session_id)) !== canonicalJson(metadata)) throw conflict();
      }

      const journal=await this.events(request.task_session_id);
      const activation=journal.find(event=>event.payload.type==="control.notice"&&event.payload.text===intentNotice(grant!));
      if(activation){
        const current=await currentCreationIntent(entry,request.task_session_id);
        const cancelled=journal.some(event=>event.sequence>activation.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression.");
        const consumed=isCreationResourceMaintenance(request.message)&&(await entry.journal.readHead(request.task_session_id))?.continuation?.consumed_conversations.includes(grant.user_event_id);
        if(!consumed&&!cancelled&&current?.grant.identity_digest===grant.identity_digest){
          await this.invalidatePlanning(await this.required(request.task_session_id));
          await this.acceptCreationProgress(request.task_session_id,accept);
          await this.continueAuthorizedIntent(grant,request.message,signal);
        }
        return this.publish(request.task_session_id);
      }
      const recoveryState=await entry.sessions.get(request.task_session_id);
      if(!recoveryState||requiresOperationReconciliation(recoveryState,supersededFailedImageOperations(recoveryState,grant.isolated_cloud_operation))||
          requiresContinuationReconciliation((await entry.journal.readHead(request.task_session_id))?.continuation,await this.events(request.task_session_id)))throw conflict();
      const reopenOperation=`intent_work_${intentDigest(request.operation_id).slice(0,40)}`;
      const reopened=recoveryState?.receipts.some(receipt=>receipt.operation_id===reopenOperation);
      const metadataChanges = {
        kind: "agent" as const,
        // The immutable intent keeps the original manual draft for preservation.
        // The active Agent metadata cannot retain a manual-only field.
        ...(grant.original_metadata.kind==="manual"?{manual_draft:undefined}:{}),
        phase: "conversing" as const,
        agent_composition: request.agent_composition,
        creation_intent_activation: {
          operation_id: grant.operation_id,
          grant_digest: grant.identity_digest,
        },
      };
      const needsMetadataSave = grant.original_metadata.kind!=="agent" || canonicalJson(grant.original_metadata.agent_composition??null)!==canonicalJson(request.agent_composition);
      const originalMetadataCurrent = (current:TaskSessionV1) => canonicalJson(current)===canonicalJson(grant!.original_metadata);
      const activatedMetadataCurrent = (current:TaskSessionV1) => needsMetadataSave && canonicalJson(current)===canonicalJson(Object.fromEntries(Object.entries({
        ...grant!.original_metadata,...metadataChanges,revision:grant!.original_metadata.revision+1,updated_at:current.updated_at,
      }).filter(([,value])=>value!==undefined)));
      metadata=await this.required(request.task_session_id);
      if(!originalMetadataCurrent(metadata)&&!activatedMetadataCurrent(metadata))throw conflict();
      if(!recoveryState||!reopened&&canonicalJson(recoveryState.document)!==canonicalJson(grant.document)||recoveryState.session.scope!==grant.scope||recoveryState.session.project_id!==grant.project_id)throw conflict();
      if(!isCreationResourceMaintenance(request.message)&&!reopened&&(recoveryState.session.phase!=="working"||recoveryState.document.work_kind==="video"&&!recoveryState.document.shots.length)){
        let source=grant.document;
        if(source.work_kind==="video"&&!source.shots.length&&grant.original_owner.source==="admission"&&entry.dependencies.completedWork){
          const admission=await entry.admissions.get(grant.original_owner.operation_id);
          if(!admission||admission.identity_digest!==grant.original_owner.identity_digest||admission.task_session_id!==request.task_session_id)throw Error("creation_intent_owner_missing");
          if(!("kind" in admission.request)&&["standard","asset-based","short-drama"].includes(admission.request.pipeline_id))source=await entry.dependencies.completedWork(admission.task_id,signal??new AbortController().signal);
        }
        const document=creationDocumentSchema.parse({...source,id:grant.document.id,revision:grant.document.revision+1,artifacts:[...grant.document.artifacts,...source.artifacts.filter(item=>!grant!.document.artifacts.some(previous=>previous.id===item.id&&previous.revision===item.revision))]});
        await entry.sessions.reviseDocument({task_session_id:request.task_session_id,operation_id:reopenOperation,expected_revision:recoveryState.revision,document});
      }
      await entry.controller.send({task_session_id:request.task_session_id,event_id:grant.user_event_id,text:request.message,...(history_quotes ? {history_quotes} : {}),...(request.images?.length?{images:request.images}:{})});
      let state=(await entry.sessions.get(request.task_session_id))!;
      const policyOperation=`intent_policy_${intentDigest(request.operation_id).slice(0,40)}`;
      const receipt=state.receipts.find(item=>item.operation_id===policyOperation);
      await entry.sessions.setPolicy({task_session_id:request.task_session_id,operation_id:policyOperation,expected_revision:receipt?receipt.revision-1:state.revision,execution_policy:grant.execution_policy});
      metadata=await this.required(request.task_session_id);
      if(!originalMetadataCurrent(metadata)&&!activatedMetadataCurrent(metadata))throw conflict();
      if(needsMetadataSave&&originalMetadataCurrent(metadata))metadata=await this.save(grant.original_metadata,metadataChanges);
      await this.dependencies.metadata.updateLatestUserMessage(request.task_session_id, request.message);
      await entry.controller.recordIntent({task_session_id:request.task_session_id,operation_id:`intent_${request.operation_id}`,text:intentNotice(grant)});
      await this.invalidatePlanning(await this.required(request.task_session_id));
      const accepted=await this.publish(request.task_session_id);
      accept?.(accepted);
      await this.continueAuthorizedIntent(grant,request.message,signal);
      return this.publish(request.task_session_id);
    });
  }
  private async continueAuthorizedIntent(grant:import("@onepix/agent-contracts").CreationIntentGrantV2,message:string,signal?:AbortSignal){
    await this.prepareIntentResources(grant,signal);
    const result=await this.continueCurrent(grant.task_session_id,grant.operation_id,this.dependencies.ownership?.currentSignal(),{
      event_id:grant.user_event_id,type:"user.message",text:message,
    });
    if(result?.cause instanceof CreationModelNotDispatchedError)throw result.cause;
  }
  private async prepareIntentResources(grant:import("@onepix/agent-contracts").CreationIntentGrantV2,signal?:AbortSignal){
    if(!grant.resource_selection_intent)return;
    const entry=this.dependencies.entry,task=await this.required(grant.task_session_id),state=await entry.sessions.get(grant.task_session_id);
    if(!state)throw Error("creation_intent_owner_missing");
    if(grant.retained_resource_readiness){const owner=await authenticateCreationPreparationOwner(entry,this.dependencies.metadata,task,signal??new AbortController().signal);if(!owner.adopted)throw Error("creation_resource_readiness_receipt_mismatch");await owner.check();return;}
    const ready=await entry.dependencies.resources?.resolve(task,{purpose:"selection",original:state.session,stage:state.session.current_stage,...(signal?{signal}:{})});
    const current=await entry.sessions.get(grant.task_session_id);
    if(!current||current.revision!==state.revision||canonicalJson(await this.required(grant.task_session_id))!==canonicalJson(task))throw conflict();
    if(current.receipts.some(receipt=>receipt.operation_id===`intent_readiness_${intentDigest(grant.operation_id).slice(0,40)}`))return;
    await entry.sessions.reviseDocument({task_session_id:grant.task_session_id,expected_revision:current.revision,operation_id:`intent_readiness_${intentDigest(grant.operation_id).slice(0,40)}`,document:{...rebindCreationStyles(current.document,ready!),revision:current.document.revision+1}});
  }
  private async creationDocumentCommand(request: {task_session_id:TaskSessionId; operation_id:string; expected_revision:number; document_revision:number}) {
    await this.editable(request.task_session_id);
    const state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (!state) throw conflict();
    if (!state.receipts.some(receipt => receipt.operation_id === request.operation_id) &&
      (state.revision !== request.expected_revision || state.document.revision !== request.document_revision)) throw conflict();
    return state;
  }
  async creationPolicy(raw: ipc.TaskSessionCreationPolicyRequestV1, signal?:AbortSignal) {
    const request=ipc.taskSessionCreationPolicyRequestSchema.parse(raw),ownership=this.dependencies.ownership;
    if(ownership&&!ownership.currentSignal()){
      const state=await this.dependencies.entry.sessions.get(request.task_session_id);
      // Match terminal task-setting edits: join cleanup outside a control child,
      // then acquire an exclusive owner and retain the original policy CAS.
      if(state?.operations.length&&!state.operations.some(operation=>["prepared","dispatched","running","unknown"].includes(operation.status))){
        await ownership.joinSession(request.task_session_id,signal??new AbortController().signal);
      }
    }
    return this.withSeriesIteration(request.task_session_id,signal??new AbortController().signal,active=>this.creationPolicyOwned(request,active));
  }
  private async creationPolicyOwned(raw: ipc.TaskSessionCreationPolicyRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, requested_policy, ...command} = ipc.taskSessionCreationPolicyRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.required(command.task_session_id);
    await this.dependencies.entry.controller.switchPolicy({...command, mode:requested_policy.mode, ...(requested_policy.mode === "interactive" && requested_policy.auto_advance_through ? {auto_advance_through:requested_policy.auto_advance_through} : {})});
    return this.publish(command.task_session_id);
  }
  async creationEdit(raw: ipc.TaskSessionCreationEditRequestV1, signal?:AbortSignal) {
    return this.withSeriesIteration(raw.task_session_id,signal??new AbortController().signal,ownerSignal=>this.creationEditOwned(raw,ownerSignal));
  }
  private async creationEditOwned(raw: ipc.TaskSessionCreationEditRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, document_revision: _document, ...command} = ipc.taskSessionCreationEditRequestSchema.parse(raw);
    const active = signal ?? new AbortController().signal;
    active.throwIfAborted();
    const state = await this.creationDocumentCommand(raw);
    if (command.edit.type === "set_short_drama_overlays" && !state.receipts.some(receipt => receipt.operation_id === command.operation_id)) {
      const edit = command.edit;
      const shot = state.document.work_kind === "video" && state.document.shots.find(row => row.id === edit.shot_id);
      const introductions = edit.overlays.filter(cue => cue.kind === "character");
      if (introductions.length && shot) {
        const production = await this.dependencies.entry.dependencies.productionView?.read(command.task_session_id, active);
        const visible = shot.performance?.visible_instance_ids ?? [];
        if (introductions.some(cue => !production?.roles.some(role => role.id === cue.role_id && visible.includes(role.instance_id)))) {
          throw Object.assign(Error("short_drama_overlay_character_not_visible"), { code: "INVALID_STATE" });
        }
      }
    }
    active.throwIfAborted();
    await this.dependencies.entry.controller.edit(command);
    return this.publish(command.task_session_id);
  }
  async creationUndo(raw: ipc.TaskSessionCreationUndoRequestV1, signal?:AbortSignal) {
    return this.withSeriesIteration(raw.task_session_id,signal??new AbortController().signal,ownerSignal=>this.creationUndoOwned(raw,ownerSignal));
  }
  private async creationUndoOwned(raw: ipc.TaskSessionCreationUndoRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationUndoRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    await this.dependencies.entry.controller.undo(command);
    return this.publish(command.task_session_id);
  }
  async creationRedo(raw: ipc.TaskSessionCreationRedoRequestV1, signal?:AbortSignal) {
    return this.withSeriesIteration(raw.task_session_id,signal??new AbortController().signal,ownerSignal=>this.creationRedoOwned(raw,ownerSignal));
  }
  private async creationRedoOwned(raw: ipc.TaskSessionCreationRedoRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationRedoRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    await this.dependencies.entry.controller.redo(command);
    return this.publish(command.task_session_id);
  }
  async creationAssessment(raw:ipc.TaskSessionCreationAssessmentRequestV1,signal?:AbortSignal){
    const request=ipc.taskSessionCreationAssessmentRequestSchema.parse(raw);
    return this.withSeriesIteration(request.task_session_id,signal??new AbortController().signal,async active=>{
      const {entry, seriesAdoption} = this.dependencies;
      const state = await entry.sessions.get(request.task_session_id);
      const owner = state?.document.work_kind === "series" ? entry.dependencies.seriesAssessments : entry.dependencies.assessments;
      if (!owner) throw Error("production_assessment_unavailable");
      const {schema_version:_schema,...command} = request;
      const recorded = await owner.record(command,active);
      if (request.verdict === "pass" && recorded?.current && state?.document.work_kind === "video") {
        const parent = await seriesAdoption?.acceptCurrentEpisode?.(request.task_session_id,active);
        if (parent) await this.publish(parent,undefined,{reconcile:false});
      }
      return this.publish(request.task_session_id);
    });
  }
  async creationSeriesAdoption(raw: ipc.TaskSessionCreationSeriesAdoptionRequestV1, signal = new AbortController().signal) {
    const request = ipc.taskSessionCreationSeriesAdoptionRequestSchema.parse(raw);
    const adoption = this.dependencies.seriesAdoption;
    if (!adoption) throw Error("series_adoption_unavailable");
    const apply = async (active: AbortSignal) => {
      try {
        if (request.action === "request") await adoption.request(request, active);
        else await adoption.confirm(request, active);
      } catch (error) {
        if (error instanceof Error && ["series_adoption_conflict", "series_adoption_stale"].includes(error.message)) throw conflict();
        throw error;
      }
      return this.publish(request.task_session_id);
    };
    return this.withSeriesIteration(request.task_session_id,signal,apply);
  }
  async creationConfirmReview(raw: ipc.TaskSessionCreationConfirmReviewRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>this.withSeriesIteration(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.creationConfirmReviewOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    },{control:true})):this.creationConfirmReviewOwned(raw,signal);
  }
  private async creationConfirmReviewOwned(raw: ipc.TaskSessionCreationConfirmReviewRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationConfirmReviewRequestSchema.parse(raw);
    if(this.#recoveryChats.has(command.task_session_id))throw executionBusy();
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    try { await this.dependencies.entry.controller.confirm(command); }
    catch (error) { if (error instanceof Error && error.message === "review_conflict") throw conflict(); throw error; }
    // The durable confirmation owns progression; renderer disposal cannot cancel it.
    const accepted=await this.publish(command.task_session_id);
    accept?.(accepted);
    const state=await this.dependencies.entry.sessions.get(command.task_session_id),phase=state?.production_phase;
    const phaseConfirmation=command.stage==="rough_cut"&&phase?.review.stage==="rough_cut"&&phase.review.id===command.review_id&&phase.review.document_revision===command.document_revision;
    const producer=state?.pipeline_stage_review;
    const producerConfirmation=producer?.phase_id===command.review_id&&producer.stage===command.stage&&producer.work.revision===command.document_revision;
    const resumeTask=phaseConfirmation?phase!.proof.task_id:producerConfirmation?producer!.task_id:undefined;
    const waiting=resumeTask&&(await this.dependencies.entry.dependencies.tasks.loadRun(resumeTask))?.status==="awaiting_review";
    if(waiting)await this.dependencies.entry.resume(resumeTask,command.task_session_id);
    else await this.run(command.task_session_id, command.operation_id);
    return this.publish(command.task_session_id);
  }
  private async confirmedResume(id:TaskSessionId,signal?:AbortSignal) {
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return;
    return confirmedCreationResume(this.dependencies.entry,id,signal);
  }
  private async resumeConfirmed(id:TaskSessionId,signal?:AbortSignal) {
    const task=await this.schedule(id,async()=>{
      const original=await this.confirmedResume(id,signal);
      if(original)this.#resuming.add(id);
      return original;
    });
    if(!task)return false;
    // The native coordinator awaits its terminal observer, which uses this
    // session queue. Hold the original lifetime, never that observer's queue.
    try {await this.publish(id);await this.dependencies.entry.resume(task,id);return true;}
    finally {this.#resuming.delete(id);await this.finishNativeCompletion(id);await this.publish(id);}
  }
  private async reconcileRejectedFeedback(id:TaskSessionId,signal?:AbortSignal) {
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return false;
    return await this.dependencies.entry.dependencies.phaseFeedbackReconcile?.(id,signal??new AbortController().signal)??false;
  }
  private async finishNativeCompletion(id:TaskSessionId,signal?:AbortSignal) {
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return false;
    return finishNativeCreationCompletion(this.dependencies.entry,id,()=>this.dependencies.clock.now().toISOString(),signal);
  }
  /** A new intent may close an original action with absence or terminal owner proof. */
  private async reconcileCancelledUnadmittedAction(request:ipc.TaskSessionCreationNewIntentRequestV1,signal?:AbortSignal){
    const id=request.task_session_id;
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return;
    const state=await this.creationDocumentCommand(request),metadata=await this.required(id);
    if(metadata.revision!==request.expected_metadata_revision)throw conflict();
    const candidate=await cancelledUnadmittedPipeline(this.dependencies.entry,id)??await cancelledUnadmittedAssetAdoption(this.dependencies.entry,id)??await cancelledAdmittedPipeline(this.dependencies.entry,id);if(!candidate)return;
    if(candidate.state.revision!==state.revision)throw conflict();
    signal?.throwIfAborted();const owner=this.dependencies.entry.dependencies.ownership?.admission();await owner?.verify();
    const final=await cancelledUnadmittedPipeline(this.dependencies.entry,id)??await cancelledUnadmittedAssetAdoption(this.dependencies.entry,id)??await cancelledAdmittedPipeline(this.dependencies.entry,id);
    if(!final||final.head.revision!==candidate.head.revision||final.state.revision!==candidate.state.revision)throw conflict();
    signal?.throwIfAborted();await owner?.verify();
    await this.appendCancelledActionReconciliation(final);
  }
  private async appendCancelledActionReconciliation({head,action,reason}:{head:CreationJournalHeadV2;action:CreationJournalEventV2;reason:string}) {
    if(action.payload.type!=="action.intent")throw conflict();
    await this.dependencies.entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:action.task_session_id,event_id:`reconcile_${intentDigest(action.event_id).slice(0,40)}`,sequence:head.event_count,timestamp:this.dependencies.clock.now().toISOString(),document_revision:action.document_revision,stage:action.stage,
      payload:{type:"action.reconciliation",continuation_id:action.payload.continuation_id,action_event_id:action.event_id,decision_event_id:action.payload.decision_event_id,operation_id:action.payload.operation_id,status:"failed",output:{reason}}}),head.revision);
  }
  private async readCancelledLocalComposition(id:TaskSessionId) {
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id)||this.#localProductionResumes.has(id))return;
    return cancelledLocalComposition(this.dependencies.entry,id);
  }
  private async reconcileCancelledLocalComposition(candidate:CancelledLocalComposition,state:CreationStateV2,signal:AbortSignal) {
    const {task_session_id:id,operation_id:operationId}=candidate.admission;
    if(candidate.state.revision!==state.revision)throw conflict();
    if(candidate.reconciled)return state;
    const entry=this.dependencies.entry,owner=entry.recoveryAdmission();
    const active=owner?AbortSignal.any([signal,owner.signal]):signal;
    const verify=async(revision:number)=>{
      active.throwIfAborted();
      await owner?.verify();
      const current=await this.readCancelledLocalComposition(id);
      if(!current||current.head.revision!==candidate.head.revision||current.state.revision!==revision||
          current.admission.identity_digest!==candidate.admission.identity_digest||intentDigest(current.run)!==intentDigest(candidate.run))throw conflict();
      active.throwIfAborted();
      return current;
    };
    const settled=state.operations.find(operation=>operation.id===operationId)?.late_outcome?.status==="failed";
    if(!settled){
      const observed=await entry.controller.reconcileSubmitted(id,operationId,{
        signal:active,verify:async()=>{await verify(state.revision);},
        ...(owner?.assertActive?{assertActive:owner.assertActive}:{}),
      });
      if(observed.status!=="cancelled"||observed.late_outcome?.status!=="failed")throw conflict();
    }
    const final=await verify(state.revision+(settled?0:1));
    await this.appendCancelledActionReconciliation(final);
    return final.state;
  }
  /** Explicit commands may observe an original receipt; reads never call this recovery. */
  private async reconcileCancelledResearch(id:TaskSessionId,signal:AbortSignal=new AbortController().signal) {
    const entry=this.dependencies.entry;
    if(!entry.dependencies.cancelledResearchLookup||this.#activeContinuations.has(id)||this.#resuming.has(id))return;
    const head=await entry.journal.readHead(id),cursor=head?.continuation;
    if(!cursor||cursor.phase_feedback)return;
    const conversation=cursor.conversation;
    if(conversation?(cursor.active_action||cursor.active_request||cursor.active_decision||conversation.active_request||conversation.active_compaction||conversation.response):(cursor.status!=="cancelled"&&!(cursor.status==="active"&&cursor.active_action)))return;
    const state=await entry.sessions.get(id);
    if(!state||requiresOperationReconciliation(state))return;
    const events=await this.events(id),terminal=originalTerminalActions(events);
    const explicitlyRecoverableTools=["browser.download","web.search","web.fetch"];
    const closeConversation=async(initial:CreationJournalHeadV2,action:CreationJournalEventV2)=>{
      if(!conversation)return;
      let recovered=initial;
      const append=async(suffix:string,payload:CreationJournalEventV2["payload"])=>{signal.throwIfAborted();recovered=(await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`research_${suffix}_${intentDigest(action.event_id).slice(0,40)}`,sequence:recovered.event_count,timestamp:this.dependencies.clock.now().toISOString(),document_revision:action.document_revision,stage:action.stage,payload}),recovered.revision)).head;};
      if(!settledCancelledCreationConversation(recovered.continuation))await append("cancel",{type:"continuation.cancel",continuation_id:cursor.continuation_id,reason:"research_context_recovered"});
      await append("close",{type:"conversation.finish",continuation_id:cursor.continuation_id,conversation_id:conversation.conversation_id,reason:"cancelled"});
    };
    if(conversation&&!conversation.active_action){
      // Resume only our exact durable recovery, including a crash after its
      // terminal observation or cancellation. Never look up or dispatch again.
      const observation=events.findLast(event=>event.payload.type==="action.observation"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.conversation_id===conversation.conversation_id&&["succeeded","failed"].includes(event.payload.status)&&event.event_id===`reconcile_${intentDigest(event.payload.action_event_id).slice(0,40)}`);
      if(observation?.payload.type!=="action.observation")return;
      const proof=observation.payload,action=events.find(event=>event.event_id===proof.action_event_id);
      if(action?.payload.type!=="action.intent"||action.payload.continuation_id!==cursor.continuation_id||action.payload.conversation_id!==conversation.conversation_id||action.payload.operation_id!==proof.operation_id||action.sequence>=observation.sequence)return;
      const decision=events.find(event=>event.event_id===(action.payload.type==="action.intent"?action.payload.decision_event_id:undefined));
      if(decision?.payload.type!=="model.decision"||decision.payload.conversation_id!==conversation.conversation_id||decision.payload.decision.type!=="command"||!explicitlyRecoverableTools.includes(decision.payload.decision.tool.id))return;
      if(conversation.active_decision?(conversation.active_decision.event_id!==decision.event_id||conversation.active_decision.action_status!=="completed"):!settledCancelledCreationConversation(cursor))return;
      await closeConversation(head!,action);return;
    }
    const pending=events.filter(event=>event.payload.type==="action.intent"&&event.payload.continuation_id===cursor.continuation_id&&event.payload.conversation_id===conversation?.conversation_id&&!terminal.has(event.event_id));
    if(pending.length!==1)return;
    const action=pending[0]!;
    if(action.payload.type!=="action.intent")return;
    const decision=events.find(event=>event.event_id===(action.payload.type==="action.intent"?action.payload.decision_event_id:undefined));
    if(!decision)return;
    if((conversation||cursor.status!=="cancelled")&&(decision.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!explicitlyRecoverableTools.includes(decision.payload.decision.tool.id)||!events.some(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===action.event_id&&event.payload.status==="unknown")))return;
    const result=await lookupCancelledResearchAction(entry.dependencies.cancelledResearchLookup,action,decision,signal);
    if(!result)return;
    const latest=await entry.journal.readHead(id),current=await entry.sessions.get(id);
    if(latest?.revision!==head!.revision||current?.revision!==state.revision)throw conflict();
    const recovered=await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id:`reconcile_${intentDigest(action.event_id).slice(0,40)}`,sequence:latest.event_count,timestamp:this.dependencies.clock.now().toISOString(),document_revision:action.document_revision,stage:action.stage,
      payload:cursor.status==="cancelled"&&!conversation
        ?{type:"action.reconciliation",continuation_id:action.payload.continuation_id,action_event_id:action.event_id,decision_event_id:action.payload.decision_event_id,operation_id:action.payload.operation_id,status:result.status,output:result.output}
        :{type:"action.observation",continuation_id:action.payload.continuation_id,...(conversation?{conversation_id:conversation.conversation_id}:{}),action_event_id:action.event_id,operation_id:action.payload.operation_id,status:result.status,output:result.output}}),latest.revision);
    await closeConversation(recovered.head,action);
  }
  async creationContinue(raw: ipc.TaskSessionCreationContinueRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership ? this.withUnsentRetry(ownership,raw.task_session_id,signal,
      (active,accept)=>this.creationContinueOwned(raw,active,accept)) : this.creationContinueOwned(raw,signal);
  }
  private async localProductionResumePosition(id:TaskSessionId, documentRevision:number, includePersistedRunning = false) {
    const entry=this.dependencies.entry,metadata=await this.dependencies.metadata.get(id);
    const task=metadata?.run_task_ids.at(-1);
    if(!metadata||!task)return;
    const [state,run,checkpoint]=await Promise.all([
      entry.sessions.get(id),
      entry.dependencies.tasks.loadRun(task),
      entry.dependencies.checkpoints?.load(task),
    ]);
    if(!state||state.document.revision!==documentRevision||run?.task_id!==task||
      run.origin?.kind!=="creation"||run.origin.task_session_id!==id||
      checkpoint?.task_id!==task||checkpoint.pipeline_id!==run.pipeline_id)return;
    const composition=isStoppedCompositionRun(run) || includePersistedRunning && run.status === "running" &&
      run.pipeline_id === "creation.compose" && run.pipeline_version === "1.0.0";
    if(!composition&&(run.pipeline_id!=="short-drama"||!["failed","interrupted"].includes(run.status)))return;
    const admission=await entry.admissions.get(run.origin.operation_id);
    if(admission?.task_session_id!==id||admission.task_id!==task||admission.operation_id!==run.origin.operation_id)return;
    if(composition){
      // A local edit may be dispatched directly from the brief. Its stage
      // belongs to the authoring session, not to the post-production pipeline.
      const source=admission.source,op=state.operations.at(-1),policy=state.session.execution_policy,stage=state.session.current_stage;
      if(source.kind!=="stage"||"kind" in admission.request||!entry.dependencies.kernel.resume||
        admission.provider_snapshot||admission.batch_parent||admission.batch_budget_owner||admission.series_parent||
        admission.request.pipeline_id!==run.pipeline_id||admission.request.pipeline_version!==run.pipeline_version||
        admission.identity_digest!==intentDigest(creationAdmissionIdentity(admission))||admission.input_digest!==intentDigest(admission.request)||
        admission.scope!==state.session.scope||admission.scope!==taskOwnershipScope(metadata).kind||admission.project_id!==state.session.project_id||admission.project_id!==metadata.project_id||
        intentDigest(admission.document)!==intentDigest(state.document)||intentDigest(source.execution_policy)!==intentDigest(policy)||
        state.session.phase!=="working"||state.session.pending_review||state.pipeline_stage_review||
        metadata.kind!=="agent"||metadata.current_planning_operation_id||
        op?.id!==admission.operation_id||op.capability!=="creation.compose"||op.stage!==stage||op.provider_id!=="desktop_pipeline"||op.provider_receipt!==task||
        !op.dispatched_at||op.cancel_requested_at||op.late_outcome||op.provider_calls?.length||!["unknown","running"].includes(op.status)||
        op.outcome?.status!==op.status||op.outcome.provider_receipt!==task||op.input_revision!==admission.input_revision||op.document_revision!==documentRevision||
        op.input_digest!==admission.input_digest||op.admission_digest!==admission.identity_digest||op.command_input_digest!==source.command_input_digest||
        intentDigest(op.authorization)!==intentDigest(creationAdmissionAuthorization(admission))||intentDigest(op.resource_versions)!==intentDigest(admission.document.resource_bindings)||
        requiresOperationReconciliation({...state,operations:state.operations.slice(0,-1)})||
        checkpoint.pipeline_version!==run.pipeline_version||checkpoint.completed_stage!=="setup_environment"||checkpoint.next_stage!=="post_production"||
        checkpoint.request_sha256!==admission.input_digest||!checkpoint.original_request||intentDigest(checkpoint.original_request)!==admission.input_digest||
        Object.keys(checkpoint.external_task_refs).length)return;
      const context=creationCompositionContextSchema.safeParse(checkpoint.context);
      if(!context.success||context.data.task_id!==task||!context.data.admitted||context.data.receipt_ref||context.data.output||
        intentDigest(context.data.input)!==intentDigest(admission.request.input))return;
      const head=(await entry.journal.readHead(id))?.continuation;
      if(head?.status!=="active"||head.continuation_id!==source.continuation_id||head.conversation||head.phase_feedback||
        head.active_action?.event_id!==source.action_event_id||head.active_action.operation_id!==op.id||head.active_action.decision_event_id!==source.decision_event_id||
        head.active_action.document_revision!==documentRevision||head.active_action.stage!==stage)return;
      const events=await this.events(id);
      const action=events.find(event=>event.event_id===source.action_event_id),decision=events.find(event=>event.event_id===source.decision_event_id);
      if(action?.payload.type!=="action.intent"||action.stage!==stage||action.document_revision!==documentRevision||intentDigest(action)!==source.action_digest||
        decision?.payload.type!=="model.decision"||decision.stage!==stage||decision.document_revision!==documentRevision||intentDigest(decision)!==source.decision_digest||
        decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.compose"||decision.payload.decision.tool.version!=="1.0.0"||
        intentDigest(decision.payload.decision.input)!==source.command_input_digest||
        events.some(event=>event.sequence>action.sequence&&(event.payload.type==="user.message"||event.payload.type==="control.notice")))return;
    }
    return {task,state,admission,composition,run,digest:intentDigest({metadata,state,admission,run,checkpoint})};
  }
  private async reconcileAbandonedComposition(metadata: TaskSessionV1, state: CreationStateV2 | undefined, signal?: AbortSignal) {
    const { entry, ownership } = this.dependencies;
    const id = metadata.task_session_id, task = metadata.run_task_ids.at(-1);
    if (!task || !state || state.operations.at(-1)?.capability !== "creation.compose" || !ownership || this.#automaticRecovery.signal.aborted ||
        ownership.currentSignal() || ownership.isTaskActive?.(task) || this.#activeContinuations.has(id) ||
        this.#localProductionResumes.has(id) || this.#resuming.has(id) || this.#planningRuns.has(id)) return false;
    const kernel = entry.dependencies.kernel;
    if (!kernel.interruptAbandoned) return false;
    const position = await this.localProductionResumePosition(id, state.document.revision, true);
    if (!position?.composition || position.task !== task || position.run.status !== "running") return false;
    try {
      return await ownership.withSession(id, signal ?? new AbortController().signal, active =>
        kernel.interruptAbandoned!(task, async (run, authoritySignal) => {
          authoritySignal.throwIfAborted();
          const current = await this.localProductionResumePosition(id, state.document.revision, true);
          await checkCreationCommitAdmission(entry.recoveryAdmission());
          return current?.digest === position.digest && intentDigest(run) === intentDigest(position.run);
        }, active));
    } catch (error) {
      if (isExecutionBusy(error)) return false;
      throw error;
    }
  }

  private async resumeLocalProduction(
    request:ipc.TaskSessionCreationContinueRequestV1,task:TaskId,signal:AbortSignal,
    accept?: (detail:ipc.TaskSessionDetailViewV1)=>void,previous?:{sequence:number;position_digest:string},
  ) {
    const entry=this.dependencies.entry,id=request.task_session_id;
    const run=await entry.dependencies.tasks.loadRun(task);
    const composition=run?.pipeline_id==="creation.compose";
    if(composition&&(this.#localProductionResumes.has(id)||this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id)))return false;
    const candidate=composition?await this.localProductionResumePosition(id,request.document_revision):undefined;
    if(composition&&(!candidate?.composition||candidate.task!==task))return false;
    const resume=composition?entry.resumeStoppedComposition.bind(entry):entry.resumeStoppedDramaLocal.bind(entry);
    let acceptedHere=false;
    try {
      return await resume(id,task,signal,async()=>{
        if(this.#localProductionResumes.has(id))throw conflict();
        this.#localProductionResumes.add(id);
        acceptedHere=true;
        const owner=entry.recoveryAdmission();
        const position=await this.localProductionResumePosition(id,request.document_revision);
        const head=await entry.journal.readHead(id);
        const events=previous?await this.events(id):undefined;
        if(!position||position.task!==task||candidate&&candidate.digest!==position.digest||
          previous&&(previous.position_digest!==position.digest||head?.event_count!==events?.length||
            events?.findLast(creationExecutionEvent)?.sequence!==previous.sequence))throw conflict();
        signal.throwIfAborted();
        await checkCreationCommitAdmission(owner);
        if(!previous)await entry.journal.append(creationJournalEventSchema.parse({
          schema_version:2,task_session_id:id,event_id:`control_${hash(request.operation_id)}`,sequence:head?.event_count??0,
          timestamp:this.dependencies.clock.now().toISOString(),document_revision:position.state.document.revision,stage:position.state.session.current_stage,
          payload:{
            type:"local.production.resume.accepted",operation_id:request.operation_id,expected_revision:request.expected_revision,
            task_id:task,pipeline_operation_id:position.admission.operation_id,admission_digest:intentDigest(position.admission),
            request_digest:intentDigest(request),position_digest:position.digest,
          },
        }),head?.revision??null);
        if(accept)accept(await this.publish(id,undefined,{reconcile:false}));
        if(candidate&&(await this.localProductionResumePosition(id,request.document_revision))?.digest!==candidate.digest)throw conflict();
      });
    } finally {
      if(acceptedHere)this.#localProductionResumes.delete(id);
    }
  }
  private async creationContinueOwned(raw: ipc.TaskSessionCreationContinueRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request = ipc.taskSessionCreationContinueRequestSchema.parse(raw);
    signal?.throwIfAborted();
    const id=request.task_session_id,recoverySignal=signal??new AbortController().signal;
    if(this.#recoveryChats.has(id))throw executionBusy();
    const events=await this.events(id);
    const previous=events.find(event=>event.event_id===`control_${hash(request.operation_id)}`);
    if (previous?.payload.type === "source.batch.resume") {
      const receipt = previous.payload;
      if (receipt.request_digest !== intentDigest(request)) throw conflict();
      const cursor = (await this.dependencies.entry.journal.readHead(id))?.continuation;
      if (cursor?.status !== "active" || cursor.continuation_id !== receipt.continuation_id ||
          cursor.active_decision?.event_id !== receipt.decision_event_id || cursor.conversation || cursor.phase_feedback)
        return this.publish(id, undefined, {reconcile:false});
    }
    if(previous?.payload.type==="planning.retry"){
      if(previous.payload.operation_id!==request.operation_id||previous.payload.request_digest!==intentDigest(request))throw conflict();
      return this.publish(id,undefined,{reconcile:false});
    }
    if(previous?.payload.type==="local.production.resume.accepted") {
      const receipt=previous.payload;
      if(receipt.request_digest!==intentDigest(request)||receipt.operation_id!==request.operation_id||
        receipt.expected_revision!==request.expected_revision||previous.document_revision!==request.document_revision)throw conflict();
      // Only the original stopped checkpoint can still need its local kernel handoff.
      if(events.findLast(creationExecutionEvent)===previous&&!this.#localProductionResumes.has(id)) {
        const position=await this.localProductionResumePosition(id,request.document_revision);
        if(position?.digest===receipt.position_digest&&position.task===receipt.task_id&&
          position.admission.operation_id===receipt.pipeline_operation_id&&intentDigest(position.admission)===receipt.admission_digest) {
          try {
            if(await this.resumeLocalProduction(request,position.task,recoverySignal,accept,{sequence:previous.sequence,position_digest:receipt.position_digest})) {
              await this.finishNativeCompletion(id,signal);
            }
          } catch(error) {
            if(!error||typeof error!=="object"||!("code" in error)||!["EXECUTION_BUSY","REVISION_CONFLICT"].includes(String(error.code)))throw error;
          }
        }
      }
      return this.publish(id,undefined,{reconcile:false});
    }
    // A second Continue must leave a claimed plan's original journal binding intact.
    if(this.#planningRuns.has(id)||(await this.required(id)).current_planning_operation_id)return this.publish(id,undefined,{reconcile:false});
    const approved = this.dependencies.entry.dependencies.approved;
    if (approved?.isPreparingApproval?.(request.task_session_id)) {
      return this.publish(request.task_session_id, undefined, { reconcile: false });
    }
    await this.reconcileRejectedFeedback(request.task_session_id,signal);
    await this.reconcileCancelledResearch(request.task_session_id,signal);
    await this.finishNativeCompletion(request.task_session_id,signal);
    await this.requireCurrentCreationIntent(await this.required(request.task_session_id));
    const text = `Continue creation: ${canonicalJson(request)}`;
    let resumeBatch = previous?.payload.type === "source.batch.resume";
    if (previous) {
      if (!resumeBatch && (previous.payload.type !== "control.notice" || previous.payload.text !== text)) throw conflict();
    } else {
      const state = await this.creationDocumentCommand(request);
      const current = await this.required(request.task_session_id);
      const lastRun = current.run_task_ids.at(-1);
      const checkImageTask = request.check_image_task_id;
      const accepted = () => this.acceptCreationProgress(request.task_session_id, accept);
      if (checkImageTask && (lastRun !== checkImageTask || !await this.readStoppedImageOutcome(state, lastRun, recoverySignal))) {
        return this.publish(id, undefined, { reconcile: false });
      }
      if (!checkImageTask && lastRun && await this.readRetainedAudioSetupFailure(state, lastRun, recoverySignal)) {
        return this.publish(id, undefined, { reconcile: false });
      }
      if (lastRun && ((!checkImageTask && await this.dependencies.entry.resumeUnsubmittedApproved(request.task_session_id, lastRun, recoverySignal, accepted)) ||
        await this.dependencies.entry.resumePreparedPipeline(request.task_session_id, lastRun, recoverySignal, accepted) ||
        (!checkImageTask && await this.resumeLocalProduction(request,lastRun,recoverySignal,accept)))) {
        await this.finishNativeCompletion(request.task_session_id, signal);
        return this.publish(request.task_session_id);
      }
      if (approved?.isPreparingApproval?.(request.task_session_id)) {
        return this.publish(request.task_session_id, undefined, { reconcile: false });
      }
      if(!checkImageTask&&state.document.work_kind==="series"){
        const entry=this.dependencies.entry,head=await entry.journal.readHead(id);
        const failure=await this.retryableSeriesPlanningFailure(current,state,head,events,signal);
        if(failure&&head){
          const pending=events.findLast(creationExecutionEvent);
          if(pending?.payload.type!=="planning.retry"||pending.payload.failure_event_id!==failure.event_id||
              pending.payload.expected_revision!==state.revision||pending.payload.metadata_revision!==current.revision){
            recoverySignal.throwIfAborted();
            await checkCreationCommitAdmission(entry.recoveryAdmission());
            if((await this.required(id)).revision!==current.revision||(await entry.sessions.get(id))?.revision!==state.revision)throw conflict();
            await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,
              event_id:`control_${hash(request.operation_id)}`,sequence:head.event_count,timestamp:this.dependencies.clock.now().toISOString(),
              document_revision:state.document.revision,stage:state.session.current_stage,
              payload:{type:"planning.retry",operation_id:request.operation_id,failure_event_id:failure.event_id,request_digest:intentDigest(request),
                expected_revision:state.revision,metadata_revision:current.revision}}),head.revision);
          }
          return this.publish(id,undefined,{reconcile:false});
        }
      }
    }
    if (request.check_image_task_id) return this.publish(id, undefined, { reconcile: false });
    const lastRun = (await this.required(id)).run_task_ids.at(-1);
    const state = lastRun ? await this.dependencies.entry.sessions.get(id) : undefined;
    if (lastRun && state && await this.dependencies.entry.stoppedAssetImageOutcome(state, lastRun, recoverySignal)) {
      return this.publish(id, undefined, { reconcile: false });
    }
    if (!previous) {
      // Resume an interrupted local batch under its original intent. A general
      // control notice would supersede that intent at every workspace owner.
      const entry = this.dependencies.entry;
      const head = await entry.journal.readHead(id);
      const cursor = head?.continuation;
      const decision = cursor?.active_decision;
      if (head && cursor?.status === "active" && !cursor.conversation && !cursor.phase_feedback &&
          decision?.source_batch && decision.document_revision === request.document_revision) {
        const current = await this.creationDocumentCommand(request);
        if (current.session.phase !== "working" || current.session.pending_review ||
            current.session.current_stage !== decision.stage || head.event_count !== events.length) throw conflict();
        recoverySignal.throwIfAborted();
        await checkCreationCommitAdmission(entry.recoveryAdmission());
        await entry.journal.append(creationJournalEventSchema.parse({
          schema_version:2, task_session_id:id, event_id:`control_${hash(request.operation_id)}`, sequence:head.event_count,
          timestamp:this.dependencies.clock.now().toISOString(), document_revision:decision.document_revision, stage:decision.stage,
          payload:{type:"source.batch.resume", continuation_id:cursor.continuation_id, decision_event_id:decision.event_id,
            request_event_id:decision.source_batch.request_event_id, request_digest:intentDigest(request)},
        }),head.revision);
        resumeBatch = true;
      } else {
        await entry.controller.recordIntent({task_session_id:id,operation_id:request.operation_id,text,restart_recovery:true});
      }
    }
    await reconcilePublishedCreationSourceAdoption(this.dependencies.entry,request.task_session_id,signal??new AbortController().signal);
    await this.acceptCreationProgress(request.task_session_id,accept);
    if (!await this.resumeConfirmed(id,signal)) {
      const result = resumeBatch ? await this.schedule(id, () => this.continueCurrent(id,request.operation_id,signal))
        : await this.runExplicitModelRecovery(id,request.operation_id,{
        event_id:`control_${hash(request.operation_id)}`,type:"control.notice",text,
      },signal);
      if (accept && result?.cause instanceof CreationModelNotDispatchedError) throw result.cause;
    }
    return this.publish(request.task_session_id);
  }
  private async readStoppedImageOutcome(state: CreationStateV2, taskId: TaskId, signal?: AbortSignal) {
    try {
      return await this.dependencies.entry.stoppedAssetImageOutcome(state, taskId, signal ?? new AbortController().signal);
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }
  private async readRetainedAudioSetupFailure(state: CreationStateV2, taskId: TaskId, signal?: AbortSignal) {
    try {
      return await this.dependencies.entry.retainedAudioSetupFailure(state, taskId, signal ?? new AbortController().signal);
    } catch {
      // Missing optional recovery evidence leaves the original run visible.
      signal?.throwIfAborted();
      return undefined;
    }
  }
  private completionPending(state: CreationStateV2, operation: CreationStateV2["operations"][number]): boolean {
    if (!operation.dispatched_at || operation.cancel_requested_at) return false;
    if (["dispatched", "running", "unknown"].includes(operation.status)) return true;
    if (operation.status !== "succeeded" || operation.outcome?.status !== "succeeded") return false;
    if (operation.capability === "creation.compose" && operation.outcome.stage_preview) return false;
    const receipt = state.receipts.find(row => row.operation_id === `adopt_${hash(operation.id)}`);
    if (operation.capability === "series-production") {
      return !receipt && state.document.work_kind === "series" && state.document.revision === operation.document_revision &&
        operation.provider_id === "desktop_pipeline" && operation.provider_receipt !== undefined &&
        operation.outcome.provider_receipt === operation.provider_receipt && operation.outcome.results?.length === 1 &&
        operation.outcome.results[0]?.task_id === operation.provider_receipt;
    }
    if (!operation.outcome.artifacts.length) return false;
    if (!receipt) return state.document.revision === operation.document_revision || state.production_phase?.proof.pipeline_operation_id === operation.id;
    if (!this.dependencies.entry.dependencies.quality || receipt.document_revision !== state.document.revision) return false;
    const video = operation.outcome.artifacts.find(ref => ref.kind === "video");
    if (!video || !state.document.artifacts.some(row => canonicalJson(row.content) === canonicalJson(video))) return false;
    // This is only a scheduling hint. The original publication is authenticated by
    // the controller's completion hook and again by the quality projection below.
    return state.current_quality?.document_revision !== state.document.revision || canonicalJson(state.current_quality.output) !== canonicalJson(video);
  }
  private async reopenFinalizedComposition(task: TaskSessionV1, state: CreationStateV2 | undefined) {
    const { entry, ownership } = this.dependencies, taskId = task.run_task_ids.at(-1);
    if (!entry.dependencies.finalizedComposition || !taskId || ownership?.currentSignal() || this.#automaticRecovery.signal.aborted) return false;
    const pending = this.#finalizedReplays.get(taskId);
    if (pending) return pending;
    if (!state?.operations.some(op => op.capability === "creation.compose" && this.completionPending(state, op))) return false;
    const now = this.dependencies.clock.now().getTime();
    for (const [id, expires] of this.#finalizedRetryAfter) if (expires <= now) this.#finalizedRetryAfter.delete(id);
    if (this.#finalizedRetryAfter.has(taskId)) return false;
    const replay = entry.dependencies.tasks.loadRun(taskId).then(async run => {
      if (!run || !isStoppedCompositionRun(run)) return false;
      const result = await recoverFinalizedComposition(entry, task.task_session_id, taskId, this.#automaticRecovery.signal);
      if (result !== "retry_later") return result;
      // A broken publication must not append resumed/failed on every detail refresh.
      this.#finalizedRetryAfter.set(taskId, this.dependencies.clock.now().getTime() + 30_000);
      return false;
    })
      // A busy owner or unavailable proof leaves the failed run inspectable.
      .catch(() => false)
      .finally(() => this.#finalizedReplays.delete(taskId));
    this.#finalizedReplays.set(taskId, replay);
    return replay;
  }
  private async reconcileAbandonedAnalysis(metadata:TaskSessionV1, operation:CreationStateV2["operations"][number], taskId:TaskId, signal?:AbortSignal) {
    const {entry,ownership}=this.dependencies,id=metadata.task_session_id;
    if(this.#activeContinuations.has(id)||this.#resuming.has(id)||this.#planningRuns.has(id))return false;
    const head=await entry.journal.readHead(id);
    const status=head?.continuation?.status;
    const yielded=Boolean(status==="yielded"&&operation.status==="failed"&&ownership);
    if(status!=="active"&&!yielded)return false;
    const settle=async(active:AbortSignal)=>{
      const latest=await this.required(id),state=await entry.sessions.get(id),cursor=(await entry.journal.readHead(id))?.continuation;
      const current=state?.operations.at(-1),admission=await entry.admissions.get(operation.id),run=await entry.dependencies.tasks.loadRun(taskId);
      if(latest.run_task_ids.at(-1)!==taskId||!state||current?.id!==operation.id||!current.dispatched_at||current.cancel_requested_at||
         !["dispatched","running","unknown","succeeded","failed"].includes(current.status)||
         current.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched")||
         !admission||admission.task_session_id!==id||admission.task_id!==taskId||admission.source.kind!=="stage"||
         "kind" in admission.request||admission.request.pipeline_id!=="asset.analysis"||
         intentDigest(state.document)!==intentDigest(admission.document)||!cursor||cursor.status!==status||
         cursor.continuation_id!==admission.source.continuation_id||cursor.active_request||cursor.conversation||
         (cursor.active_action&&cursor.active_action.operation_id!==current.id)||
         !run||run.task_id!==taskId||run.pipeline_id!==admission.request.pipeline_id||run.pipeline_version!==admission.request.pipeline_version||
         run.origin?.kind!=="creation"||run.origin.operation_id!==current.id||run.origin.task_session_id!==id||
         (run.status!=="completed"&&(run.status!=="failed"||run.error?.retryable!==false)))return false;
      const terminal=(await entry.dependencies.events?.read(taskId))?.findLast(row=>row.kind==="pipeline"&&["pipeline.completed","pipeline.failed","pipeline.cancelled"].includes(row.event.type));
      if(terminal?.kind!=="pipeline"||(run.status==="completed"?terminal.event.type!=="pipeline.completed":
         terminal.event.type!=="pipeline.failed"||intentDigest(terminal.event.error)!==intentDigest(run.error)))return false;
      const owner=entry.recoveryAdmission(),activeSignal=owner?AbortSignal.any([active,owner.signal]):active;
      const verify=async()=>{activeSignal.throwIfAborted();await checkCreationCommitAdmission(owner);};
      await verify();
      const outcome=await entry.lookup(admission),expected=run.status==="completed"?"succeeded":"failed";
      if(outcome.status!==expected)return false;
      if(yielded){
        if(!owner||!state.pending_continuity_analysis||current.status!=="failed"||outcome.status!=="failed"||
           outcome.provider_receipt!==taskId||current.outcome?.status!=="failed"||intentDigest(current.outcome)!==intentDigest(outcome))return false;
        const stage=new DesktopCreationLiveStage(entry,undefined,admission.source.continuation_id);
        return stage.recoverYieldedContinuityFailure(admission,activeSignal,verify);
      }
      const reconciled=await entry.controller.reconcileSubmitted(id,current.id,{signal:activeSignal,verify,...(owner?.assertActive?{assertActive:owner.assertActive}:{})});
      if(reconciled.status!==expected||reconciled.outcome?.status!==expected||intentDigest(reconciled.outcome)!==intentDigest(outcome))return false;
      if(state.pending_continuity_analysis){
        const stage=new DesktopCreationLiveStage(entry,undefined,admission.source.continuation_id);
        if(expected==="failed")await stage.settled(current.id,activeSignal);
        else await stage.project(current.id,activeSignal);
      }
      const finished=await finishNativeCreationCompletion(entry,id,()=>this.dependencies.clock.now().toISOString(),activeSignal,{operationId:current.id,verify});
      return finished||(await entry.sessions.get(id))?.revision!==state.revision;
    };
    try {
      const active=signal??new AbortController().signal;
      return ownership?await ownership.withSession(id,active,settle):await settle(active);
    } catch(error) {
      if(error&&typeof error==="object"&&"code" in error&&error.code==="EXECUTION_BUSY")return false;
      throw error;
    }
  }
  private async reconcileCompleted(metadata: TaskSessionV1, state: CreationStateV2 | undefined, signal?: AbortSignal, recoverAbandonedAnalysis=false): Promise<boolean> {
    const { entry, ownership } = this.dependencies;
    // The live original lifetime owns its completion. Reads only settle an abandoned,
    // already-completed kernel result after acquiring this session's current OS lease.
    if (!state||ownership?.currentSignal()) return false;
    const latestTaskId = metadata.run_task_ids.at(-1);
    if (!latestTaskId) return false;
    const latestOperation=state.operations.at(-1);
    if(recoverAbandonedAnalysis&&latestOperation?.capability==="asset.analysis"&&
        await this.reconcileAbandonedAnalysis(metadata,latestOperation,latestTaskId,signal))return true;
    if(!state.operations.some(op=>this.completionPending(state,op)))return false;
    const historicalSeries = (owner: TaskSessionV1, current: CreationStateV2, op: CreationStateV2["operations"][number], admission: CreationAdmissionV2) =>
      current.document.work_kind === "series" && admission.document.work_kind === "series" &&
      current.document.id === admission.document.id && !admission.series_parent &&
      admission.task_session_id === owner.task_session_id && admission.scope === "project" &&
      owner.output_policy === "project" && admission.project_id === owner.project_id &&
      current.session.scope === admission.scope && current.session.project_id === admission.project_id &&
      owner.run_task_ids.includes(admission.task_id) && owner.run_task_ids.at(-1) !== admission.task_id &&
      !("kind" in admission.request) && admission.request.pipeline_id === "series-production" &&
      op.capability === "series-production" && op.provider_id === "desktop_pipeline" &&
      op.provider_receipt === admission.task_id && op.input_digest === admission.input_digest &&
      (admission.source.kind !== "stage" || op.admission_digest === admission.identity_digest) &&
      ["dispatched", "running", "unknown"].includes(op.status) &&
      !op.provider_calls?.some(call => call.status === "dispatched" || call.status === "unknown");
    let selected: CreationAdmissionV2 | undefined;
    const historical: CreationAdmissionV2[] = [];
    for (const op of state.operations) {
      if (!this.completionPending(state, op)) continue;
      const candidate = await entry.admissions.get(op.id);
      if (state.receipts.some(receipt => receipt.operation_id === `adopt_${hash(op.id)}`) && candidate && ("kind" in candidate.request || !["standard", "asset-based", "short-drama", "creation.compose"].includes(candidate.request.pipeline_id))) continue;
      if (candidate?.task_id === latestTaskId) selected = candidate;
      else if (candidate && historicalSeries(metadata, state, op, candidate)) historical.push(candidate);
    }
    let original: CreationAdmissionV2 | undefined;
    for (const candidate of [selected, ...historical.reverse()]) {
      if (candidate && (await entry.dependencies.tasks.loadRun(candidate.task_id))?.status === "completed") { original = candidate; break; }
    }
    if (!original) return false;
    if (original.task_session_id !== metadata.task_session_id) throw Error("creation_original_origin_mismatch");
    const taskId = original.task_id, olderSeries = taskId !== latestTaskId;
    const settle = async (active: AbortSignal) => {
      active.throwIfAborted();
      const latest = await this.required(metadata.task_session_id), current = await entry.sessions.get(metadata.task_session_id);
      const operation = current?.operations.find(op => op.id === original.operation_id);
      if (!current || !operation || !this.completionPending(current, operation) ||
          (olderSeries ? !historicalSeries(latest, current, operation, original) : latest.run_task_ids.at(-1) !== taskId)) return false;
      const run = await entry.dependencies.tasks.loadRun(taskId);
      if (run?.status !== "completed") return false;
      if (run.origin?.kind !== "creation" || run.origin.operation_id !== original.operation_id || run.origin.task_session_id !== original.task_session_id) throw Error("creation_original_origin_mismatch");
      if (olderSeries && (run.task_id !== taskId || "kind" in original.request || run.pipeline_id !== original.request.pipeline_id || run.pipeline_version !== original.request.pipeline_version)) throw Error("creation_original_origin_mismatch");
      active.throwIfAborted();
      const owner = entry.recoveryAdmission();
      const admission = {
        signal: owner ? AbortSignal.any([active, owner.signal]) : active,
        verify: async () => { active.throwIfAborted(); await owner?.verify(); active.throwIfAborted(); },
        ...(owner?.assertActive ? { assertActive: owner.assertActive } : {}),
      };
      // An older completion can settle its receipt, but the successor owns the work.
      if (olderSeries) await entry.controller.reconcileSubmitted(original.task_session_id, original.operation_id, admission);
      else await entry.controller.recover(original.task_session_id, original.operation_id, admission);
      active.throwIfAborted();
      return true;
    };
    try {
      if (ownership) await ownership.withSession(metadata.task_session_id, signal ?? new AbortController().signal, settle);
      else await settle(signal ?? new AbortController().signal);
      // Another original completion may win before this lease is acquired. Always
      // refresh the projection after an attempted settlement, including that race.
      return true;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EXECUTION_BUSY") return true;
      throw error;
    }
  }
  private async planningFailure(metadata:TaskSessionV1,state:CreationStateV2|undefined,events:readonly CreationJournalEventV2[],signal?:AbortSignal):Promise<ipc.TaskSessionDetailViewV1["planning_failure"]> {
    if(metadata.phase==="planning"||metadata.current_planning_operation_id)return;
    const id=metadata.agent_session_ids.at(-1);if(!id)return;
    const result=await this.dependencies.planner.get(id,signal),original=result?.original_generate;
    if(result?.agent_session_id!==id||result.status!=="failed"||!result.error||!original||original.task_session_id!==metadata.task_session_id)return;
    const attempt=await this.dependencies.entry.planning.getAttempt(original.idempotency_key);
    if(!attempt||attempt.task_session_id!==metadata.task_session_id||attempt.metadata_revision!==original.expected_revision)return;
    if(!await this.dependencies.entry.planningOriginCurrent(attempt)){
      // A saved observation can advance the journal before the Creator can explain it.
      // Keep the diagnostic visible only while the original work remains unanswered.
      if(!state||state.session.phase!=="working"||state.session.pending_review||
        state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision!==null||
        state.revision!==attempt.aggregate_revision+(state.model_calls?.length??0)-(attempt.model_call_count??0)||
        state.session.scope!==attempt.scope||state.session.project_id!==attempt.project_id||
        state.session.resource_catalog_revision!==attempt.resource_catalog_revision||intentDigest(state.document)!==intentDigest(attempt.document))return;
      const afterAttempt=events.slice(attempt.journal_revision??0);
      const observation=afterAttempt.find(event=>event.payload.type==="planning.observation");
      if(observation?.payload.type!=="planning.observation"||observation.stage!==state.session.current_stage||
        observation.payload.user_message_event_id!==events.findLast(event=>event.payload.type==="user.message")?.event_id||
        afterAttempt.some(event=>event!==observation&&event.payload.type!=="recovery.chat.message"&&event.payload.type!=="recovery.chat.reply"&&
          !(event.sequence>observation.sequence&&event.payload.type==="control.notice"&&event.payload.text.startsWith("Creation capability unavailable: "))))return;
      try { assertOriginalPlanningFeedback({...observation,payload:observation.payload},attempt,original,result); }
      catch(error) {
        if(error instanceof Error&&error.message==="creation_plan_feedback_identity_conflict")return;
        throw error;
      }
    }
    return {schema_version:1,agent_session_id:id,original_request:original,error:result.error};
  }
  private taskHistorySource() {
    const { metadata, entry, projectExists } = this.dependencies;
    return {
      sessions: metadata, journal: entry.journal,
      workspaceOwners: new FileWorkspaceOwnerStore(entry.dependencies.root),
      ...(projectExists ? { projectExists } : {}),
      inheritedArchive: async (task: TaskSessionV1) => (await this.readSeriesChildSummary(task)).archived_at,
    };
  }
  async get(raw: ipc.TaskSessionGetRequestV1, signal?: AbortSignal): Promise<ipc.TaskSessionDetailViewV1> {
    if (raw.history) {
      const request = ipc.taskSessionGetRequestSchema.parse(raw);
      return readTaskHistory(this.taskHistorySource(), request.task_session_id, request.history!, signal);
    }
    if (raw.creation_text_comparison || raw.creation_shots) {
      const request = ipc.taskSessionGetRequestSchema.parse(raw);
      const task = await this.storedSession(request.task_session_id);
      const {state} = await this.readSessionState(task);
      const text = await readCreationText(request, task, state, {
        store:this.dependencies.entry.sessions.store, root:this.dependencies.entry.dependencies.root,
        projectExists:this.dependencies.projectExists, readScreenplay:this.dependencies.readComparisonScreenplay,
      }, signal ?? new AbortController().signal);
      const current = await this.storedSession(task.task_session_id);
      if (current.project_id !== task.project_id || request.creation_shots &&
          (current.archived_at || (await this.readSeriesChildSummary(current)).archived_at)) throw conflict();
      return ipc.taskSessionDetailViewSchema.parse({
        schema_version:1, task_session_id:task.task_session_id, kind:task.kind, revision:task.revision,
        created_at:task.created_at, updated_at:task.updated_at, output_policy:task.output_policy,
        display_title:task.display_title, phase:task.phase, project_id:task.project_id,
        conversation:[], runs:[], agent_attempt_ids:[], ...text,
      });
    }
    const detail = await this.readDetail(raw,signal,"read");
    const adoption = this.dependencies.seriesAdoption;
    if (detail.archived_at || !adoption?.acceptCurrentEpisode) return detail;
    const active = signal ?? new AbortController().signal;
    const delivered = detail.creation_production?.series?.episodes;
    const candidates = detail.series_iteration?.episodes.filter(row => delivered?.some(episode =>
      episode.episode_id === row.episode_id && (episode.task_id !== row.task_id || !episode.content?.final_video))).map(row=>row.task_session_id) ?? [];
    const ownCandidate = detail.series_episode_adoption;
    if (ownCandidate?.kind === "episode" && ownCandidate.candidate && ownCandidate.candidate.status !== "adopted") {
      candidates.push(detail.task_session_id);
    }
    let repaired = false;
    for (const id of new Set(candidates)) {
      try {
        const view = id === detail.task_session_id ? ownCandidate : await adoption.read(id,active);
        if (view?.kind !== "episode" || !view.candidate || view.candidate.status === "adopted") continue;
        const parent = await this.withSeriesIteration(id,active,ownerSignal=>adoption.acceptCurrentEpisode!(id,ownerSignal),{nonblocking:true});
        if (parent) {
          repaired = true;
          await this.publish(parent,undefined,{reconcile:false});
          await this.publish(id,undefined,{reconcile:false});
        }
      } catch (error) {
        if (error instanceof Error && ["series_adoption_conflict","series_adoption_stale"].includes(error.message)) continue;
        if (!error || typeof error !== "object" || !("code" in error) || !["EXECUTION_BUSY","REVISION_CONFLICT"].includes(String(error.code))) throw error;
      }
    }
    return repaired ? this.readDetail(raw,signal,"read") : detail;
  }
  private async readCurrentOutput<T>(id: TaskSessionId, taskId: TaskId | undefined, signal: AbortSignal, read: (active: AbortSignal) => Promise<T>): Promise<T> {
    const ownership = this.dependencies.ownership;
    // A list refresh has no producer lifetime. Quality and assessment readers
    // both authenticate the saved publication, so each retains its exact session
    // and output task, including reads during an existing local generation.
    return ownership
      ? ownership.withSessionControl(id, signal, active => taskId ? ownership.withTaskControl(taskId, active, read) : read(active))
      : read(signal);
  }
  private async readSessionState(metadata: TaskSessionV1) {
    const historical = await this.dependencies.entry.sessions.store.getHistorical?.(metadata.task_session_id);
    const state = historical ? undefined : await this.dependencies.entry.sessions.get(metadata.task_session_id);
    // Project ownership is independent from the destination chosen for output.
    const scope = taskOwnershipScope(metadata).kind;
    const owner=state?.session??historical?.session;
    if (owner && (owner.task_session_id !== metadata.task_session_id || owner.scope !== scope || owner.project_id !== metadata.project_id)) throw Error("task_session_original_scope_mismatch");
    return { historical, state };
  }
  private async hasOriginalBatchDraft(metadata: TaskSessionV1): Promise<boolean> {
    if (metadata.manual_draft?.kind === "batch") return true;
    if (metadata.kind !== "agent" || !metadata.creation_intent_activation) return false;
    // The active Agent metadata no longer carries the manual editor draft.
    const initialization = await this.dependencies.entry.initializations.get(metadata.task_session_id);
    if (initialization?.kind !== "manual" || initialization.manual_draft?.kind !== "batch" ||
        initialization.project_id !== metadata.project_id || initialization.output_policy !== metadata.output_policy) return false;
    const { schema_version: _schema, created_at: _created, identity_digest, ...input } = initialization;
    return identity_digest === intentDigest(input);
  }
  private async readRunSummary(metadata: TaskSessionV1, index: number): Promise<{summary: ipc.TaskSessionRunSummaryV1; terminalRunTime?: string; interruptedComposition?: string}> {
    const task_id = metadata.run_task_ids[index]!;
    const run = await this.dependencies.entry.dependencies.tasks.loadRun(task_id);
    if (run && (run.task_id !== task_id || run.origin?.kind === "creation" && run.origin.task_session_id !== metadata.task_session_id)) throw Error("task_session_original_run_mismatch");
    const batchOwner = !run && await this.hasOriginalBatchDraft(metadata);
    const activity = batchOwner ? this.#batchActivities.get(task_id) : undefined;
    const rawSummary = batchOwner && !activity ? await this.dependencies.batches?.load(task_id) : undefined;
    const summary = rawSummary ? batchCreateOutputSchema.parse(rawSummary) : undefined;
    if (summary && summary.batch_id !== task_id) throw Error("task_session_original_batch_mismatch");
    const batchStatus = activity ? activity.phase === "cancelling" ? "running" as const : activity.phase : summary ? summary.counts.cancelled + summary.counts.not_started > 0 ? "cancelled" as const : "completed" as const : undefined;
    const runSummary: ipc.TaskSessionRunSummaryV1 = {
      task_id,
      ordinal: index + 1,
      selected: index === metadata.run_task_ids.length - 1,
      status: run?.status === "interrupted" ? "failed" : run?.status === "pending" ? "queued" : run?.status ?? batchStatus ?? "queued",
      artifact_available: run?.status === "completed",
      updated_at: metadata.updated_at,
    };
    const terminal = run && ["completed", "failed", "interrupted", "cancelled"].includes(run.status);
    return {summary: runSummary, ...(terminal ? {terminalRunTime: run.updated_at} : {}),
      ...(run?.status === "interrupted" && run.pipeline_id === "creation.compose" && run.origin?.kind === "creation"
        ? {interruptedComposition: run.origin.operation_id} : {})};
  }
  private async showCurrentPlan(metadata: TaskSessionV1, state: CreationStateV2 | undefined, activeIntent: Awaited<ReturnType<typeof currentCreationIntent>>): Promise<boolean> {
    if (!metadata.current_agent_session_id) return false;
    // Journal revisions count events, including the current intent activation.
    const currentIntentPlan = (revision: number | null | undefined) => !activeIntent || (revision ?? 0) > activeIntent.activation.sequence;
    const bound = await this.dependencies.entry.planning.getBinding(metadata.current_agent_session_id);
    if (bound !== undefined && bound.attempt.task_session_id === metadata.task_session_id && currentIntentPlan(bound.attempt.journal_revision) && await this.dependencies.entry.planningOriginCurrent(bound.attempt) && (await this.dependencies.planner.get(metadata.current_agent_session_id))?.plan !== undefined) return true;
    for (const op of state?.operations ?? []) {
      const admission = await this.dependencies.entry.admissions.get(op.id);
      if (admission?.task_session_id === metadata.task_session_id && admission.source.kind === "approved_plan" && admission.source.bundle.agent_session_id === metadata.current_agent_session_id && currentIntentPlan(bound?.attempt.journal_revision ?? admission.intent_journal_revision)) return true;
    }
    return false;
  }
  private async readOriginalSeriesChild(metadata: TaskSessionV1): Promise<OriginalSeriesChild | undefined> {
    // Native child sessions start with their derived run. Later runs leave its ownership intact.
    const [originalRunId] = metadata.run_task_ids;
    if (!metadata.project_id || !originalRunId) return undefined;
    const { entry } = this.dependencies;
    const child = await readSeriesEvidence(() => entry.admissions.getForTask(originalRunId));
    const proof = child?.series_parent;
    if (!proof || child.task_session_id !== metadata.task_session_id || child.project_id !== metadata.project_id ||
        proof.task_id === originalRunId || proof.plan.task_id !== proof.task_id || "kind" in child.request ||
        child.identity_digest !== intentDigest(creationAdmissionIdentity(child))) return undefined;
    const expected = await seriesChildIdentity(proof.identity_digest, proof.node_id);
    if (expected.task_id !== originalRunId || expected.task_session_id !== metadata.task_session_id ||
        expected.operation_id !== child.operation_id) return undefined;
    return {proof, pipelineId: child.request.pipeline_id};
  }

  private async readSeriesParent(metadata: TaskSessionV1, child: OriginalSeriesChild) {
    const { entry, metadata: sessions } = this.dependencies;
    const { proof } = child;
    const parent = await readSeriesEvidence(() => entry.admissions.get(proof.operation_id));
    const input = seriesRootInput(parent, proof.task_id, metadata.project_id);
    if (!parent || !input || parent.identity_digest !== proof.identity_digest || parent.task_session_id === metadata.task_session_id) return undefined;
    const parentSession = await readSeriesEvidence(() => sessions.get(parent.task_session_id));
    if (!parentSession || parentSession.project_id !== metadata.project_id) return undefined;
    const ordinal = parentSession.run_task_ids.indexOf(parent.task_id) + 1;
    if (!ordinal) return undefined;
    return {session: parentSession, ordinal, input};
  }

  private async readSeriesChildSummary(metadata: TaskSessionV1): Promise<Pick<ipc.TaskSessionSummaryViewV1, "parent_task_session_id" | "series_child" | "archived_at">> {
    const child = await this.readOriginalSeriesChild(metadata);
    if (!child) return {};
    const parent = await this.readSeriesParent(metadata, child);
    const seriesId = parent && child.pipelineId === "short-drama" ? episodeSeriesId(parent.input, child.proof.node_id) : undefined;
    const seriesChild: ipc.TaskSessionSummaryViewV1["series_child"] = seriesId && parent
      ? {kind: "episode", series_id: seriesId, node_id: child.proof.node_id, parent_run_ordinal: parent.ordinal}
      : child.pipelineId === "asset-preparation" && child.proof.node_id === "shared_assets" ? {kind: "shared-assets"} : undefined;
    return {
      ...(parent ? {parent_task_session_id: parent.session.task_session_id} : {}),
      ...(parent?.session.archived_at ? {archived_at: parent.session.archived_at} : {}),
      ...(seriesChild ? {series_child: seriesChild} : {}),
    };
  }

  private async readEpisodeVersion(parent: TaskSessionV1, taskId: TaskId, seriesId: string, nodeId: string) {
    const { entry, metadata: sessions } = this.dependencies;
    const root = await readSeriesEvidence(() => entry.originalAdmission(taskId));
    const input = seriesRootInput(root, taskId, parent.project_id);
    if (!root || !input || root.task_session_id !== parent.task_session_id || episodeSeriesId(input, nodeId) !== seriesId) return undefined;

    const {task_session_id} = await seriesChildIdentity(root.identity_digest, nodeId);
    const version = await readSeriesEvidence(() => sessions.get(task_session_id));
    if (!version || version.task_session_id !== task_session_id || version.project_id !== parent.project_id) return undefined;
    const retained = await this.readOriginalSeriesChild(version);
    if (retained?.pipelineId === "short-drama" && retained.proof.task_id === root.task_id &&
        retained.proof.operation_id === root.operation_id && retained.proof.identity_digest === root.identity_digest &&
        retained.proof.node_id === nodeId) return version;
    return undefined;
  }

  private async readSeriesDetail(metadata: TaskSessionV1, includeVersions: boolean, signal?: AbortSignal):
    Promise<Pick<ipc.TaskSessionDetailViewV1, "parent_task_session_id" | "series_episode_versions">> {
    const child = await this.readOriginalSeriesChild(metadata);
    if (!child) return {};
    const parent = await this.readSeriesParent(metadata, child);
    const owner = parent ? {parent_task_session_id: parent.session.task_session_id} : {};
    if (!includeVersions || child.pipelineId !== "short-drama") return owner;
    const seriesId = parent && episodeSeriesId(parent.input, child.proof.node_id);
    if (!parent || !seriesId) return {...owner, series_episode_versions: []};

    const versions = new Set<TaskSessionId>();
    for (const taskId of parent.session.run_task_ids) {
      signal?.throwIfAborted();
      if (taskId === child.proof.task_id) {
        versions.add(metadata.task_session_id);
        continue;
      }
      const version = await this.readEpisodeVersion(parent.session, taskId, seriesId, child.proof.node_id);
      if (version) versions.add(version.task_session_id);
    }
    return {...owner, series_episode_versions: [...versions].map(task_session_id => ({task_session_id}))};
  }

  private async readLatestEpisode(summary: TaskSessionSummary, latest: Map<string, TaskSessionSummary>,
    iterations: Map<TaskSessionId,Awaited<ReturnType<DesktopCreationEntry["readSeriesIteration"]>>>, signal?: AbortSignal) {
    const {parent_task_session_id, series_child} = summary;
    const key = episodeKey(summary);
    if (!key || !parent_task_session_id || series_child?.kind !== "episode") return undefined;
    const cached = latest.get(key);
    if (cached?.task_session_id === summary.task_session_id) return undefined;
    if (cached?.series_child?.kind === "episode" && cached.series_child.parent_run_ordinal > series_child.parent_run_ordinal) return cached;

    const parent = await readSeriesEvidence(() => this.dependencies.metadata.get(parent_task_session_id));
    if (!parent || parent.project_id !== summary.project_id) return undefined;
    const {entry,metadata} = this.dependencies;
    if (entry.dependencies.seriesIterationBaselines) {
      if (!iterations.has(parent_task_session_id)) {
        const state = await entry.sessions.get(parent_task_session_id);
        iterations.set(parent_task_session_id,state ? await entry.readSeriesIteration(state,signal) : undefined);
      }
      const baseline = iterations.get(parent_task_session_id)?.baselines.find(row=>row.original.series_parent?.node_id === series_child.node_id);
      if (baseline) {
        if (baseline.task_session_id === summary.task_session_id) return undefined;
        const version = await metadata.get(baseline.task_session_id);
        const canonical = version && await this.readSummary(version,signal);
        if (canonical && episodeKey(canonical) === key) {
          latest.set(key,canonical);
          return canonical;
        }
      }
    }
    for (let index = parent.run_task_ids.length - 1; index >= series_child.parent_run_ordinal; index -= 1) {
      signal?.throwIfAborted();
      const version = await this.readEpisodeVersion(parent, parent.run_task_ids[index]!, series_child.series_id, series_child.node_id);
      if (!version) continue;
      const current = await this.readSummary(version, signal);
      if (episodeKey(current) !== key || current.series_child?.kind !== "episode" ||
          current.series_child.parent_run_ordinal <= series_child.parent_run_ordinal ||
          current.task_session_id === summary.task_session_id) continue;
      latest.set(key, current);
      return current;
    }
    latest.set(key, summary);
    return undefined;
  }

  /** Verify all retained episodes, including earlier series runs. Only the parent
   * owns the marker, so a restore never has to rewrite a set of child records. */
  private async familySettled(parent: TaskSessionV1, signal?: AbortSignal): Promise<boolean> {
    const queue = this.seriesMessages();
    if (parent.project_id && (await queue.listPending(undefined, parent.task_session_id)).length) return false;
    for (const taskId of parent.run_task_ids) {
      signal?.throwIfAborted();
      const run = await this.dependencies.entry.dependencies.tasks.loadRun(taskId);
      if (run && ["pending", "running", "awaiting_review"].includes(run.status)) return false;
      if (!parent.project_id || run && run.pipeline_id !== "series-production") continue;
      const root = await this.dependencies.entry.originalAdmission(taskId);
      const input = seriesRootInput(root, taskId, parent.project_id);
      if (!root || !input || root.task_session_id !== parent.task_session_id) continue;
      const nodes = ["shared_assets"];
      if (Array.isArray(input.requested_episode_ids)) {
        for (const id of input.requested_episode_ids) nodes.push(`episode_${intentDigest(id).slice(0, 40)}`);
      }
      for (const node of nodes) {
        const identity = await seriesChildIdentity(root.identity_digest, node);
        const child = await this.dependencies.metadata.get(identity.task_session_id);
        if (!child) continue;
        const summary = await this.readSummary(child, signal, true);
        if (summary.parent_task_session_id !== parent.task_session_id || !summary.can_archive) return false;
        if ((await queue.listPending(undefined, child.task_session_id)).length) return false;
      }
    }
    signal?.throwIfAborted();
    return true;
  }
  private async readSummary(stored: TaskSessionV1, signal?: AbortSignal, checkingFamily = false): Promise<TaskSessionSummary> {
    signal?.throwIfAborted();
    const metadata = await this.reviewableSession(stored);
    const { state } = await this.readSessionState(metadata);
    const boundary = metadata.kind === "agent" && state
      ? await this.dependencies.entry.journal.readActivityTurn(metadata.task_session_id, signal) : undefined;
    const run = metadata.run_task_ids.length ? await this.readRunSummary(metadata, metadata.run_task_ids.length - 1) : undefined;
    const latestRun = run?.summary, activityTurn = projectActivityTurn(boundary, run?.terminalRunTime);
    const seriesChild = await this.readSeriesChildSummary(metadata);
    const isActive = () => this.#activeContinuations.has(metadata.task_session_id) || this.#resuming.has(metadata.task_session_id);
    const initialPhase = projectTaskSessionPhase(metadata, state, latestRun, isActive(), false, run?.interruptedComposition);
    // Only a dormant approval row depends on fresh original plan authority.
    const showPlan = metadata.phase === "awaiting_approval" && initialPhase.phase !== "running"
      ? await this.showCurrentPlan(metadata, state, await currentCreationIntent(this.dependencies.entry, metadata.task_session_id)) : false;
    const { phase, terminalOutcome } = projectTaskSessionPhase(metadata, state, latestRun, isActive(), showPlan, run?.interruptedComposition);
    signal?.throwIfAborted();
    const summary = ipc.taskSessionSummaryViewSchema.parse({
      schema_version: 1,
      task_session_id: metadata.task_session_id,
      ...(metadata.archived_at ? {archived_at:metadata.archived_at} : {}),
      kind: metadata.kind,
      phase,
      revision: metadata.revision,
      created_at: metadata.created_at,
      updated_at: metadata.updated_at,
      display_title: metadata.display_title,
      output_policy: metadata.output_policy,
      ...(activityTurn ? {activity_turn: activityTurn} : {}),
      ...seriesChild,
      ...(metadata.project_id ? { project_id: metadata.project_id } : {}),
      ...(terminalOutcome ?? metadata.last_outcome ? { last_outcome: terminalOutcome ?? metadata.last_outcome } : {}),
      run_count: metadata.run_task_ids.length,
      // The run identifies the detail destination. Media is verified on demand there.
      ...(latestRun ? { latest_run: { ...latestRun, artifact_available: false } } : {}),
    });
    const id = metadata.task_session_id;
    if (!summary.archived_at && (checkingFamily || !summary.parent_task_session_id && !summary.series_child) &&
        settledForArchive(summary) && !stored.persistence_warning &&
        !state?.session.pending_review && !state?.pipeline_stage_review && !(state && requiresOperationReconciliation(state)) &&
        !this.#planningRuns.has(id) && !this.#localProductionResumes.has(id) &&
        !this.#recoveryChats.has(id) && !this.#seriesMessageDrains.has(id) && !isActive()) {
      summary.can_archive = true;
    }
    return summary;
  }
  private async readDetail(raw: ipc.TaskSessionGetRequestV1, signal: AbortSignal | undefined, mode: "read" | "publish" | "snapshot"): Promise<ipc.TaskSessionDetailViewV1> {
    const request = ipc.taskSessionGetRequestSchema.parse(raw);
    signal?.throwIfAborted();
    let metadata = await this.required(request.task_session_id);
    if (metadata.archived_at) mode = "snapshot";
    const originalState = await this.readSessionState(metadata);
    const historical = originalState.historical;
    let state = originalState.state;
    const interrupted = !historical && mode === "read" && !request.creation_preview && request.conversation_after_sequence === undefined &&
      await this.reconcileAbandonedComposition(metadata, state, signal);
    if (interrupted) await this.publish(request.task_session_id, undefined, { reconcile: false });
    const replayed = !historical && mode === "read" && await this.reopenFinalizedComposition(metadata, state);
    signal?.throwIfAborted();
    const reconciled = replayed || !historical && mode !== "snapshot" && await this.reconcileCompleted(metadata, state, signal,mode==="read");
    if (reconciled) {
      metadata = await this.required(request.task_session_id);
      state = await this.dependencies.entry.sessions.get(request.task_session_id);
    }
    const lastRun = metadata.run_task_ids.at(-1);
    if (mode === "read" && lastRun && state?.operations.some(operation =>
      operation.status === "unknown" && operation.outcome?.status === "unknown" && operation.provider_receipt === lastRun &&
        operation.provider_calls?.some(call => call.provider_task_id === lastRun && call.status === "failed" && call.result_ref) ||
      operation.status === "failed" && operation.outcome?.status === "failed" && operation.outcome.error?.provider_rejection &&
      operation.provider_calls?.some(call => call.provider_task_id === lastRun && call.capability === "video" && call.status === "unknown") ||
      operation.capability === "series-production" && operation.status === "failed" && operation.outcome?.status === "failed" &&
      operation.outcome.error?.code === "CONFIG_MISSING" &&
      operation.provider_receipt === lastRun && operation.provider_calls?.some(call => call.provider_task_id === lastRun && call.capability === "text" && call.status === "unknown"))) {
      const active = signal ?? new AbortController().signal;
      const settle = (ownerSignal: AbortSignal) => this.dependencies.entry.reconcileTerminalProviderFailure(request.task_session_id, lastRun, ownerSignal);
      const ownership = this.dependencies.ownership;
      try {
        const settled = ownership ? await ownership.withSessionControl(request.task_session_id, active, settle) : await settle(active);
        if (settled) state = await this.dependencies.entry.sessions.get(request.task_session_id);
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EXECUTION_BUSY") throw error;
      }
    }
    const recoverySignal = signal ?? new AbortController().signal;
    let retainedAudioSetup = state && !historical && lastRun ? await this.readRetainedAudioSetupFailure(state, lastRun, recoverySignal) : undefined;
    if (mode === "read" && retainedAudioSetup && lastRun && state && state.operations.at(-1)?.status !== "failed") {
      const stoppedState = state, proof = retainedAudioSetup;
      const settle = (ownerSignal: AbortSignal) => this.dependencies.entry.reconcileRetainedAudioSetupFailure(stoppedState, lastRun, proof, ownerSignal);
      const ownership = this.dependencies.ownership;
      try {
        const settled = ownership ? await ownership.withSessionControl(request.task_session_id, recoverySignal, settle) : await settle(recoverySignal);
        if (settled.status === "failed") state = await this.dependencies.entry.sessions.get(request.task_session_id);
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || !["EXECUTION_BUSY", "REVISION_CONFLICT"].includes(String(error.code))) throw error;
        state = await this.dependencies.entry.sessions.get(request.task_session_id);
        if (state?.revision !== stoppedState.revision) retainedAudioSetup = state ? await this.readRetainedAudioSetupFailure(state, lastRun, recoverySignal) : undefined;
      }
    }
    let preview: import("@onepix/domain").PreviewRef | undefined;
    if (request.creation_preview) {
      const wanted=request.creation_preview;
      if(!state)throw conflict();
      const producingDocument=await this.dependencies.entry.sessions.store.getDocument(request.task_session_id,wanted.document_revision);
      if(!producingDocument || producingDocument.id!==state.document.id)throw Error("creation_preview_unavailable");
      const knownPhase=await this.dependencies.entry.dependencies.phasePreview?.(request.task_session_id,wanted.document_revision,wanted.artifact,signal??new AbortController().signal)??false;
      const knownProduction=await this.dependencies.entry.dependencies.productionView?.verifyPreview(request.task_session_id,wanted.document_revision,wanted.artifact,signal??new AbortController().signal)??false;
      const known=knownPhase||knownProduction||producingDocument.artifacts.some(artifact=>typeof artifact.content!=="string"&&artifact.content!==undefined&&canonicalJson(artifact.content)===canonicalJson(wanted.artifact));
      if((!known&&!await resolveCreationWorkspaceArtifact({root:this.dependencies.entry.dependencies.root,tasksRoot:this.dependencies.entry.dependencies.sourceTasksRoot,sessions:this.dependencies.entry.sessions.store,artifacts:this.dependencies.entry.dependencies.artifacts},request.task_session_id,wanted.artifact))||!this.dependencies.preview)throw Error("creation_preview_unavailable");
      preview=await this.dependencies.preview(request.task_session_id,wanted.artifact,wanted.document_revision);
    }
    const phaseProof=state?.production_phase?.proof;
    const phaseRun=phaseProof?await this.dependencies.entry.dependencies.tasks.loadRun(phaseProof.task_id):undefined;
    let unavailablePhase=false;
    if(phaseProof&&phaseRun&&["failed","cancelled","interrupted"].includes(phaseRun.status)){
      const admission=await this.dependencies.entry.originalAdmission(phaseProof.task_id);
      if(!admission||admission.task_session_id!==request.task_session_id||admission.operation_id!==phaseProof.pipeline_operation_id)throw Error("creation_phase_original_owner_mismatch");
      unavailablePhase=true;
    }
    // A terminal status remains readable when a prior live-only phase preview
    // cannot be offered. Explicit preview requests above still authenticate it.
    let unavailableQuality=false;
    const qualityTask=state?.current_quality?.output.task_id;
    if(state&&qualityTask){
      const qualityRun=qualityTask===phaseProof?.task_id?phaseRun:await this.dependencies.entry.dependencies.tasks.loadRun(qualityTask);
      if(qualityRun&&["failed","cancelled","interrupted"].includes(qualityRun.status)){
        const admission=await this.dependencies.entry.originalAdmission(qualityTask);
        if(!admission||admission.task_id!==qualityTask||admission.task_session_id!==request.task_session_id||admission.scope!==state.session.scope||admission.project_id!==state.session.project_id||admission.document.id!==state.document.id||qualityRun.task_id!==qualityTask||qualityRun.origin?.kind!=="creation"||qualityRun.origin.task_session_id!==request.task_session_id||qualityRun.origin.operation_id!==admission.operation_id)throw Error("creation_quality_original_owner_mismatch");
        unavailableQuality=true;
      }
    }
    const quality=this.dependencies.entry.dependencies.quality,assessments=this.dependencies.entry.dependencies.assessments;
    const verifiedQuality=state?.current_quality&&!unavailableQuality&&quality?await this.readCurrentOutput(request.task_session_id,state.current_quality.output.task_id,signal??new AbortController().signal,active=>quality.current(request.task_session_id,active)):undefined;
    const phasePreview=state?.production_phase?.preview;
    const verifiedPhasePreview=!unavailablePhase&&state&&phasePreview&&await this.dependencies.entry.dependencies.phasePreview?.(request.task_session_id,state.document.revision,phasePreview,signal??new AbortController().signal)?phasePreview:undefined;
    // The store has already reduced and authenticated this exact prefix. Use the
    // same reverse lifecycle lookup as the sidebar, including settled turns
    // followed by unrelated messages. Commands still acquire their own proofs.
    const {head:intentHead,events}=await this.dependencies.entry.journal.snapshot(request.task_session_id);
    let boundary: AgentActivityBoundary | undefined;
    if (metadata.kind === "agent" && state && intentHead?.continuation) {
      for (let index=events.length-1;index>=0;index--) {
        const event=events[index]!;
        const turn=creationActivityTurn(intentHead,event);
        if (turn) { boundary={turn,timestamp:event.timestamp}; break; }
      }
    }
    const sourceViews=state?await creationSourceViews(this.dependencies.entry.dependencies.root,state,events,this.dependencies.entry.dependencies.artifacts):undefined;
    const conversationPage = await new CreationConversationReader({visit:async (_id, visit) => { for (const event of events) visit(event); }}).page(request.task_session_id, {
      ...(request.conversation_latest ? { latest: true } : {}),
      ...(request.conversation_before_sequence !== undefined ? { before_sequence: request.conversation_before_sequence } : {}),
      ...(request.conversation_after_sequence !== undefined ? { after_sequence: request.conversation_after_sequence } : {}),
      limit: request.conversation_page_size ?? 50,
    });
    const conversation = conversationPage.items;
    const activeIntent=await resolveActivatedCreationIntentFromEvents({
      root:this.dependencies.entry.dependencies.root,
      journal:this.dependencies.entry.journal,
      initializations:this.dependencies.entry.initializations,
      admissions:this.dependencies.entry.admissions,
    },request.task_session_id,events);
    const showPlan = await this.showCurrentPlan(metadata, state, activeIntent);
    const plan = showPlan && metadata.current_agent_session_id ? (await this.dependencies.planner.get(metadata.current_agent_session_id, signal))?.plan : undefined;
    const pendingPlanning=!historical&&metadata.phase==="planning"&&metadata.current_planning_operation_id?await this.dependencies.entry.planning.getAttempt(metadata.current_planning_operation_id):undefined;
    const planning_failure=!historical&&!plan?await this.planningFailure(metadata,state,events,signal):undefined;
    const runRecords = await Promise.all(metadata.run_task_ids.map((_task_id, index) => this.readRunSummary(metadata, index)));
    const runs = runRecords.map(record => record.summary);
    const imageOutcome = !historical && state && lastRun && runs.some(run => run.task_id === lastRun && run.status === "failed")
      ? await this.readStoppedImageOutcome(state, lastRun, signal)
      : undefined;
    const activityTurn = projectActivityTurn(boundary, runRecords.at(-1)?.terminalRunTime);
    const latestCompleted = runs.findLast(run => run.status === "completed" && run.artifact_available);
    const outputReceipt = latestCompleted && await this.dependencies.outputIntents?.load(latestCompleted.task_id).catch(() => undefined);
    const outputScope = metadata.output_policy;
    const outputProjectId = outputScope === "global" ? GLOBAL_OUTPUT_PROJECT_ID : metadata.project_id;
    const committedOutputOwner = outputReceipt?.state === "committed" && outputReceipt.task_id === latestCompleted?.task_id &&
      outputReceipt.project_id === outputProjectId ? outputReceipt.output_owner_task_id : undefined;
    const fileScope = taskOwnershipScope(metadata);
    let workspaceOutputOwner = outputScope === fileScope.kind ? committedOutputOwner : undefined;
    const {
      creation_intent_activation: _activation,
      agent_session_ids: _agents,
      current_agent_session_id: _current,
      current_planning_operation_id: _planning,
      run_task_ids: _runs,
      ...display
    } = metadata;
    const { phase, terminalOutcome } = projectTaskSessionPhase(metadata, state, runs.at(-1),
      this.#activeContinuations.has(request.task_session_id)||this.#resuming.has(request.task_session_id)||this.#localProductionResumes.has(request.task_session_id),
      showPlan, runRecords.at(-1)?.interruptedComposition);
    const initialization=await this.dependencies.entry.initializations.get(request.task_session_id);
    if (workspaceOutputOwner === undefined && state) {
      const owner = await new FileWorkspaceOwnerStore(this.dependencies.entry.dependencies.root).get(metadata.task_session_id).catch(() => undefined);
      if (owner && sameResourceScope(owner.scope, fileScope)) {
        const original = owner.source === "initialization" ? initialization
          : await this.dependencies.entry.admissions.get(owner.source_operation_id).catch(() => undefined);
        if (original?.task_session_id === metadata.task_session_id && original.operation_id === owner.source_operation_id &&
            original.identity_digest === owner.original_sha256 && original.document.id === state.document.id &&
            original.scope === state.session.scope && original.project_id === metadata.project_id &&
            (!("task_id" in original) || original.task_id === owner.task_id)) workspaceOutputOwner = owner.task_id;
      }
    }
    const outputOwner = workspaceOutputOwner ?? committedOutputOwner;
    const outputOwnerScope = workspaceOutputOwner === undefined ? outputScope : fileScope.kind;
    const originalBudget=state?.parent_allowance ?? activeIntent?.grant.budget ?? initialization?.budget ?? (state?.operations.at(-1) ? (await this.dependencies.entry.admissions.get(state.operations.at(-1)!.id))?.budget : undefined);
    let originalCapabilities=activeIntent?.grant.creation_authorization.capabilities??initialization?.creation_authorization?.capabilities;
    let originalAnalysis=(activeIntent?.grant??initialization)?.analysis_scope;
    if(!originalCapabilities&&!activeIntent){
      for(const operation of state?.operations??[]){
        const admission=await this.dependencies.entry.admissions.get(operation.id);
        if(!admission)continue;
        const capabilities=ipc.taskSessionDetailViewSchema.shape.creation_capabilities.safeParse("kind" in admission.request?undefined:[admission.request.pipeline_id,...(admission.analysis_scope&&admission.request.pipeline_id!=="asset.analysis"?["asset.analysis"]:[])]);
        originalCapabilities=capabilities.success?capabilities.data:undefined;
        originalAnalysis=admission.analysis_scope;
        break;
      }
    }
    const analysisAuthority=activeIntent?.grant??initialization;
    const cancelledIntent=events.some(event=>event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."&&event.sequence>(activeIntent?.activation.sequence??-1));
    const continuation=intentHead?.continuation;
    // A successor grant may already be accepted while its continuation is being prepared.
    // Only a quarantined pin belonging to the current grant requires another user intent.
    const quarantinedModelPin=!historical&&state!==undefined&&continuation!==undefined&&
      (!activeIntent||events.some(event=>event.sequence>activeIntent.activation.sequence&&event.payload.type==="continuation.start"&&event.payload.continuation_id===continuation.continuation_id))&&
      await FileCreationModelPinStore.isQuarantined(this.dependencies.entry.dependencies.root,request.task_session_id,continuation.continuation_id);
    const creation_intent_required=Boolean(retainedAudioSetup||cancelledIntent||quarantinedModelPin||analysisAuthority&&intentDigest(metadata.agent_composition??null)!==intentDigest(analysisAuthority.agent_composition??null));
    const supersededImageOperations = state && supersededFailedImageOperations(state,activeIntent?.grant.isolated_cloud_operation);
    const needsIntentReconciliation=creation_intent_required&&state&&(requiresOperationReconciliation(state,supersededImageOperations)||requiresContinuationReconciliation(intentHead?.continuation,events));
    const unadmittedAction=needsIntentReconciliation&&!historical&&!this.#activeContinuations.has(request.task_session_id)&&!this.#resuming.has(request.task_session_id)&&!this.#planningRuns.has(request.task_session_id)?await cancelledUnadmittedPipeline(this.dependencies.entry,request.task_session_id)??await cancelledUnadmittedAssetAdoption(this.dependencies.entry,request.task_session_id)??await cancelledAdmittedPipeline(this.dependencies.entry,request.task_session_id):undefined;
    const stoppedComposition=needsIntentReconciliation&&!historical&&!unadmittedAction?await this.readCancelledLocalComposition(request.task_session_id):undefined;
    const canSettleLocalComposition=stoppedComposition&&state?.revision===stoppedComposition.state.revision&&
      intentHead?.revision===stoppedComposition.head.revision&&
      !requiresOperationReconciliation(state,supersededImageOperations,stoppedComposition.admission.operation_id)&&
      !requiresContinuationReconciliation(continuation,events,stoppedComposition.action.event_id);
    const creation_intent_blocked=needsIntentReconciliation&&!unadmittedAction&&!canSettleLocalComposition?"reconciliation_required" as const:undefined;
    const originalSelection=analysisAuthority?.resource_selection_intent;
    const expectedStyleBindings=originalSelection?creationStyleBindingsFromIntent(originalSelection):[];
    let initializationReady=expectedStyleBindings.length===0;
    if(!initializationReady&&!creation_intent_required&&activeIntent?.grant.retained_resource_readiness){const owner=await authenticateCreationPreparationOwner(this.dependencies.entry,this.dependencies.metadata,metadata,signal??new AbortController().signal);initializationReady=owner.adopted;}
    if(!initializationReady&&state&&analysisAuthority){
      const operation=activeIntent?`intent_readiness_${intentDigest(activeIntent.grant.operation_id).slice(0,40)}`:`readiness_bind_${intentDigest(request.task_session_id).slice(0,40)}`;
      const receipt=state.receipts.find(item=>item.operation_id===operation);
      if(receipt){
        const document=await this.dependencies.entry.sessions.store.getDocument(request.task_session_id,receipt.document_revision);
        if(!document||receipt.command_identity!==intentDigest({kind:"revise_document",task_session_id:request.task_session_id,operation_id:operation,document})||!creationStyleBindingsCoverIntent(document.resource_bindings,originalSelection!))throw Error("creation_initialization_readiness_receipt_mismatch");
        initializationReady=true;
      }
    }
    const creation_readiness={schema_version:1 as const,status:initializationReady?"ready" as const:"resource_preparation_pending" as const,issues:initializationReady?[]:["style:preparation_pending:original rendering readiness is unavailable; ordinary maintenance may continue" as const]};
    const policy = state?.session.execution_policy;
    const canPlan = state && metadata.kind === "agent" && !historical && !plan && !pendingPlanning &&
      ["conversing", "idle", "draft"].includes(phase) && state.session.phase === "working" && !state.session.pending_review &&
      policy?.mode === "plan_review" && policy.approved_plan_revision === null;
    const planningReply = state && canPlan && !creation_intent_required && initializationReady &&
      !planning_failure && !metadata.current_planning_operation_id && !metadata.current_agent_session_id &&
      continuation?.status === "yielded" && !continuation.conversation &&
      !requiresOperationReconciliation(state, supersededImageOperations) && !requiresContinuationReconciliation(continuation, events)
      ? currentCreationPlanningReply(events, state.document.revision, state.session.current_stage) : undefined;
    const planningReady = planningReply ? {
      reply_sequence: planningReply.response.sequence,
      user_event_id: planningReply.user.event_id,
      request: {
        schema_version: 1 as const,
        task_session_id: metadata.task_session_id,
        expected_revision: metadata.revision,
        idempotency_key: `task_session_operation_${hash(["planning-ready", metadata.task_session_id, metadata.revision, planningReply.response.event_id]).slice(0, 26)}`
      }
    } : null;
    const retryEvent=events.findLast(creationExecutionEvent);
    const retryPayload=retryEvent?.payload;
    const retryFailure=state&&canPlan&&!creation_intent_required&&initializationReady&&retryPayload?.type==="planning.retry"&&
      retryPayload.metadata_revision===metadata.revision&&retryPayload.expected_revision===state.revision
      ? await this.retryableSeriesPlanningFailure(metadata,state,intentHead,events,signal) : undefined;
    const planningRetry=retryFailure&&retryPayload?.type==="planning.retry"&&retryPayload.failure_event_id===retryFailure.event_id&&retryEvent
      ? {sequence:retryEvent.sequence,request:{schema_version:1 as const,task_session_id:metadata.task_session_id,expected_revision:metadata.revision,
        idempotency_key:seriesPlanningRetryOperationId(retryEvent)}}
      : undefined;
    const styleObservation=currentCreationResourceChoices(originalSelection).find(choice=>choice.request.kind==="exact"?choice.request.ref.kind==="style":choice.request.resource_kind==="style")?.observation;
    const styleRef=styleObservation?.selection?.ref??originalSelection?.rendering_fallback;
    const styleProvenance=styleRef&&state?.document.resource_bindings.some(binding=>canonicalJson(binding.ref)===canonicalJson(styleRef))?{ref:styleRef,source:styleObservation?.selection?(styleObservation.selection.from.kind==="exact"?"explicit" as const:"default" as const):"product_fallback" as const,automatic_context_suppressed:styleObservation?.automatic_context_suppressed??false}:undefined;
    const modelLane=intentHead?.continuation?.conversation??intentHead?.continuation;
    const modelRecovery=!historical&&modelLane?.active_request?await this.unknownModelRecoveryStatus(request.task_session_id):undefined;
    const conversationOnlyAvailable=this.dependencies.recoveryChat&&state&&!historical&&(
      creation_intent_blocked||!currentTaskComposition(metadata.agent_composition)||phase==="running"||phase==="planning"||phase==="awaiting_approval"||
      !creation_intent_required&&(requiresOperationReconciliation(state,supersededImageOperations)||
        requiresContinuationReconciliation(continuation,events)||modelRecovery?.stopped)
    )&&!await this.taskExecutionActive(metadata,state);
    const localEdit = !historical && state && !activeIntent?.grant.isolated_cloud_operation &&
      !continuation?.conversation && !continuation?.phase_feedback ? localEditCandidate(state) : undefined;
    const localEditAvailable=localEdit && runs.some(run=>run.task_id===localEdit.call.provider_task_id && run.status==="failed") &&
      (conversationOnlyAvailable || !await this.taskExecutionActive(metadata,state!));
    const confirmedResume=!historical?await this.confirmedResume(request.task_session_id,signal):undefined;
    const compositionResume=!historical&&state?.operations.at(-1)?.capability==="creation.compose"&&
      !this.#localProductionResumes.has(request.task_session_id)&&!this.#activeContinuations.has(request.task_session_id)&&!this.#resuming.has(request.task_session_id)&&!this.#planningRuns.has(request.task_session_id)&&
      (await this.localProductionResumePosition(request.task_session_id,state.document.revision))?.composition;
    const seriesDetail = await this.readSeriesDetail(metadata, mode === "read" && !request.creation_preview &&
      request.conversation_after_sequence === undefined && !request.artifact_preview_cursor &&
      !request.confirmation_cursor && !request.review_artifact_cursors, signal);
    const active = signal ?? new AbortController().signal;
    const creationAssessment = state?.current_quality && !unavailableQuality && assessments
      ? await this.readCurrentOutput(request.task_session_id, qualityTask, active, owned => assessments.current(request.task_session_id, owned))
      : undefined;
    const includeSeriesVersions = !historical && !request.creation_preview && request.conversation_after_sequence === undefined &&
      !request.artifact_preview_cursor && !request.confirmation_cursor && !request.review_artifact_cursors;
    const adoptionView = state && includeSeriesVersions && (state.document.work_kind === "series" || creationAssessment?.assessment.human.status === "pass")
      ? await this.dependencies.seriesAdoption?.read(metadata.task_session_id, active, creationAssessment)
      : undefined;
    const iteration = state && includeSeriesVersions ? await this.dependencies.entry.readSeriesIteration(state,active) : undefined;
    const seriesQueue = !historical && state ? (await this.seriesMessages().list(undefined, request.task_session_id)).flatMap(row => {
      if (row.status === "accepted") return [];
      const { message, images } = row.request.request;
      return [{ operation_id: row.operation_id, user_event_id: row.operation_id, status: row.status,
        message, ...(images?.length ? { images } : {}), timestamp: row.created_at }];
    }) : [];
    const detail = ipc.taskSessionDetailViewSchema.parse({
      ...display,
      ...seriesDetail,
      ...(seriesQueue.length ? { creation_series_queue: seriesQueue } : {}),
      ...(activityTurn ? {activity_turn: activityTurn} : {}),
      ...(adoptionView !== undefined ? {series_episode_adoption: adoptionView} : {}),
      ...(iteration ? {series_iteration:{episodes:iteration.baselines.map(({episode_id, task_session_id, task_id, work})=>
        ({episode_id, task_session_id, task_id, document_revision:work.revision}))}} : {}),
      ...(confirmedResume?{creation_resume_available:true}:{}),
      ...(compositionResume?{creation_composition_resume_available:true}:{}),
      ...(localEditAvailable?{creation_local_edit_available:true}:{}),
      ...(modelRecovery?.stopped?{creation_model_unknown_stopped:true}:{}),
      ...(modelRecovery?.retry_available?{creation_model_retry_available:true}:{}),
      creation_readiness,
      ...(metadata.kind === "agent" && state ? { creation_planning_ready: conversationOnlyAvailable?null:planningReady } : {}),
      ...(planningRetry&&!conversationOnlyAvailable?{creation_planning_retry:planningRetry}:{}),
      creation_intent_required,
      ...(creation_intent_blocked?{creation_intent_blocked}:{}),
      ...(conversationOnlyAvailable?{creation_conversation_only_available:true as const}:{}),
      ...(imageOutcome?{creation_image_outcome:imageOutcome}:{}),
      ...(sourceViews?{creation_source_links:sourceViews.links,creation_source_links_truncated:sourceViews.truncated}:{}),
      ...(styleProvenance?{creation_style_provenance:styleProvenance}:{}),
      ...(preview?{creation_preview:preview}:{}),
      ...(state?.parent_allowance?{creation_parent_allowance:state.parent_allowance}:{}),
      ...(originalAnalysis?{creation_analysis:{schema_version:1,modes:originalAnalysis.modes,limits:originalAnalysis.limits}}:{}),
      ...(originalBudget?{creation_budget:{max_calls:originalBudget.max_calls}}:{}),
      ...(originalCapabilities?{creation_capabilities:originalCapabilities}:{}),
      creation_assets:(activeIntent?.grant??initialization)?.creation_authorization?.assets??{publish_global:(activeIntent?.grant??initialization)?.local_tool_policy?.asset_publication?.write_global??false},
      phase,
      ...(terminalOutcome !== undefined ? {
        last_outcome: terminalOutcome
      } : {}),
      agent_attempt_ids: metadata.agent_session_ids,
      ...(metadata.current_agent_session_id ? {
        current_agent_attempt_id: metadata.current_agent_session_id
      } : {}),
      conversation,
      ...(conversationPage.previous_cursor !== undefined ? { conversation_previous_cursor: conversationPage.previous_cursor } : {}),
      ...(conversationPage.next_cursor !== undefined ? {
        conversation_next_cursor: conversationPage.next_cursor
      } : {}),
      runs,
      ...(outputOwner === undefined ? {} : { output_owner_task_id: outputOwner, output_owner_scope: outputOwnerScope }),
      ...(phase==="planning"&&pendingPlanning?{planning_request:{schema_version:1,task_session_id:pendingPlanning.task_session_id,expected_revision:pendingPlanning.metadata_revision,idempotency_key:pendingPlanning.operation_id},planning_status:this.#planningRuns.get(request.task_session_id)?.operation_id===pendingPlanning.operation_id?"running":"recovery_required"}:{}),
      ...(planning_failure?{planning_failure}:{}),
      ...(plan ? {
        plan
      } : {}),
      ...(historical?{creation_history:{schema_version:1,status:historical.status,resume_allowed:false,...(historical.title?{title:historical.title}:{}),...(historical.artifacts?{artifacts:historical.artifacts}:{})}}:{}),
      ...(state ? {
        creation_document: state.document,
        ...(state.document.work_kind==="video"&&state.document.timeline.clips.length>1?{
          creation_seams:episodeCutPreviews({fps:state.document.brief.output.fps,clips:state.document.timeline.clips}),
        }:{}),
        ...(this.dependencies.entry.dependencies.seriesAssessments?{creation_series_assessment:await this.dependencies.entry.dependencies.seriesAssessments.current(request.task_session_id,signal??new AbortController().signal)}:{}),
        ...(creationAssessment ? {creation_assessment: creationAssessment} : {}),
        ...(this.dependencies.entry.dependencies.productionView?{creation_production:await this.dependencies.entry.dependencies.productionView.read(request.task_session_id,signal??new AbortController().signal)}:{}),
        creation: projectCreationCurrentWork(state, {
          ...(supersededImageOperations?.size ? {superseded_failed_image_operations:supersededImageOperations} : {}),
          ...(verifiedQuality?{verified_quality:verifiedQuality}:{}),
          ...(verifiedPhasePreview?{verified_phase_preview:verifiedPhasePreview}:{}),
          ...(request.artifact_preview_cursor ? {artifact_preview_cursor:request.artifact_preview_cursor} : {}),
          ...(request.confirmation_cursor ? {confirmation_cursor:request.confirmation_cursor} : {}),
          ...(request.review_artifact_cursors ? {review_artifact_cursors:request.review_artifact_cursors} : {}),
          ...(intentHead ? {journal_head:intentHead} : {})
        })
      } : {})
    });
    const completion = completedPublication(detail);
    const adopted = completion && state?.operations.some(operation => operation.status === "succeeded" && operation.outcome?.status === "succeeded" &&
      operation.outcome.artifacts.some(ref => canonicalJson(ref) === canonicalJson(completion.ref)) &&
      state.receipts.some(receipt => receipt.operation_id === `adopt_${hash(operation.id)}` && receipt.document_revision === state.document.revision));
    if (mode === "read" && adopted && this.#publishedCompletions.get(request.task_session_id) !== completion.key) {
      signal?.throwIfAborted();
      // A verified film may already be adopted when its original notification is
      // lost. Repair only the full derived view; never recover or execute again.
      await this.publish(request.task_session_id, undefined, { reconcile: false, skipDeliveredCompletion: true });
    }
    return detail;
  }
  async list(raw: ipc.TaskSessionListRequestV1, signal?: AbortSignal): Promise<ipc.TaskSessionPageViewV1> {
    const request = ipc.taskSessionListRequestSchema.parse(raw);
    if (request.history && request.project_id !== undefined) {
      const history = await readDraftHistory(this.taskHistorySource(), request.project_id, request.history, signal);
      return ipc.taskSessionPageViewSchema.parse({ schema_version: 1, items: [], history });
    }
    const limit = request.page_size ?? 50;
    const items: ipc.TaskSessionSummaryViewV1[] = [];
    const latest = new Map<string, TaskSessionSummary>();
    const iterations = new Map<TaskSessionId,Awaited<ReturnType<DesktopCreationEntry["readSeriesIteration"]>>>();
    let cursor = request.cursor;
    // Page stable scope/search keys, then filter the shared current phase projection.
    do {
      signal?.throwIfAborted();
      const page = await this.dependencies.metadata.list({
        limit: 100,
        archived: request.archived ?? false,
        ...(cursor ? {
          cursor
        } : {}),
        ...(request.kind ? {
          kind: request.kind
        } : {}),
        ...(request.project_id !== undefined ? {
          project_id: request.project_id
        } : {}),
        ...(request.search ? {
          search: request.search
        } : {})
      });
      for (const metadata of page.items) {
        const summary = await this.readSummary(metadata, signal);
        if (summary.parent_task_session_id && (summary.archived_at || request.archived)) continue;
        if (request.phase !== undefined && summary.phase !== request.phase) continue;
        const latestEpisode = await this.readLatestEpisode(summary,latest,iterations,signal);
        items.push(latestEpisode ? {...summary, latest_episode: latestEpisode} : summary);
        if (items.length > limit) return {
          schema_version: 1,
          items: items.slice(0, limit),
          next_cursor: items[limit - 1]!.task_session_id
        };
      }
      cursor = page.next_cursor;
    } while (cursor);
    return {
      schema_version: 1,
      items
    };
  }
  /** Derived UI state only: the original Batch runtime and its JSON summary own execution. */
  async observeBatchActivity(raw: ipc.BatchActivityV1) {
    const activity = ipc.batchActivitySchema.parse(raw);
    this.#batchActivities.set(activity.batch_id, activity);
    let cursor: TaskSessionId | undefined;
    do {
      const page = await this.dependencies.metadata.list({limit: 100, ...(cursor ? {cursor} : {})});
      for (const current of page.items) {
        if (current.run_task_ids.includes(activity.batch_id) && await this.hasOriginalBatchDraft(current)) await this.publish(current.task_session_id, () => this.#batchActivities.get(activity.batch_id) === activity);
      }
      cursor = page.next_cursor;
    } while (cursor);
  }
  async observeRunState(taskId:TaskId){
    const entry=this.dependencies.entry,admission=await entry.originalAdmission(taskId);
    if(!admission)return;
    const state=await entry.sessions.get(admission.task_session_id),operation=state?.operations.find(value=>value.id===admission.operation_id);
    if(operation?.status==="unknown"&&(await entry.dependencies.tasks.loadRun(taskId))?.status==="running"){
      // A real resumed kernel event restores the original operation via its
      // authenticated lookup before phase preparation or provider reservations.
      await entry.controller.recover(admission.task_session_id,admission.operation_id,entry.recoveryAdmission());
    }
    await this.publish(admission.task_session_id);
  }
  private async resumeApprovedContinuityAnalysis(metadata:TaskSessionV1,admission:CreationAdmissionV2):Promise<void>{
    const ownership=this.dependencies.ownership;
    const resume=async(signal:AbortSignal)=>{
      const entry=this.dependencies.entry,id=metadata.task_session_id;
      await checkCreationCommitAdmission(entry.recoveryAdmission());signal.throwIfAborted();
      const state=await entry.sessions.get(id),originalHead=await entry.journal.readHead(id),current=await this.required(id),operation=state?.operations.find(row=>row.id===admission.operation_id),marker=state?.pending_continuity_analysis,cursor=originalHead?.continuation;
      if(admission.source.kind!=="approved_plan"||"kind"in admission.request||!["standard","asset-based","short-drama"].includes(admission.request.pipeline_id)||
          admission.task_session_id!==id||admission.identity_digest!==intentDigest(creationAdmissionIdentity(admission))||admission.input_digest!==intentDigest(admission.request)||
          current.kind!=="agent"||current.run_task_ids.at(-1)!==admission.task_id||taskOwnershipScope(current).kind!==admission.scope||current.project_id!==admission.project_id||
          !state||state.session.scope!==admission.scope||state.session.project_id!==admission.project_id||state.session.phase!=="working"||state.session.current_stage!=="final"||state.session.pending_review||state.document.work_kind!=="video"||
          state.session.execution_policy.mode!=="plan_review"||state.session.execution_policy.approved_plan_revision!==admission.source.plan_revision||
          !operation||operation.status!=="succeeded"||operation.outcome?.status!=="succeeded"||operation.cancel_requested_at||operation.provider_id!=="desktop_pipeline"||operation.provider_receipt!==admission.task_id||operation.input_digest!==admission.input_digest||operation.input_revision!==admission.input_revision||operation.document_revision!==admission.document.revision||operation.capability!==admission.request.pipeline_id||intentDigest(operation.resource_versions)!==intentDigest(admission.document.resource_bindings)||intentDigest(operation.authorization)!==intentDigest(creationAdmissionAuthorization(admission))||
          !operation.outcome.artifacts.some(ref=>ref.kind==="video"&&ref.task_id===admission.task_id&&state.document.artifacts.some(row=>intentDigest(row.content)===intentDigest(ref)))||
          !marker||marker.pipeline_operation_id!==operation.id||marker.document_revision!==state.document.revision||typeof marker.adoption_journal_revision!=="number"||
          !state.receipts.some(row=>row.operation_id===`adopt_${intentDigest(operation.id)}`&&row.document_revision===marker.document_revision)||
          state.operations.some(row=>["prepared","dispatched","running","unknown"].includes(row.status)||row.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched"))||
          !cursor||!originalHead||cursor.active_request||cursor.active_decision||cursor.active_action||cursor.active_compaction||cursor.unknown_compaction||cursor.conversation||cursor.phase_feedback||
          cursor.model_call_limit!==null&&cursor.model_calls+2>cursor.model_call_limit||cursor.tool_call_limit!==null&&cursor.tool_calls+1>cursor.tool_call_limit||
          cursor.execution_time?.reservations.some(row=>row.retained||row.elapsed_ms===undefined)||cursor.execution_time?.policy.max_active_ms!==undefined&&cursor.execution_time.policy.max_active_ms!==null&&cursor.execution_time.charged_ms>=cursor.execution_time.policy.max_active_ms)return;
      const events=await this.events(id),boundary=marker.adoption_journal_revision-1,key=intentDigest([admission.identity_digest,operation.id,marker.document_revision,cursor.continuation_id]).slice(0,40),noticeId=`continuity_notice_${key}`,resumeId=`continuity_resume_${key}`;
      const text="Perform the original authorized continuity check on the current adopted video with creation.asset.analyze in video mode. Keep the original approved scope, model selections and remaining budgets; report only the sampled evidence. No new approval is requested.";
      const notice=events.find(row=>row.event_id===noticeId),resumed=events.find(row=>row.event_id===resumeId),start=events.find(row=>row.payload.type==="continuation.start"&&row.payload.continuation_id===cursor.continuation_id);
      if(!start||start.sequence>=(admission.intent_journal_revision??0)||events.some(row=>row.sequence>start.sequence&&row.payload.type==="control.notice"&&(row.payload.text==="The user cancelled future progression."||row.payload.text.startsWith("Creation intent grant: ")))||
          events.some(row=>row.sequence>boundary&&(row.payload.type==="user.message"||row.payload.type==="control.notice")&&row.event_id!==noticeId)||
          notice&&(notice.payload.type!=="control.notice"||notice.payload.text!==text||notice.payload.restart_recovery!==undefined||notice.document_revision!==marker.document_revision||notice.stage!=="final"||notice.sequence<=boundary)||
          resumed&&(!notice||resumed.payload.type!=="continuation.resume"||resumed.payload.continuation_id!==cursor.continuation_id||resumed.payload.reason!=="original_continuity_analysis"||resumed.document_revision!==marker.document_revision||resumed.stage!=="final"||resumed.sequence<=notice.sequence))return;
      if(resumed){
        if(cursor.status!=="active"||events.some(row=>row.sequence>resumed.sequence&&["model.request","context.compaction.request","auxiliary.model.reserve"].includes(row.payload.type)))return;
      }else{
        const yielded=events.findLast(row=>row.payload.type==="continuation.yield"&&row.payload.continuation_id===cursor.continuation_id);
        if(cursor.status!=="yielded"||yielded?.payload.type!=="continuation.yield"||yielded.payload.reason!=="reply")return;
      }
      let head=originalHead;
      const currentProof=async()=>{
        await checkCreationCommitAdmission(entry.recoveryAdmission());signal.throwIfAborted();
        const [actualState,actualMetadata,actualAdmission,actualHead,run]=await Promise.all([entry.sessions.get(id),this.required(id),entry.admissions.get(admission.operation_id),entry.journal.readHead(id),entry.dependencies.tasks.loadRun(admission.task_id)]);
        return Boolean(actualState&&actualAdmission&&actualHead&&intentDigest(actualState)===intentDigest(state)&&intentDigest(actualMetadata)===intentDigest(current)&&intentDigest(actualAdmission)===intentDigest(admission)&&intentDigest(actualHead)===intentDigest(head)&&run?.status==="completed"&&run.origin?.kind==="creation"&&run.origin.operation_id===admission.operation_id&&run.origin.task_session_id===id);
      };
      const append=async(event_id:string,payload:CreationJournalEventV2["payload"])=>{
        if(!await currentProof())return false;
        head=(await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:head.event_count,timestamp:this.dependencies.clock.now().toISOString(),stage:"final",document_revision:marker.document_revision,payload}),head.revision)).head;
        return true;
      };
      if(!notice&&!await append(noticeId,{type:"control.notice",text}))return;
      if(!resumed&&!await append(resumeId,{type:"continuation.resume",continuation_id:cursor.continuation_id,reason:"original_continuity_analysis"}))return;
      if(await currentProof())await this.continueCurrent(id,operation.id,signal);
    };
    const active=ownership?.currentSignal();
    if(ownership&&!active)await ownership.withSessionControl(metadata.task_session_id,new AbortController().signal,resume);
    else await resume(active??new AbortController().signal);
  }
  async observeRunOutcome(taskId: TaskId, _outcome: "cancelled" | "completed" | "failed") {
    let cursor: TaskSessionId | undefined;
    do {
      const page = await this.dependencies.metadata.list({
        limit: 100,
        ...(cursor ? {
          cursor
        } : {})
      });
      for (const current of page.items) {
        if (!current.run_task_ids.includes(taskId)) continue;
        await this.schedule(current.task_session_id,async()=>{
          const entry=this.dependencies.entry,state=await entry.sessions.get(current.task_session_id);
          for(const op of state?.operations??[]){
            const admission=await entry.admissions.get(op.id);
            if(admission?.task_id!==taskId)continue;
            const recovered=await entry.controller.recover(current.task_session_id,op.id,entry.recoveryAdmission());
            const localOnly=await entry.isLocalProductionRecovery(admission);
            if(admission.source.kind==="approved_plan"&&recovered.status==="succeeded"&&!localOnly)await this.resumeApprovedContinuityAnalysis(current,admission);
            if(admission.source.kind!=="stage"||!["succeeded","failed"].includes(recovered.status))continue;
            await this.finishNativeCompletion(current.task_session_id);
            if(localOnly)continue;
            const latest=await entry.sessions.get(current.task_session_id),cursor=(await entry.journal.readHead(current.task_session_id))?.continuation;
            if(latest?.session.phase!=="working"||latest.session.pending_review||cursor?.status!=="active"||cursor.continuation_id!==admission.source.continuation_id||cursor.active_action?.operation_id!==op.id)continue;
            const source=admission.source;let actionSequence=-1,controlSequence=-1;
            await entry.journal.visit(current.task_session_id,event=>{if(event.event_id===source.action_event_id)actionSequence=event.sequence;if(event.payload.type==="control.notice")controlSequence=event.sequence;});
            // A kernel event can observe the original result, but cannot revive a
            // paused/cancelled flow. Feedback stays in the original journal/cursor.
            if(actionSequence<0||controlSequence>actionSequence)continue;
            await this.continueCurrent(current.task_session_id,op.id);
          }
          await this.publish(current.task_session_id);
          if (_outcome === "completed" && entry.dependencies?.seriesIterationBaselines) {
            const family = await this.seriesIterationFamily(current.task_session_id);
            if (family && family.id !== current.task_session_id) await this.publish(family.id,undefined,{reconcile:false});
          }
        });
      }
      cursor = page.next_cursor;
    } while (cursor);
  }
  async delete(raw: ipc.TaskSessionDeleteRequestV1, signal?:AbortSignal) {
    return this.withSeriesIteration(raw.task_session_id,signal??new AbortController().signal,active=>this.deleteOwned(raw,active),{allowHistory:true});
  }
  private async deleteOwned(raw: ipc.TaskSessionDeleteRequestV1, signal?:AbortSignal): Promise<ipc.TaskSessionDeleteResultV1> {
    const request = ipc.taskSessionDeleteRequestSchema.parse(raw);
    const current = await this.required(request.task_session_id);
    if (current.revision !== request.expected_revision) throw conflict();
    const state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (state?.operations.some(op => ["prepared", "dispatched", "running", "unknown"].includes(op.status))) throw Error("creation_operation_active");
    const active = signal ?? new AbortController().signal;
    await this.dependencies.seriesAdoption?.protectDeletion(current.task_session_id, active).catch(error => {
      if (error instanceof Error && error.message === "series_adoption_version_retained") throw conflict();
      throw error;
    });
    for (const taskId of current.run_task_ids) {
      active.throwIfAborted();
      // Failed predispatch attempts and already removed histories may have no
      // saved run. Remove their session references without deleting partial files.
      if (!(await this.dependencies.entry.dependencies.tasks.loadRun(taskId))) continue;
      await this.dependencies.histories?.delete(taskId, active);
    }
    if (!(await this.dependencies.metadata.remove(current.task_session_id, current.revision))) throw conflict();
    return {
      removed: true,
      task_session_id: current.task_session_id
    };
  }
}
