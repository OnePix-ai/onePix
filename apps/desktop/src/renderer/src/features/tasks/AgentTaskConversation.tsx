import { useTransferredFiles } from "./useTransferredFiles.js";
import type { CapturedVideoFrame } from "../media/VideoPlayer.js";
import { DraftImageTray, SentMessageImages, uploadMessageImages, makeVideoFeedbackImage, type DraftMessageImage } from "./MessageImages.js";
import { automaticPlanningClaim, type AutomaticPlanningClaim } from "./automatic-plan-handoff.js";
import { PermissionChoice } from "../settings/ConversationPreferences.js";
import { useTaskHistory } from "./TaskHistory.js";
import { useEarlierConversation } from "./useEarlierConversation.js";
import { useComposerSources } from "./ComposerSources.js";
import { ComposerAddMenu } from "./ComposerPopover.js";
import { TaskComposer } from "./TaskComposer.js";
import { AgentComposerAttachments } from "./AgentComposerAttachments.js";
import { AgentMaterialPicker } from "./AgentMaterialPicker.js";
import { collaborationIndex, isCollaborationAddress, creationAssetReferenceKey, type AssetVersionRefV1, type TaskConversationEventV1 } from "@onepix/domain";
import { removeTaskSourceAttachments, useMaterialAttachments, useTaskSourceAttachments } from "./task-source-attachments.js";
import { ResourceActivityCard } from "./ResourceActivityCard.js";
import {conversationOperations,currentOperationEvents,isCollaborationProgress,operationBlocksHandoff} from "./conversation-operations.js";
import {CollaborationCard} from "./CollaborationCard.js";
import {CreationStageCard,OperationAttempts} from "./CreationStageCard.js";
import {useTaskConfiguration} from "../../settings/useTaskConfiguration.js";
import {taskResearchAuthorization} from "./task-research-authorization.js";
import {creationBudgetExpansion} from "./creation-budget.js";
import { CreationWork, CreationPreview } from "./CreationWork.js";
import "./conversation.css";
import { useWorkspaceClient } from "../../workspace-client.js";
import { creationIntentAuthorization, useCreationIntentOptions, validCreationIntentOptions } from "./CreationIntentSettings.js";
import { ConversationDetails } from "./ConversationDetails.js";
import { ConversationTraceButton, ConversationMetrics, TurnActions, useConversationTrace } from "./ConversationTrace.js";
import { ConversationSentTime, ConversationElapsed, useConversationClock } from "./ConversationMessageMeta.js";
import { taskConversationTiming } from "./task-conversation-timing.js";
import { localCompositionScope, requiresConversationDefaults } from "./creation-defaults.js";
import type { AgentModelOverrides } from "@onepix/agent-contracts";
import { projectOriginalResume, type AgentPlanSummaryV1, type TaskSessionDetailViewV1 } from "@onepix/contracts";
import {creationDirection, currentTaskComposition, isConversationRecoveryRequest, isCreationResourceMaintenance, type ConversationModelRateLimit, type ManagedReference, type ResourceActivity, type TaskAgentCompositionV1 } from "@onepix/domain";
import {
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import {hasTaskSessionPages} from "../../hooks/useTaskSession.js";
import type {
  TaskSessionOperation,
  TaskSessionStreamingReply,
} from "../../hooks/useTaskSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentModelSettings, areAgentModelSelectionsValid, reconcileAgentModelOverrides } from "./AgentModelSettings.js";
import { AssistantMarkdown } from "./AssistantMarkdown.js";
import { TaskSourceControls } from "./TaskSourceControls.js";
import {buildTaskComposition} from "./task-source-composition.js";
import {appendAgentFileReference,type TaskFileReferenceTarget} from "./task-file-reference.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";
import { agentDiagnosticFailureLabel } from "./agent-failure-format.js";
import { formatTaskConversationFailure } from "./task-failure-format.js";
import { formatModelRateLimit } from "./model-rate-limit.js";
import {
  conversationRows,
  type SeriesQueueMessage,
  isFailureReceiptEcho,
  projectTaskConversation,
  recoveryPause,
  type TaskConversationActivity,
  type TaskConversationFailure,
  type TaskConversationTurn,
} from "./task-conversation-turns.js";

interface ConversationAction {
  readonly operation: Exclude<TaskSessionOperation, "loading">;
  readonly invoke: (current: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>;
  readonly originalOperationId?: string;
  readonly retryInvoke?: () => Promise<TaskSessionDetailViewV1>;
  readonly onSuccess?: (detail: TaskSessionDetailViewV1) => Promise<void>;
}
type RecoveryMessage = Omit<Parameters<OnePixApi["taskSession"]["send"]>[0], "expected_revision">;

const emptyComposition: TaskAgentCompositionV1 = {
  context_documents: [],
  selected_skills: [],
};
const emptyModelAvailability = { available: true as const, capability_catalog: [], capability_defaults: {} };

export function AgentTaskConversation({
  api,
  detail,
  traceHost,
  operation,
  run,
  streamingReply,
  progress,
  utilityReady,onOpenTaskSession,onOpenResource,
  onFileReferenceTargetChange,
  incomingVideoFeedback,onVideoFeedbackAccepted,
  workflowCatalogRevision = 0,
}: {
  readonly api: OnePixApi;
  readonly detail: TaskSessionDetailViewV1;
  readonly traceHost?: HTMLElement | null;
  readonly operation?: TaskSessionOperation;
  readonly run: (
    operation: Exclude<TaskSessionOperation, "loading">,
    invoke: (detail: TaskSessionDetailViewV1) => Promise<TaskSessionDetailViewV1>,
  ) => Promise<TaskSessionDetailViewV1 | undefined>;
  readonly streamingReply?: TaskSessionStreamingReply;
  readonly progress?: readonly TaskConversationEventV1[];
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision?: number;
  readonly onOpenTaskSession?:((id:string)=>void)|undefined;
  readonly onOpenResource?:((reference:ManagedReference)=>void)|undefined;
  readonly incomingVideoFeedback?: DraftMessageImage | undefined;
  readonly onVideoFeedbackAccepted?: (()=>void) | undefined;
  readonly onFileReferenceTargetChange?:((target:TaskFileReferenceTarget|undefined)=>void)|undefined;
}): React.JSX.Element {
  const { t, locale } = useI18n();
  const [message, setMessage] = useState("");
  const [imageDrafts,setImageDrafts]=useState<DraftMessageImage[]>([]);
  useEffect(()=>setImageDrafts([]),[detail.task_session_id]);
  const [revisePlanAfterMessage, setRevisePlanAfterMessage] = useState(false);
  const [retryAction, setRetryAction] = useState<ConversationAction>();
  const [pendingRecoveryMessage, setPendingRecoveryMessage] = useState<RecoveryMessage>();
  const [checkedImageTask, setCheckedImageTask] = useState<string>();
  const addFeedbackImage = (image: DraftMessageImage) => {
    pendingIntent.current=undefined;
    setImageDrafts(values=>[...values,image].slice(0,8));
    requestAnimationFrame(()=>document.getElementById("task-session-message")?.focus());
  };
  const lastFeedback=useRef<DraftMessageImage | undefined>(undefined);
  useEffect(()=>{
    if(!incomingVideoFeedback||incomingVideoFeedback===lastFeedback.current)return;
    lastFeedback.current=incomingVideoFeedback;
    addFeedbackImage(incomingVideoFeedback);
    onVideoFeedbackAccepted?.();
  },[incomingVideoFeedback]);
  const captureFeedback = (frame:CapturedVideoFrame,source:{artifact:import("@onepix/domain").ArtifactRef;documentRevision:number}) => {
    if(!api.project?.importMessageImage||imageDrafts.length>=8)throw Error("message_image_upload_unavailable");
    const label=t("agent.images.captureName",{time:(frame.timestampMs/1000).toFixed(3)});
    addFeedbackImage(makeVideoFeedbackImage(label,frame,source));
  };
  const savePreview = async (artifact:import("@onepix/domain").ArtifactRef) => {
    const playback = (await api.history.get(artifact.task_id)).final_media;
    if (playback?.digest !== artifact.digest) throw Error("expected_final_video_unavailable");
    await api.history.saveVideo(artifact.task_id);
  };

  const applyAction = async (action: ConversationAction): Promise<boolean> => {
    setRetryAction(action.retryInvoke ? { ...action, invoke: action.retryInvoke } : action);
    const result = await run(action.operation, action.invoke);
    if (result !== undefined) {
      setRetryAction(undefined);
      await action.onSuccess?.(result);
      return true;
    }
    return false;
  };
  const creationApply = (action: () => Promise<TaskSessionDetailViewV1>, originalOperationId?: string): void => {
    void applyAction({operation: "updating", invoke: action, ...(originalOperationId ? {originalOperationId} : {})});
  };

  const [composition, setComposition] = useState<TaskAgentCompositionV1>(
    detail.agent_composition ?? emptyComposition,
  );
  const resolvedComposition=currentTaskComposition(composition);
  const sourceSelections = resolvedComposition?.source_selections ?? { knowledge: [], skills: [] };
  const attachments = useTaskSourceAttachments(sourceSelections, resolvedComposition?.file_references);
  const [importingContext, setImportingContext] = useState(false);
  const [savingComposition,setSavingComposition]=useState(false);
  const intent = useCreationIntentOptions(detail);
  const taskConfiguration=useTaskConfiguration();
  const automaticClaim = useRef<AutomaticPlanningClaim | undefined>(undefined);
  const pendingBudget=useRef<Parameters<OnePixApi["taskSession"]["creationBudgetExpand"]>[0]|undefined>(undefined);
  const pendingIntent = useRef<Parameters<OnePixApi["taskSession"]["creationNewIntent"]>[0] | undefined>(undefined);
  const materialItems = useMaterialAttachments(api, intent.value.materials);
  const materialsChanged = JSON.stringify(intent.value.materials.map(creationAssetReferenceKey)) !==
    JSON.stringify((detail.creation_assets?.references ?? []).map(creationAssetReferenceKey));
  const updateMaterials = (materials:AssetVersionRefV1[]) => {
    pendingIntent.current = undefined;
    pendingBudget.current = undefined;
    intent.update({...intent.value,materials});
  };
  const activeConversationSend = useRef<{
    taskSessionId:TaskSessionDetailViewV1["task_session_id"];
    operationId:string;
    phase:"uploading"|"dispatched"|"cancelled";
    stopUpload():void;
  } | undefined>(undefined);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const [timeline, setTimeline] = useState<HTMLDivElement | null>(null);
  const followLatest = useRef(true);
  const timelineTaskSessionId = useRef(detail.task_session_id);
  const agent = useAgentSession(api.agent, utilityReady, {
    availabilityRevision: workflowCatalogRevision,
    recoverExistingSession: false,
  });
  // Keep transient rows out of revision checks, automatic handoff and mutations.
  const transcript = useMemo(() => {
    if (!progress?.length || (detail.phase !== "running" && detail.phase !== "planning")) return detail;
    const last = detail.conversation.at(-1)?.sequence ?? -1;
    const extra = progress.filter(row=>row.task_session_id === detail.task_session_id && row.sequence > last);
    return extra.length ? {...detail,conversation:[...detail.conversation,...extra]} : detail;
  },[detail,progress]);
  const earlier = useEarlierConversation(api.taskSession,transcript,timeline);
  const operations = useMemo(() => conversationOperations(earlier.conversation,true), [earlier.conversation]);
  const collaborations = useMemo(() => collaborationIndex(earlier.conversation), [earlier.conversation]);
  const client = useWorkspaceClient();
  const Chat = client.chat;
  const trace = useConversationTrace(transcript, api.history);
  const turns = useMemo(() => {
    try {
      const events = client.messages(earlier.conversation.map(event => ({
        id: event.event_id, index: event.sequence, event,
      }))).map(row => row.event);
      return projectTaskConversation(events, detail.recovery_messages);
    } catch {
      // Recovery controls must remain visible if a plugin cannot project a page.
      return projectTaskConversation(earlier.conversation, detail.recovery_messages);
    }
  }, [client, earlier.conversation, detail.recovery_messages]);
  const seriesQueue = detail.creation_series_queue ?? [];
  const rows = useMemo(() => conversationRows(turns, detail.creation_series_queue ?? [], {
    start: earlier.more ? earlier.conversation[0]?.timestamp : undefined,
    end: detail.conversation_next_cursor !== undefined ? earlier.conversation.at(-1)?.timestamp : undefined,
  }), [turns, detail.creation_series_queue, earlier.more, earlier.conversation, detail.conversation_next_cursor]);
  const latestCreationStage = detail.conversation.findLast(event => event.payload.type === "creation.stage" && !isCollaborationProgress(event.payload))?.payload;
  const series = detail.creation_production?.series;
  const partialSeriesCompletion = series?.current && series.delivery_status === "partial" &&
    series.episodes.some(episode => episode.content?.final_video && episode.audio_gaps?.length)
    ? detail.conversation.findLast(event => event.payload.type === "creation.stage" && event.payload.label === "Creation finished" &&
      event.creation?.document_revision === detail.creation_document?.revision)?.event_id
    : undefined;
  // Older IPC views fall back to historical cancellation evidence.
  const requiresFreshIntent = detail.creation_intent_required ?? (
    latestCreationStage?.type === "creation.stage" && latestCreationStage.status === "cancelled" ||
    detail.last_outcome === "cancelled" || ["cancelled"].includes(detail.creation?.recoverable_status.code ?? ""));
  const currentAvailability = agent.availability?.available === true ? agent.availability : undefined;
  const storedModelOverrides = composition.model_overrides as AgentModelOverrides | undefined;
  const review = detail.creation?.pending_review;
  const matchingReview = detail.creation?.task_session_id === detail.task_session_id &&
    detail.creation.phase === "awaiting_review" && review !== undefined &&
    review.document_revision === detail.creation.document_revision &&
    review.stage === detail.creation.current_stage &&
    (!detail.creation_document || detail.creation_document.revision === review.document_revision);
  const waitingForCurrentReview = matchingReview &&
    detail.runs.some(run => run.selected && run.status === "awaiting_review") &&
    !detail.runs.some(run => run.status === "running" || run.status === "queued");
  const originalResume = projectOriginalResume(detail);
  const canResumeConfirmed = originalResume?.state === "resume_confirmed";
  const canResumeLocalComposition = originalResume?.state === "resume_edit";
  const interruptedCompositionStage = canResumeLocalComposition ? detail.conversation.findLast(event =>
    event.creation?.document_revision === detail.creation?.document_revision && event.payload.type === "creation.stage" &&
    event.payload.summary?.tool === "creation.compose") : undefined;
  const interruptedId = interruptedCompositionStage?.payload.type === "creation.stage" &&
    interruptedCompositionStage.payload.status === "running" ? interruptedCompositionStage.event_id : undefined;
  const canResumeOriginal = canResumeConfirmed || canResumeLocalComposition;
  const planningRecovery=detail.phase==="planning"&&detail.planning_status==="recovery_required"?detail.planning_request:undefined;
  const stoppedUnknownModel = detail.creation_model_unknown_stopped === true &&
    ["conversing", "idle", "draft"].includes(detail.phase) && detail.creation?.recoverable_status.code === "model_result_unknown";
  const canRetryUnknownModel = stoppedUnknownModel && detail.creation_model_retry_available === true;
  const needsExecutionReconciliation = detail.creation_intent_blocked === "reconciliation_required" ||
    detail.creation_intent_required !== true && detail.creation?.recoverable_status.code === "execution_result_unknown";
  const conversationOnly = detail.creation_conversation_only_available === true;
  const sendingConversationOnly = operation === "sending" && activeConversationSend.current?.taskSessionId === detail.task_session_id;
  const active = operation === "sending" || operation === "generating" ||
    operation === "cancelling" || !conversationOnly && (
      detail.phase === "planning" && !planningRecovery || !canResumeLocalComposition && (
        detail.phase === "running" && !waitingForCurrentReview ||
        !stoppedUnknownModel && turns.at(-1)?.activities.some(({ status }) => status === "running") === true));
  const composerBusy = savingComposition || operation !== undefined || active || detail.phase === "awaiting_approval";
  const transferLocked = composerBusy || detail.phase === "running";
  const transfers = useTransferredFiles({
    project:api.project, session:detail.task_session_id,
    scope:detail.project_id ? {kind:"project",project_id:detail.project_id} : {kind:"global"},
    images:imageDrafts, references:resolvedComposition?.file_references ?? [],
    locked:importingContext || !utilityReady || (composerBusy && !conversationOnly),
    addImages:images=>{pendingIntent.current=undefined;setImageDrafts(current=>[...current,...images]);},
    save:resolvedComposition && !conversationOnly && !transferLocked ?
      next=>persistComposition({...resolvedComposition,file_references:next}) : undefined,
  });
  const settingsBusy = transferLocked || transfers.importing;
  const pinnedModels = active || detail.phase === "running" || detail.phase === "awaiting_approval";
  const lastInactiveCatalog = useRef<{
    taskSessionId: TaskSessionDetailViewV1["task_session_id"];
    availability: NonNullable<typeof currentAvailability>;
  } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!pinnedModels && currentAvailability !== undefined) {
      lastInactiveCatalog.current = { taskSessionId: detail.task_session_id, availability: currentAvailability };
    }
  }, [currentAvailability, detail.task_session_id, pinnedModels]);
  const pinnedCatalog = lastInactiveCatalog.current?.taskSessionId === detail.task_session_id
    ? lastInactiveCatalog.current.availability : undefined;
  const availability = pinnedModels
    ? pinnedCatalog ?? (storedModelOverrides === undefined ? undefined : emptyModelAvailability)
    : currentAvailability ?? (agent.availability === undefined || storedModelOverrides === undefined ? undefined : emptyModelAvailability);
  const modelOverrides = !pinnedModels && currentAvailability !== undefined
    ? reconcileAgentModelOverrides(currentAvailability, storedModelOverrides)
    : storedModelOverrides;
  const modelsReconciled = modelOverrides !== storedModelOverrides;
  const effectiveComposition = modelsReconciled && resolvedComposition !== undefined
    ? { ...resolvedComposition, model_overrides: modelOverrides }
    : resolvedComposition;
  const canSubmit = !conversationOnly && detail.creation_intent_blocked === undefined && (pendingIntent.current!==undefined || taskConfiguration.ready) && resolvedComposition !== undefined && (!detail.creation || validCreationIntentOptions(intent.value)) && !composerBusy && selectedSkillsValid &&
    currentAvailability !== undefined && areAgentModelSelectionsValid(currentAvailability, modelOverrides);
  const showLocalEdit = detail.creation_local_edit_available && effectiveComposition?.file_references?.some(ref=>ref.kind==="video");
  const canEditLocal = !transfers.blocked && !importingContext && showLocalEdit && detail.creation && !composerBusy && utilityReady && !imageDrafts.length &&
    taskConfiguration.ready && selectedSkillsValid && currentAvailability !== undefined &&
    areAgentModelSelectionsValid(currentAvailability, modelOverrides) && pendingIntent.current === undefined;
  const canSendConversationOnly = conversationOnly && utilityReady && !savingComposition && operation === undefined;
  const conversationRecovery = retryAction ?? (planningRecovery ? {
    operation: "generating" as const,
    invoke: () => api.taskSession.generate(planningRecovery),
    originalOperationId: planningRecovery.idempotency_key,
  } : undefined);
  const canRecover = (conversationRecovery !== undefined || pendingRecoveryMessage !== undefined) && utilityReady && !savingComposition && operation === undefined && !active;
  const continueNeedsIntent = requiresFreshIntent || pendingIntent.current !== undefined || intent.changed || requiresConversationDefaults(detail) && !canResumeOriginal || stoppedUnknownModel && !canRetryUnknownModel;
  const imageOutcome = detail.creation_image_outcome;
  const continueChecksImage = imageOutcome !== undefined && !continueNeedsIntent && !pendingRecoveryMessage && !conversationRecovery;
  const workAllowsContinue = detail.creation?.phase === "working" &&
    (detail.creation.work_actions?.continue !== false || detail.creation_readiness?.status === "resource_preparation_pending" ||
      detail.conversation.some(event => event.payload.type === "user.message"));
  const continueDisabled = !utilityReady ||
    !(workAllowsContinue || canRecover || canResumeOriginal || canRetryUnknownModel || continueChecksImage) ||
    conversationOnly && !(canRecover || canResumeOriginal || canRetryUnknownModel || continueChecksImage) ||
    continueNeedsIntent && !canSubmit && !canRecover;
  const canContinueAdopted = !continueDisabled && !continueNeedsIntent && !detail.creation_history &&
    detail.creation?.phase === "working" && detail.creation_document?.revision === detail.creation.document_revision &&
    utilityReady && !savingComposition && operation === undefined && (canResumeOriginal ||
      !settingsBusy && detail.creation.recoverable_status.code === "ready_to_continue");
  const [draftPrefix,setDraftPrefix] = useState("");
  const draftFollowUp = (prefix:string) => {
    pendingIntent.current = undefined;
    pendingBudget.current = undefined;
    setMessage(current => prefix + (draftPrefix && current.startsWith(draftPrefix) ? current.slice(draftPrefix.length) : current));
    setDraftPrefix(prefix);
    requestAnimationFrame(()=>document.getElementById("task-session-message")?.focus());
  };
  const hasMessage = !!message.trim() && message.trim()!==draftPrefix.trim();
  const addressed = isCollaborationAddress(message);
  const canFollowUp = utilityReady && canSubmit && !imageDrafts.length && !requiresFreshIntent && !detail.creation_history &&
    !needsExecutionReconciliation && !stoppedUnknownModel && !detail.creation_model_retry_available &&
    detail.last_outcome!=="cancelled" && detail.phase!=="planning" && (detail.phase!=="running" || waitingForCurrentReview) &&
    (!detail.creation || ["working","awaiting_review","completed"].includes(detail.creation.phase)) &&
    !detail.runs.some(run=>run.status==="running" || run.status==="queued");
  const changeDraft = (value:string) => {
    pendingIntent.current = undefined;
    pendingBudget.current = undefined;
    setMessage(value);
  };
  const draft = {api,projectId:detail.project_id??null,text:message,onChange:changeDraft,disabled:settingsBusy,readOnly:conversationOnly};
  const sources = useComposerSources({...draft,detail});
  const history = useTaskHistory({...draft,taskId:detail.task_session_id,onPickSource:sources.pick,
    onLocate:sequence=>{followLatest.current=false; void earlier.load(sequence);}});
  const incompatibleQuote = history.references.length>0 && (addressed || conversationOnly ||
    (canRecover || canContinueAdopted) && isConversationRecoveryRequest(message));
  const canStart = !transfers.blocked && !importingContext && !incompatibleQuote && hasMessage && (addressed ? canFollowUp :
    canSendConversationOnly || canSubmit || !conversationOnly && !imageDrafts.length && (canRecover || canContinueAdopted) && isConversationRecoveryRequest(message));
  const invoke = (
    nextOperation: Exclude<TaskSessionOperation, "loading">,
    method: (revision: number) => Promise<TaskSessionDetailViewV1>,
  ) => run(nextOperation, (current) => method(current.revision));

  useEffect(() => {
    setComposition(detail.agent_composition ?? emptyComposition);
  }, [detail.agent_composition, detail.task_session_id]);
  useEffect(() => { setRevisePlanAfterMessage(false); automaticClaim.current = undefined; pendingIntent.current = undefined; pendingBudget.current=undefined; setRetryAction(undefined); setPendingRecoveryMessage(undefined); }, [detail.task_session_id]);

  useLayoutEffect(() => {
    if (timeline === null) return;
    const taskChanged = timelineTaskSessionId.current !== detail.task_session_id;
    timelineTaskSessionId.current = detail.task_session_id;
    if (taskChanged) followLatest.current = true;
    if (followLatest.current) timeline.scrollTop = timeline.scrollHeight;
  }, [timeline, detail.task_session_id, detail.creation_series_queue, operation, streamingReply?.text, turns]);

  const persistComposition = async (next: TaskAgentCompositionV1): Promise<boolean> => {
    pendingIntent.current = undefined;
    pendingBudget.current=undefined;
    setSavingComposition(true);
    setComposition(next);
    try {
    const result = await invoke("updating", (revision) => api.taskSession.update({
      agent_composition: next,
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
    if (result === undefined) setComposition(detail.agent_composition ?? emptyComposition);
    return result!==undefined;
    } catch {setComposition(detail.agent_composition ?? emptyComposition);return false;} finally {setSavingComposition(false);}
  };
  const fileReceiver=useRef({composition:resolvedComposition,persist:persistComposition});
  fileReceiver.current={composition:resolvedComposition,persist:persistComposition};
  useEffect(()=>{
    if(!onFileReferenceTargetChange)return;
    if(settingsBusy||!utilityReady||!api.project?.captureFileForCreation||!fileReceiver.current.composition){onFileReferenceTargetChange(undefined);return;}
    let active=true;
    const scope=detail.project_id?{kind:"project" as const,project_id:detail.project_id}:{kind:"global" as const};
    onFileReferenceTargetChange({kind:"creation",taskSessionId:detail.task_session_id,scope,async receive(reference){
      if(!active)throw Error("agent_file_receiver_closed");
      if(JSON.stringify(reference.scope)!==JSON.stringify(scope))throw Error("agent_file_scope_mismatch");
      const current=fileReceiver.current.composition;
      if(!current)throw Error("agent_file_composition_unavailable");
      const next={...current,file_references:appendAgentFileReference(current.file_references??[],reference)};
      if(!await fileReceiver.current.persist(next))throw Error("agent_file_reference_not_saved");
    }});
    return ()=>{active=false;onFileReferenceTargetChange(undefined);};
  },[api.project,settingsBusy,detail.project_id,detail.task_session_id,onFileReferenceTargetChange,utilityReady,resolvedComposition!==undefined]);

  const persistRecoveryMessage = async (request: RecoveryMessage): Promise<boolean> => {
    // Recording is independent of a follow-up business recovery installed by
    // onSuccess. Only CAS revision rebases; the message identity stays exact.
    setPendingRecoveryMessage(request);
    const saved = await run("sending", current => api.taskSession.send({...request, expected_revision:current.revision}));
    if (saved !== undefined) setPendingRecoveryMessage(undefined);
    return saved !== undefined;
  };
  const send = async (text = message.trim(), fromComposer = true, localEdit = false): Promise<void> => {
    if (localEdit && !canEditLocal) return;
    if (fromComposer && (incompatibleQuote || transfers.blocked || importingContext)) return;
    const references = fromComposer && history.references.length ? {history_references:history.references} : {};
    const draftImages=fromComposer?imageDrafts:[];
    const clearSentDraft = () => {
      if (!fromComposer) return;
      history.reset();
      setMessage(current => current.trim() === text ? "" : current);
      if (draftImages.length) setImageDrafts(current => current.filter(image => !draftImages.includes(image)));
    };
    // A specialist question always uses the original session and allowance.
    // It must never be interpreted as a recovery, edit or fresh authorization.
    if (isCollaborationAddress(text)) {
      if (!fromComposer || localEdit || !hasMessage || !canFollowUp) return;
      const result=await invoke("sending",expected_revision=>api.taskSession.send({
        schema_version:1,task_session_id:detail.task_session_id,expected_revision,
        idempotency_key:newTaskSessionOperationId(),message:text,
      }));
      if (result!==undefined) clearSentDraft();
      return;
    }
    if (!localEdit && fromComposer && conversationOnly) {
      if (!canSendConversationOnly || text.length === 0 || activeConversationSend.current?.taskSessionId === detail.task_session_id) return;
      const stopped = Promise.withResolvers<undefined>();
      const attempt:NonNullable<typeof activeConversationSend.current> = {
        taskSessionId:detail.task_session_id,operationId:newTaskSessionOperationId(),phase:"uploading",
        stopUpload:()=>stopped.resolve(undefined),
      };
      activeConversationSend.current = attempt;
      try {
        const result = await run("sending", async current => {
          if (current.task_session_id !== attempt.taskSessionId) throw Error("task_session_message_owner_changed");
          const images = await Promise.race([uploadMessageImages(api.project, current.task_session_id, draftImages),stopped.promise]);
          if (images === undefined || attempt.phase === "cancelled") return current;
          attempt.phase = "dispatched";
          return api.taskSession.send({schema_version:1,task_session_id:current.task_session_id,expected_revision:current.revision,
            idempotency_key:attempt.operationId,message:text,conversation_only:true,...(images.length?{images}:{})});
        });
        if (result !== undefined && attempt.phase !== "cancelled") clearSentDraft();
      } finally {
        if (activeConversationSend.current === attempt) activeConversationSend.current = undefined;
      }
      return;
    }
    if (!localEdit && !materialsChanged && !draftImages.length && canRecover && isConversationRecoveryRequest(text)) {
      if (pendingRecoveryMessage) {
        if (await persistRecoveryMessage(pendingRecoveryMessage)) clearSentDraft();
        return;
      }
      if (!conversationRecovery) return;
      const originalOperationId = conversationRecovery.originalOperationId;
      const afterSequence = detail.conversation.reduce((sequence, event) => Math.max(sequence, event.sequence), -1);
      const sentAt = new Date().toISOString();
      const recovered = await applyAction(conversationRecovery);
      if (recovered && originalOperationId) {
        const saved = await persistRecoveryMessage({schema_version:1,task_session_id:detail.task_session_id,
          idempotency_key:newTaskSessionOperationId(),message:text,recovery_control:{original_operation_id:originalOperationId,after_sequence:afterSequence,sent_at:sentAt}});
        if (saved) clearSentDraft();
      } else if (recovered) clearSentDraft();
      return;
    }
    if (!localEdit && fromComposer && !draftImages.length && canContinueAdopted && isConversationRecoveryRequest(text)) {
      if (await continueCreation()) clearSentDraft();
      return;
    }
    if ((!localEdit && !canSubmit) || text.length === 0) return;
    const direction = creationDirection(text);
    const management = isCreationResourceMaintenance(text);
    // An older direct session may have no delegated choice. Grant a stricter
    // workflow before sending, without replacing pending review or recovery.
    const needsReview = detail.creation?.current_mode === "direct" &&
      detail.creation.phase === "working" && !review && !canResumeOriginal &&
      !needsExecutionReconciliation && !stoppedUnknownModel && !management &&
      (direction.selection === "plan_review" || direction.selection === "interactive");
    const needsIntent = detail.creation !== undefined && (localEdit || needsReview || materialsChanged || requiresFreshIntent || pendingIntent.current !== undefined || requiresConversationDefaults(detail) || !management && (detail.kind === "manual" || intent.changed ||
      !canRetryUnknownModel && (modelsReconciled && !canResumeConfirmed || detail.creation.phase === "completed" || detail.last_outcome === "failed" ||
        detail.creation.recoverable_status.code === "model_result_unknown")));
    if (detail.creation === undefined && modelsReconciled && effectiveComposition && !await persistComposition(effectiveComposition)) return;
    const result = await run("sending", async current => {
      const images=pendingIntent.current?.images??await uploadMessageImages(api.project,current.task_session_id,draftImages);
      if (needsIntent && current.creation && effectiveComposition) {
        intent.submitted();
        try {
        if (pendingIntent.current === undefined) {
          const configuration=taskConfiguration.configuration;
          if(!configuration)throw Error("Invalid task configuration");
          const base=creationIntentAuthorization(current,intent.value,configuration,direction.selection);
          const creationAuthorization=localEdit || direction.composeOnly ? {
            schema_version:base.schema_version,execution_policy:base.execution_policy,
            ...localCompositionScope(intent.value.materials),budget:base.budget,
          } : base;
          const expansion=creationBudgetExpansion(current,creationAuthorization.budget);
          if(expansion&&pendingBudget.current===undefined)pendingBudget.current={schema_version:1,task_session_id:current.task_session_id,operation_id:newTaskSessionOperationId(),expected_revision:current.creation.aggregate_revision,expected_allowance_version:current.creation_parent_allowance!.version,...expansion};
          if(pendingBudget.current)current=await api.taskSession.creationBudgetExpand(pendingBudget.current);
          const research=!localEdit&&!direction.offline
            ? await taskResearchAuthorization(api.searchConnectors,taskConfiguration.snapshot) : undefined;
          const {execution_selection: _previousSelection,...composition}=effectiveComposition;
          const delegate = direction.selection==="agent" && base.execution_policy.mode==="direct";
          pendingIntent.current = {
          schema_version: 1, task_session_id: current.task_session_id,
          expected_revision: current.creation!.aggregate_revision, document_revision: current.creation!.document_revision,
          expected_metadata_revision: current.revision, operation_id: newTaskSessionOperationId(), message: text,
          ...references, ...(images.length?{images}:{}),
          agent_composition: {...composition,...(delegate?{execution_selection:"agent" as const}:{})}, creation_authorization: creationAuthorization,
          ...(research ? {research_authorization: research} : {}),
        };
        }
          return await api.taskSession.creationNewIntent(pendingIntent.current);
        } catch (error) {
          if (typeof error === "object" && error !== null && "code" in error && error.code === "conflict") {
            pendingIntent.current = undefined;
            pendingBudget.current=undefined;
          }
          throw error;
        }
      }
      return api.taskSession.send({expected_revision: current.revision, idempotency_key: newTaskSessionOperationId(),
        message: text, ...references, ...(images.length?{images}:{}), schema_version: 1, task_session_id: current.task_session_id});
    });
    if (result !== undefined && needsIntent) { pendingIntent.current = undefined; pendingBudget.current=undefined; intent.committed(); }
    if (result === undefined) return;
    clearSentDraft();
    setRetryAction(undefined);
    await handoffPlan(result, {
      afterSequence: detail.conversation.reduce((sequence, event) => Math.max(sequence, event.sequence), -1),
      management,
      revise: revisePlanAfterMessage,
    });
  };

  const handoffPlan = async (
    result: TaskSessionDetailViewV1,
    {afterSequence, management = false, revise = false}: {afterSequence: number; management?: boolean; revise?: boolean},
  ): Promise<void> => {
    if (result.creation_conversation_only_available || result.creation_series_queue?.some(message => message.status === "queued")) return;
    if (result.creation) {
      const claim = automaticPlanningClaim(api.taskSession, result, { expectedTaskSessionId: detail.task_session_id, afterSequence, management });
      if (!claim) return;
      automaticClaim.current = claim;
      setRevisePlanAfterMessage(false);
      await applyAction({ operation: "generating", originalOperationId: claim.request.idempotency_key, invoke: () => claim.start(), retryInvoke: () => claim.retry() });
      return;
    }
    const turn = projectTaskConversation(result.conversation).at(-1);
    const freshEvents = currentOperationEvents(turn?.items ?? []).filter(event => event.sequence > afterSequence);
    const reply = freshEvents.findLast(event => event.payload.type === "assistant.reply");
    const readySequence = reply?.payload.type === "assistant.reply" && reply.payload.decision === "plan"
      ? reply.sequence : afterSequence;
    if (hasTaskSessionPages(result) || management || result.creation_history !== undefined || result.creation_intent_required || result.creation_intent_blocked ||
      result.creation_readiness?.status === "resource_preparation_pending" ||
      result.phase === "awaiting_approval" || result.phase === "planning" || result.phase === "running" ||
      freshEvents.some(operationBlocksHandoff) || freshEvents.some(({payload, sequence}) =>
        sequence > readySequence && (payload.type === "assistant.failure" ||
          payload.type === "system.notice" && ["process_unavailable","creation_no_progress"].includes(payload.notice) ||
          payload.type === "creation.stage" && payload.status === "failed"))) return;
    if (!revise) return;
    setRevisePlanAfterMessage(false);
    const request = {schema_version: 1 as const, task_session_id: result.task_session_id,
      expected_revision: result.revision, idempotency_key: newTaskSessionOperationId()};
    await applyAction({operation: "generating", originalOperationId: request.idempotency_key, invoke: () => api.taskSession.generate(request)});
  };

  useEffect(() => {
    if (conversationOnly || !utilityReady || operation !== undefined || savingComposition || intent.changed) return;
    const claim = automaticPlanningClaim(api.taskSession, detail, { expectedTaskSessionId: detail.task_session_id });
    if (!claim || automaticClaim.current === claim || claim.status === "succeeded") return;
    automaticClaim.current = claim;
    if (claim.status === "uncertain") {
      setRetryAction({ operation: "generating", originalOperationId: claim.request.idempotency_key, invoke: () => claim.retry() });
      return;
    }
    void applyAction({ operation: "generating", originalOperationId: claim.request.idempotency_key, invoke: () => claim.start(), retryInvoke: () => claim.retry() }).finally(() => {
      if (claim.status === "idle" && automaticClaim.current === claim) automaticClaim.current = undefined;
    });
  }, [api.taskSession, detail, operation, savingComposition, intent.changed, utilityReady, conversationOnly]);

  const continueCreation = async (): Promise<boolean | void> => {
    if (continueDisabled || (settingsBusy && !canResumeOriginal) || !detail.creation || !detail.creation_document || detail.creation_history) return;
    if (pendingRecoveryMessage) {
      await persistRecoveryMessage(pendingRecoveryMessage);
      return;
    }
    if (conversationRecovery) {
      await applyAction(conversationRecovery);
      return;
    }
    if (continueNeedsIntent) {
      if (!canSubmit) return;
      await send(t("creation.work.continue"), false);
      return;
    }
    const afterSequence = detail.conversation.reduce((sequence, event) => Math.max(sequence, event.sequence), -1);
    const request = {schema_version: 1 as const, task_session_id: detail.task_session_id,
      expected_revision: detail.creation.aggregate_revision, document_revision: detail.creation_document.revision,
      operation_id: newTaskSessionOperationId(), ...(continueChecksImage ? {check_image_task_id:imageOutcome.task_id} : {})};
    return applyAction({operation: "updating", originalOperationId: request.operation_id, invoke: () => api.taskSession.creationContinue(request),
      onSuccess: async result => {
        if (continueChecksImage) {
          setCheckedImageTask(result.creation_image_outcome?.task_id === imageOutcome.task_id ? imageOutcome.task_id : undefined);
          return;
        }
        return handoffPlan(result, {afterSequence});
      }});
  };

  const restoreResource = (activity:ResourceActivity):void => {
    const ref=activity.reference.ref;
    const kind=t(`resourceActivity.kind.${activity.reference.kind==="asset"?"media":activity.reference.ref.kind}`);
    const id=activity.reference.kind==="asset"?activity.reference.ref.asset_id:activity.reference.ref.id;
    const scope=ref.scope.kind==="global"?t("library.scope.global"):`${t("resourceActivity.project")} ${ref.scope.project_id} `;
    void send(t("resourceActivity.restoreRequest",{kind,id,scope}),false);
  };

  const cancel = (): void => {
    const attempt = sendingConversationOnly ? activeConversationSend.current : undefined;
    if (attempt?.phase === "cancelled") return;
    if (attempt?.phase === "uploading") {
      attempt.phase = "cancelled";
      attempt.stopUpload();
      return;
    }
    void invoke("cancelling", (revision) => api.taskSession.cancel({
      expected_revision: revision,
      idempotency_key: attempt?.operationId ?? newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
      ...(attempt ? {conversation_only:true as const} : {}),
    }));
  };
  const cancelQueuedMessage = (message: SeriesQueueMessage): void => {
    void invoke("cancelling", revision => api.taskSession.cancel({
      schema_version: 1, task_session_id: detail.task_session_id, expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(), queued_message_id: message.operation_id,
    }));
  };

  const linkedPlanTurn = [...turns].reverse().find((turn) => turn.planLinks.length > 0);
  const operationStatus = operation ?? (detail.phase === "running"
    ? detail.runs.some(run => run.selected && ["queued", "running"].includes(run.status)) ? "running" : "working"
    : detail.phase === "planning" ? "generating" : "sending");
  const approvePlan = (): void => {
    void invoke("approving", (revision) => api.taskSession.approve({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    }));
  };
  const rejectPlan = (): void => {
    void invoke("rejecting", (revision) => api.taskSession.reject({
      expected_revision: revision,
      idempotency_key: newTaskSessionOperationId(),
      reason: t("agent.rejectReason"),
      schema_version: 1,
      task_session_id: detail.task_session_id,
    })).then(result => { if (result) setRevisePlanAfterMessage(true); });
  };
  const actionLabel = t(active && !canContinueAdopted
    ? sendingConversationOnly ? "agent.action.stop" : "taskSession.action.cancel"
    : conversationOnly ? "taskSession.action.send" : "agent.action.start");
  const queueCancelDisabled = !utilityReady || operation === "loading" || operation === "cancelling";

  return (
    <section className="task-session-conversation" aria-label={t("agent.conversation.label")}>
      <ConversationTraceButton key={detail.task_session_id} trace={trace} host={traceHost} />
      <Chat.Shell sessionId={detail.task_session_id} transcript={
      <div
        aria-live="polite"
        className="task-session-timeline"
        onScroll={(event) => {
          const timeline = event.currentTarget;
          followLatest.current =
            timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop <= 48;
        }}
        ref={setTimeline}
        role="log"
      >
        {(earlier.more || earlier.failed) && <div className="task-history-earlier">
          {earlier.more && <button type="button" className="secondary-button" disabled={earlier.loading}
            onClick={()=>{followLatest.current=false;void earlier.load();}}>
            {t(earlier.loading?"taskHistory.loading":"taskHistory.earlier")}</button>}
          {earlier.failed && <span role="alert">{t("taskHistory.failed")}</span>}
        </div>}
        <Chat.Rows sessionId={detail.task_session_id} keys={rows.map(row => row.key)}>
        {rows.map(row => {
          if ("message" in row) {
            const { message } = row;
            return (
              <div className="task-session-turn" key={row.key} data-row-key={row.key}>
                <article className="agent-message agent-message--user">
                  <Chat.User text={message.message}>
                    {message.images?.length ? <SentMessageImages items={message.images} session={detail.task_session_id} project={api.project}/> : null}
                  </Chat.User>
                  <ConversationSentTime timestamp={message.timestamp}/>
                  <SeriesQueueStatus status={message.status} disabled={queueCancelDisabled} onCancel={() => cancelQueuedMessage(message)} />
                </article>
              </div>
            );
          }
          const { turn, queuedMessage } = row;
          const latest = turn === turns.at(-1);
          const planningNotice=turn.items.findLast(item=>item.payload.type==="system.notice"&&item.payload.notice==="planning_failed");
          const showPlanningStatus=planningNotice!==undefined&&(turn.items.findLast(item=>item.payload.type==="assistant.reply")?.sequence??-1)<planningNotice.sequence;
          const otherNotices=turn.notices.filter(notice=>notice.notice!=="planning_failed" && !recoveryPause(notice));
          const transientReply = !turn.user.recoveryControl && streamingReply?.turnSequence === turn.user.sequence
            ? streamingReply
            : undefined;
          const summarized = summarizedPauseSteps(turn.items);
          const visibleItems = turn.items.filter((item, itemIndex) => {
            if (isFailureReceiptEcho(turn.items,itemIndex)) return false;
            if (isCollaborationProgress(item.payload)) return collaborations.panels.has(item.event_id);
            const group = operations.get(item.event_id);
            return !summarized.has(group?.current.event_id ?? item.event_id) && (!group || group.first.event_id === item.event_id);
          });
          const tail = turn.items.at(-1);
          const allowRecoveryPrompt = latest && !active && detail.conversation_next_cursor === undefined &&
            !seriesQueue.some(message => message.status === "queued");
          const activeStep = latest && active && tail?.payload.type === "creation.stage" && tail.payload.status === "running"
            ? tail.event_id : undefined;
          const showAssistant = visibleItems.some(item=>item.payload.type==="creation.stage" || item.payload.type==="resource.activity" ||
            item.payload.type==="system.notice" && recoveryPause(item.payload)) || turn.activities.length > 0 || turn.reply !== undefined ||
            turn.failure !== undefined || otherNotices.length > 0 || transientReply !== undefined ||
            (latest && active);
          return (
            <div className="task-session-turn" key={turn.key} data-row-key={turn.key}
              data-turn-sequences={[turn.user.sequence,...turn.items.map(event=>event.sequence)].join(" ")}>
              {turn.continued?null:<article className="agent-message agent-message--user">
                <Chat.User text={turn.user.message}>
                  {turn.user.history_quotes?.map(quote=><small className="task-history-credit" key={quote.task_session_id+":"+quote.sequence}>
                    ↳ {quote.display_title} · {t("taskHistory.turn",{number:quote.turn})} · #{quote.sequence}
                  </small>)}
                  {turn.user.images?.length?<SentMessageImages items={turn.user.images} session={detail.task_session_id} project={api.project}/>:null}</Chat.User>
                <ConversationSentTime timestamp={turn.user.timestamp}/>
                {queuedMessage && queuedMessage.status !== "queued" &&
                  !(queuedMessage.status === "failed" && visibleItems.some(item=>item.payload.type==="creation.stage" && item.payload.interruption)) &&
                  <SeriesQueueStatus status={queuedMessage.status} />}
              </article>}
              {!showAssistant ? null : (
                <article className="agent-message agent-message--assistant">
                  <div className="agent-message-bubble task-session-assistant-bubble">
                    <TurnElapsed turn={turn} active={latest&&active} complete={detail.conversation_next_cursor===undefined}/>
                    {turn.items.some(item=>item.creation)?null:<TurnProcessDisclosure activities={turn.activities} live={latest && active} />}
                    {historyRows(visibleItems, operations, interruptedId, activeStep).map(first=>{
                      if (Array.isArray(first)) {
                        const following = latest && active && first.at(-1) === visibleItems.at(-1);
                        return (
                        <Chat.Disclosure key={first[0]!.event_id} className="conversation-work-steps" state={following ? "ongoing" : "idle"}
                          running={following}
                          title={first.length===1 ? t("taskSession.process.single") : t("taskSession.process.summary",{count:first.length})}>
                          {first.map(original=>{
                            const group = operations.get(original.event_id), item = group?.current ?? original;
                            if (item.payload.type!=="creation.stage") return null;
                            const live = activeStep === item.event_id;
                            return <CreationStageCard key={original.event_id} payload={item.payload} stage={item.creation?.stage}
                              revision={item.creation?.document_revision} attempts={group?.events}
                              historical={!live} liveStep={live} compact/>;
                          })}
                        </Chat.Disclosure>
                        );
                      }
                      const group=operations.get(first.event_id),item=group?.current??first;
                      const payload=item.payload;
                      // Continue can reuse the same user turn. Never move an old pause past the resumed work.
                      if (payload.type==="system.notice") {
                        const pause = recoveryPause(payload);
                        if (!pause) return null;
                        const current = allowRecoveryPrompt && tail?.event_id===item.event_id;
                        if (payload.rate_limit) return <RateLimitPause key={item.event_id} limit={payload.rate_limit} allowRecoveryPrompt={current}/>;
                        return current ? <p key={item.event_id} role="alert">{t(pause.guidance)} (<code>{payload.code}</code>)</p> : null;
                      }
                      const panel=collaborations.panels.get(first.event_id);
                      if(panel) return <CollaborationCard key={first.event_id} panel={panel} byAction={collaborations.byAction}
                        active={latest && active || detail.conversation_next_cursor!==undefined}
                        cancelled={latest && !active && detail.last_outcome==="cancelled"}
                        onDraft={draftFollowUp}
                        stop={latest && active && !canContinueAdopted && !queueCancelDisabled ? {label:actionLabel,run:cancel} : undefined}/>;
                      if(payload.type==="resource.activity")return <div key={first.event_id}>{payload.activities.map(activity=><ResourceActivityCard key={`${activity.operation_id}:${JSON.stringify(activity.reference)}`} activity={activity} onOpen={onOpenResource} onRestore={restoreResource} busy={composerBusy}/>)}<OperationAttempts events={group?.events}/></div>;
                      if(payload.type==="assistant.reply")return <div className="task-session-assistant-reply" key={item.event_id}><Chat.Reply text={payload.message} locale={locale} protectedContent={<AssistantMarkdown>{payload.message}</AssistantMarkdown>}/>{payload.previews?.map(ref=><CreationPreview key={ref.id+ref.digest} api={api.taskSession} detail={detail} artifact={ref} documentRevision={item.creation?.document_revision} onCaptureFeedback={api.project?.importMessageImage?captureFeedback:undefined} saveVideo={detail.runs.some(run=>run.artifact_available&&run.task_id===ref.task_id)?savePreview:undefined}/>)}</div>;
                      if(payload.type==="creation.stage") {
                        // The host confirmed that this exact composition stopped after its last journal checkpoint.
                        const interrupted = item.event_id === interruptedId;
                        const historical = payload.interruption ? !allowRecoveryPrompt || tail?.event_id!==item.event_id : activeStep!==item.event_id;
                        return <CreationStageCard key={first.event_id} attempts={group?.events} payload={interrupted ? {...payload, status:"yielded", label:"Creation paused"} : payload} stage={item.creation?.stage} revision={item.creation?.document_revision} historical={historical} partialSeriesAudio={item.event_id===partialSeriesCompletion}/>;
                      }
                      if(item.creation&&payload.type==="process.activity")return <TurnProcessDisclosure key={item.event_id} activities={[{kind:payload.kind,status:payload.status,itemCount:payload.item_count}]} live={latest&&active}/>;
                      return null;
                    })}
                    {turn.reply !== undefined || transientReply === undefined ? null : (
                      <div className={`task-session-streaming-reply${turn.failure === undefined
                        ? ""
                        : " task-session-streaming-reply--incomplete"}`}>
                        <Chat.Reply text={transientReply.text} locale={locale} streaming protectedContent={<AssistantMarkdown>{transientReply.text}</AssistantMarkdown>} />
                        {turn.failure === undefined ? null : (
                          <small>{t("taskSession.reply.incomplete")}</small>
                        )}
                      </div>
                    )}
                    {turn.failure === undefined ? null : <TurnFailure failure={turn.failure} allowRecoveryPrompt={allowRecoveryPrompt} />}
                    {otherNotices.map((notice, noticeIndex) => notice.rate_limit ? (
                      <RateLimitPause key={`${notice.notice}:${String(noticeIndex)}`} limit={notice.rate_limit}
                        compaction={notice.code==="context_compaction_failed"} allowRecoveryPrompt={allowRecoveryPrompt} />
                    ) : notice.notice === "process_unavailable" && notice.code === "creation_cancelled_requires_new_intent" ? (
                      <p key={`${notice.notice}:${String(noticeIndex)}`} role="status">{t("taskSession.notice.creationCancelled")}</p>
                    ) : (
                      <p key={`${notice.notice}:${String(noticeIndex)}`} role="alert">
                        {t(`taskSession.notice.${notice.notice}`)}
                        {notice.code === undefined ? null : <> (<code>{notice.code}</code>)</>}
                      </p>
                    ))}
                    {latest && active && (!activeStep || operation === "cancelling") ? (
                      <p className="task-session-operation" role="status">
                        <Chat.Indicator state="ongoing" size={16} />
                        {t(`taskSession.operation.${operationStatus}`)}
                      </p>
                    ) : null}
                    {detail.plan === undefined || linkedPlanTurn?.key !== turn.key ? null : (
                      <TaskSessionPlanReview
                        busy={operation !== undefined}
                        interactive={detail.phase === "awaiting_approval"&&detail.creation_readiness?.status!=="resource_preparation_pending"}
                        onApprove={approvePlan}
                        onReject={rejectPlan}
                        budget={detail.creation_budget}
                        plan={detail.plan}
                      />
                    )}
                    <TurnActions turn={turn} session={detail.task_session_id}/>
                  </div>
                </article>
              )}
              {showPlanningStatus?<p className="quiet-text" role="status">{t("taskSession.notice.planning_failed")}</p>:null}
            </div>
          );
        })}
        </Chat.Rows>
        {detail.creation_readiness?.status==="resource_preparation_pending"?<p role="status">{t("taskSession.resourcePreparationPending")}</p>:null}
        {imageOutcome ? <p role="status" className="quiet-text">{imageOutcome.asset
          ? t("taskSession.imageOutcomeUnconfirmedAsset", {name:imageOutcome.asset.name, angle:t(`creation.production.view.${imageOutcome.asset.angle}`)})
          : t("taskSession.imageOutcomeUnconfirmed")}</p> : null}
        {imageOutcome && checkedImageTask === imageOutcome.task_id ? <p role="status" className="quiet-text">{t("taskSession.imageOutcomeChecked")}</p> : null}
        {canResumeConfirmed ? <p role="status">{t("taskSession.confirmedResume")}</p> : null}
        {canResumeLocalComposition ? <div className="inline-status">
          <p role="status">{t("taskSession.localCompositionResume")}</p>
          <button type="button" className="secondary-button" disabled={!utilityReady || savingComposition || operation !== undefined}
            onClick={cancel}>{t("taskSession.action.cancel")}</button>
        </div> : null}
        <CreationWork onCaptureFeedback={api.project?.importMessageImage?captureFeedback:undefined} continueBusy={canResumeOriginal ? savingComposition || operation !== undefined : settingsBusy} onContinue={()=>{void continueCreation();}} continueLabel={continueChecksImage?t("creation.work.checkImageOutcome"):undefined} continueDisabled={continueDisabled} onOpenTaskSession={onOpenTaskSession} workspace={api.project} api={api.taskSession} detail={detail} busy={settingsBusy} reviewBusy={composerBusy || (review !== undefined && !matchingReview)} apply={creationApply} onFeedback={text => {pendingIntent.current = undefined; setMessage(text);}}/>
      </div>
      }>
      {detail.plan === undefined || linkedPlanTurn !== undefined ? null : (
        <TaskSessionPlanReview
          busy={operation !== undefined}
          interactive={detail.phase === "awaiting_approval"&&detail.creation_readiness?.status!=="resource_preparation_pending"}
          onApprove={approvePlan}
          onReject={rejectPlan}
          budget={detail.creation_budget}
          plan={detail.plan}
        />
      )}
        <TaskComposer
          className="task-session-composer"
          label={t("taskSession.message.label")}
          disabled={composerBusy && !canRecover && !canContinueAdopted && !canSendConversationOnly}
          id="task-session-message"
          onChange={changeDraft}
          onFiles={transfers.onFiles}
          canSend={canStart}
          actionLabel={actionLabel}
          running={active && !canContinueAdopted}
          onSend={() => void send()}
          {...(operation !== "loading" && operation !== "cancelling" ? {onStop:cancel} : {})}
          placeholder={t("taskSession.message.placeholder")}
          value={message}
          header={<>
            {history.header}
            {incompatibleQuote && <p className="quiet-text" role="status">{t("taskHistory.only")}</p>}
            <DraftImageTray items={imageDrafts} disabled={composerBusy && !canSendConversationOnly} onRemove={index=>{pendingIntent.current=undefined;setImageDrafts(values=>values.filter((_,i)=>i!==index));}}/>
            {addressed && !canFollowUp && operation!=="sending" && <p className="quiet-text" role="status">
              {t("conversation.collaboration.unavailable")}
            </p>}
            {detail.planning_failure&&!composerBusy?<p className="quiet-text" role="status">{(detail.planning_failure.error.diagnostic ? agentDiagnosticFailureLabel(detail.planning_failure.error,t) : undefined) ?? t("taskSession.notice.planning_failed")}</p>:null}
            {showLocalEdit && <button className="secondary-button" type="button"
              disabled={incompatibleQuote || addressed || !canEditLocal || !hasMessage} onClick={()=>void send(message.trim(),true,true)}>
              {t("taskSession.editLocalOnly")}
            </button>}
            {conversationOnly ? <p className="quiet-text" role="status">{t("taskSession.conversationOnly")}</p> : <>
              {(conversationRecovery||pendingRecoveryMessage)&&(!composerBusy||canRecover)?<p className="quiet-text" role="status">{t("taskSession.operationRecovery.conversation")}</p>:null}
              {needsExecutionReconciliation && !canResumeLocalComposition ? <p className="quiet-text" role="status">{t("taskSession.intentReconciliationRequired")}</p> : detail.creation_intent_required ? <p className="quiet-text" role="status">{t("taskSession.intentRequired")}</p> : null}
              {detail.phase !== "running" && detail.phase !== "planning" && detail.creation?.recoverable_status.code === "model_result_unknown" ? <p className="quiet-text" role="status">{t(canRetryUnknownModel?"taskSession.modelUnknownRetry":"taskSession.modelUnknown")}</p> : null}
              {revisePlanAfterMessage ? <p role="status">{t("taskSession.planRevisionRequested")}</p> : null}
            </>}
          </>}
          attachments={<>
            {transfers.status}
            <AgentComposerAttachments previewFiles={transfers.previewFiles} items={[...attachments.items,...materialItems]} disabled={settingsBusy || importingContext}
              onRemove={ids => {
                if (materialItems.some(item => ids.includes(item.id))) {
                  updateMaterials(intent.value.materials.filter(ref => !ids.includes(creationAssetReferenceKey(ref))));
                  return;
                }
                if (!resolvedComposition) return;
                const files = resolvedComposition.file_references;
                void persistComposition({
                  ...resolvedComposition,
                  source_selections: removeTaskSourceAttachments(sourceSelections, ids),
                  ...(files ? { file_references: files.filter(reference => !ids.includes(reference.id)) } : {}),
                });
              }} />
          </>}
          footer={<>
            {resolvedComposition || conversationOnly ? null : <p className="inline-status" role="status">旧上下文已保留。请重新选择或导入知识与技能参考后继续。</p>}
          </>}
        >
          <div className="agent-composer-toolbar agent-composer-toolbar--compact">
            {history.button}
            <ComposerAddMenu disabled={settingsBusy} sourceRequest={sources.request}>
              {sources.shotPicker}
              {detail.creation && <AgentMaterialPicker api={api} currentProject={detail.project_id} selected={intent.value.materials}
                disabled={settingsBusy || conversationOnly} onChange={updateMaterials}/>}
              <TaskSourceControls api={api.taskResources} target={{kind:"task",task_session_id:detail.task_session_id}} selected={sourceSelections} disabled={settingsBusy} onChange={selected=>{void persistComposition({...resolvedComposition,...buildTaskComposition(selected,storedModelOverrides,resolvedComposition?.file_references)});}} onValidityChange={setSelectedSkillsValid}
                onResourceLabels={attachments.onResourceLabels} onImportingChange={setImportingContext}
                fileContext={api.project?{api:api.project,scope:detail.project_id?{kind:"project",project_id:detail.project_id}:{kind:"global"},taskSessionId:detail.task_session_id,references:resolvedComposition?.file_references??[],onAdd:async reference=>{const current=fileReceiver.current.composition;if(!current)throw Error("agent_file_composition_unavailable");const scope=detail.project_id?{kind:"project",project_id:detail.project_id}:{kind:"global"};if(JSON.stringify(reference.scope)!==JSON.stringify(scope))throw Error("agent_file_scope_mismatch");if(!await fileReceiver.current.persist({...current,file_references:appendAgentFileReference(current.file_references??[],reference)}))throw Error("agent_file_reference_not_saved");}}:undefined}/>
            </ComposerAddMenu>
            {resolvedComposition && <PermissionChoice value={resolvedComposition.permission_mode ?? "workspace-write"}
              disabled={settingsBusy} onChange={permission_mode => void persistComposition({...resolvedComposition,permission_mode})}/>}
            {availability === undefined ? null : (
              <AgentModelSettings compact
                providers={api.providers}
                onPlanningVerified={agent.refreshAvailability}
                availability={availability}
                disabled={settingsBusy || currentAvailability === undefined}
                pinned={pinnedModels}
                onChange={(next) => void persistComposition({
                  ...composition,
                  ...(next === undefined ? { model_overrides: undefined } : { model_overrides: next }),
                })}
                {...(modelOverrides === undefined ? {} : { modelOverrides })}
              />
            )}
          </div>
        </TaskComposer>
        <ConversationMetrics trace={trace}/>
      </Chat.Shell>
    </section>
  );
}

/** Group only contiguous routine steps. Do not move
 * previews, replies, planning decisions, unresolved work or error receipts. */
function historyRows(items: TaskConversationEventV1[], operations: ReturnType<typeof conversationOperations>, interruptedId?: string, activeStep?: string) {
  const rows:(TaskConversationEventV1 | TaskConversationEventV1[])[]=[];
  for (const first of items) {
    const current=operations.get(first.event_id)?.current ?? first;
    const {payload}=current;
    if (current.event_id !== interruptedId && payload.type==="creation.stage" && !payload.review && !payload.summary?.disposition &&
        !(payload.rate_limit && current.event_id === activeStep) &&
        (payload.status==="running" || payload.status==="completed") &&
        /^(?:Model |Action |Context compaction )/u.test(payload.label)) {
      const prior=rows.at(-1);
      if (Array.isArray(prior)) prior.push(first);
      else rows.push([first]);
    } else rows.push(first);
  }
  return rows;
}

function SeriesQueueStatus({status, disabled, onCancel}: {status: SeriesQueueMessage["status"]; disabled?: boolean; onCancel?: () => void}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="task-session-queue-status">
      <span className="quiet-text" role={status === "failed" ? "alert" : "status"}>{t(`taskSession.seriesQueue.${status}`)}</span>
      {status === "queued" && onCancel ? <button className="secondary-button" disabled={disabled} onClick={onCancel} type="button">{t("taskSession.seriesQueue.cancel")}</button> : null}
    </div>
  );
}

function TurnElapsed({turn,active,complete}:{readonly turn:TaskConversationTurn;readonly active:boolean;readonly complete:boolean}):React.JSX.Element {
  const live=complete&&taskConversationTiming(turn,{active,now:Date.now()}).live;
  const now=useConversationClock(live);
  const timing=taskConversationTiming(turn,{active,now});
  return <ConversationElapsed durationMs={complete?timing.elapsedMs:undefined} live={timing.live}/>;
}

function TurnProcessDisclosure({
  activities,
  live,
}: {
  readonly activities: readonly TaskConversationActivity[];
  readonly live: boolean;
}): React.JSX.Element | null {
  const { t } = useI18n();
  const { Disclosure } = useWorkspaceClient().chat;
  if (activities.length === 0) return null;
  return (
    <Disclosure className="task-session-process" running={live} title={activities.length===1?t("taskSession.process.single"):t("taskSession.process.summary", { count: activities.length })}
      state={activities.some(activity => activity.status === "failed") ? "error" : live ? "ongoing" : "done"}>
      <ul>
        {activities.map((activity) => (
          <li key={activity.kind}>
            <span>{t(`taskSession.process.${activity.kind}`)}</span>
            <span>{t(`taskSession.process.status.${activity.status}`)}</span>
            <strong>{activity.itemCount}</strong>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** Retain diagnostic steps for timing and trace, showing only the adjacent alert in the conversation. */
function summarizedPauseSteps(items:readonly TaskConversationEventV1[]) {
  const steps = new Set<string>();
  for (const [index,item] of items.entries()) {
    if (item.payload.type !== "creation.stage" || item.payload.status !== "yielded" || item.payload.interruption) continue;
    const before = items[index-1], after = items[index+1]?.payload;
    if (before?.payload.type === "assistant.failure" && before.payload.rate_limit) steps.add(item.event_id);
    if (after?.type !== "system.notice" || !after.rate_limit) continue;
    steps.add(item.event_id);
    if (after.code === "context_compaction_failed" && before?.payload.type === "creation.stage" &&
        before.payload.summary?.operation === "compaction" && before.payload.rate_limit) steps.add(before.event_id);
  }
  return steps;
}

function RateLimitPause({limit,compaction,allowRecoveryPrompt}: {limit:ConversationModelRateLimit;compaction?:boolean;allowRecoveryPrompt:boolean}): React.JSX.Element {
  const {t,locale} = useI18n();
  const {title,details,action} = formatModelRateLimit(limit,t,locale,compaction);
  return <div className="task-session-turn-failure" role={allowRecoveryPrompt ? "alert" : undefined}>
    <strong>{title}</strong>
    {details && <p>{details}</p>}
    {allowRecoveryPrompt && <p>{action}</p>}
  </div>;
}

function TurnFailure({ failure, allowRecoveryPrompt }: { readonly failure: TaskConversationFailure; readonly allowRecoveryPrompt:boolean }): React.JSX.Element {
  const { t } = useI18n();
  if (failure.rate_limit) return <RateLimitPause limit={failure.rate_limit} allowRecoveryPrompt={allowRecoveryPrompt} />;
  const label = formatTaskConversationFailure(failure, t);
  return (
    <div className="task-session-turn-failure" role="alert">
      <strong>{t("taskSession.failure.heading")}</strong>
      <p>{t(`taskSession.failure.stage.${failure.stage}`)} · <code>{failure.code}</code></p>
      <p>{label.reason}</p>
      <p>{label.action}</p>
    </div>
  );
}

function TaskSessionPlanReview({
  budget,
  busy,
  interactive,
  onApprove,
  onReject,
  plan,
}: {
  readonly busy: boolean;
  readonly interactive: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly plan: AgentPlanSummaryV1;
  readonly budget: TaskSessionDetailViewV1["creation_budget"];
}): React.JSX.Element {
  const { t } = useI18n();
  const actions = (close?: () => void) => !interactive ? null : <div className="agent-plan-actions">
    <button className="secondary-button secondary-button--danger" disabled={busy} onClick={()=>{close?.();onReject();}} type="button">
      {t("agent.action.revise")}
    </button>
    <button className="action-button" disabled={busy} onClick={()=>{close?.();onApprove();}} type="button">
      {t("taskSession.action.approve")}
    </button>
  </div>;
  return (
    <ConversationDetails actions={actions()} ownerKey={`${plan.plan_id}:${plan.bundle_digest}`} title={t("agent.review.heading")} summary={t("conversation.review.summary", {steps:plan.steps.length,seconds:Math.ceil(plan.estimates.time_ms/1000)})}>{close=><section className="agent-plan-review">
      <ol className="agent-step-list">
        {plan.steps.map((step) => <li key={step.id}><strong>{step.description}</strong></li>)}
      </ol>
      <dl className="agent-plan-metrics">
        <div><dt>{t("agent.review.time")}</dt><dd>{Math.ceil(plan.estimates.time_ms / 1_000)} {t("taskSession.seconds")}</dd></div>
        <div><dt>{t("agent.review.tools")}</dt><dd>{plan.estimates.tool_calls}</dd></div>
        <div><dt>{t("agent.review.approvals")}</dt><dd>{plan.estimates.approval_points}</dd></div>
      </dl>
      {budget ? <p className="quiet-text">{t("creation.maxCalls")}: {budget.max_calls===null?t("settings.task.unlimited"):budget.max_calls}</p> : null}
      <p className="quiet-text agent-plan-estimate-note">{t("agent.review.estimateNote")}</p>
      {actions(close)}
    </section>}</ConversationDetails>
  );
}
