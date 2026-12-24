import type { BatchEvent, TaskEvent } from "../../../../preload/api.js";
import type {
  DesktopBatchCreateInputV2,
  RendererCapabilityCatalog,
  TaskCreationPresetV1,
  TaskCreationDefaultsV1,
  TaskCreationWarning,
  TaskWorkspaceSelectionV1,
} from "@onepix/contracts";
import type { AgentDocumentViewV1 } from "@onepix/contracts";
import type { AgentPlanSummaryV1 } from "@onepix/contracts";
import { motionMediaKind } from "@onepix/application";
import { supportsQwenVisionVideo, videoSourceImportPolicy, videoSourceImportPurpose, videoSourceRolesForSelection, type TaskId } from "@onepix/domain";
import type { ManualTaskCreationDraftV1 } from "@onepix/domain";
import {
  Blend,
  Clapperboard,
  FileText,
  Images,
  ListVideo,
  ListChecks,
  SlidersHorizontal,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AgentSessionRecoveryScope } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { TemplateEntryRequest } from "../templates/template-entry.js";
import { AssetCreateForm } from "./AssetCreateForm.js";
import { ActionTransferForm } from "./ActionTransferForm.js";
import { AgentPlanningWorkspace } from "./AgentPlanningWorkspace.js";
import {
  BatchActivity,
  type BatchActivityState,
} from "./BatchActivity.js";
import { BatchCreateForm } from "./BatchCreateForm.js";
import { DigitalHumanForm } from "./DigitalHumanForm.js";
import { ImageToVideoForm } from "./ImageToVideoForm.js";
import { QuickCreateForm } from "./QuickCreateForm.js";
import { ProductionManifestForm } from "./ProductionManifestForm.js";
import {
  TaskActivity,
  type ActivityWarning,
  type TaskActivityState,
  type TaskPhase,
} from "./TaskActivity.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import type {
  DirectFileReferenceValue,
  TaskFileReferenceTarget,
} from "./task-file-reference.js";
import { resolveTaskCreationPreset } from "./task-creation-preset.js";

type Api = WorkspaceScopedOnePixApi;

interface TaskWorkspaceProps {
  readonly agentWorkspace: TaskWorkspaceSelectionV1;
  readonly api: Api;
  readonly contextControls?: React.ReactNode;
  readonly creationPreset?: TaskCreationPresetV1;
  readonly defaultCreationSurface?: "agent" | "direct";
  readonly durableAgentComposer?: React.ReactNode;
  readonly durableAgentActive?: boolean;
  readonly durableAgentFileReferenceTarget?: TaskFileReferenceTarget|undefined;
  readonly initialCreationSurface?: "agent" | "direct";
  readonly initialManualDraft?: ManualTaskCreationDraftV1;
  readonly initialStyleRef?: import("@onepix/domain").StyleRevisionRef;
  readonly onActiveChange?: (active: boolean, manifestBusy?: boolean) => void;
  readonly onManifestStart?: () => void;
  readonly onDirectStartFailed?: () => void;
  readonly onDirectStarted?: () => void;
  readonly onFileReferenceTargetChange?: ((
    target: TaskFileReferenceTarget | undefined,
  ) => void) | undefined;
  readonly onPlanningDraftChange?: (draft: ManualTaskCreationDraftV1 | undefined) => void;
  readonly projectId?: string;
  readonly recoverAgentSession?: boolean;
  readonly agentSessionRecoveryScope?: AgentSessionRecoveryScope;
  readonly templateEntry?: TemplateEntryRequest;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

interface SubscriptionOwnerBase {
  dispose: (() => void) | undefined;
  disposeRequested: boolean;
  disposed: boolean;
  readonly generation: number;
}

interface TaskSubscriptionOwner extends SubscriptionOwnerBase {
  readonly kind: "task";
  readonly taskId: string;
}

interface BatchSubscriptionOwner extends SubscriptionOwnerBase {
  readonly batchId: string;
  readonly kind: "batch";
}

type SubscriptionOwner = BatchSubscriptionOwner | TaskSubscriptionOwner;

export function TaskWorkspace({
  agentWorkspace,
  api,
  contextControls,
  creationPreset,
  defaultCreationSurface = "direct",
  durableAgentComposer,
  durableAgentActive = false,
  durableAgentFileReferenceTarget,
  initialCreationSurface: requestedCreationSurface,
  initialManualDraft,
  initialStyleRef,
  onActiveChange,
  onManifestStart,
  onDirectStartFailed,
  onDirectStarted,
  onFileReferenceTargetChange,
  onPlanningDraftChange,
  projectId,
  recoverAgentSession = true,
  agentSessionRecoveryScope,
  templateEntry,
  utilityReady,
  workflowCatalogRevision,
}: TaskWorkspaceProps): React.JSX.Element {
  const { t } = useI18n();
  const initialTaskDraft = initialManualDraft ?? creationPreset?.draft;
  const initialCreationSurface = requestedCreationSurface ?? (initialTaskDraft === undefined
    ? defaultCreationSurface
    : "direct");
  const [activity, setActivity] = useState<TaskActivityState>();
  const [batchActivity, setBatchActivity] = useState<BatchActivityState>();
  const [agentActive, setAgentActive] = useState(false);
  const [agentInitializing, setAgentInitializing] = useState(
    durableAgentComposer === undefined && initialCreationSurface === "agent" && utilityReady,
  );
  const [capabilityCatalog, setCapabilityCatalog] =
    useState<RendererCapabilityCatalog>({ defaults: {}, entries: [] });
  const [capabilityCatalogLoading, setCapabilityCatalogLoading] = useState(true);
  const resolvedCreationPreset = useMemo(() => {
    if (creationPreset === undefined) return undefined;
    if (capabilityCatalogLoading) {
      return {
        configuration: undefined,
        omittedSelections: [],
        warnings: creationPreset.warnings,
      };
    }
    return resolveTaskCreationPreset(creationPreset, capabilityCatalog);
  }, [capabilityCatalog, capabilityCatalogLoading, creationPreset]);
  const effectiveInitialConfiguration = resolvedCreationPreset?.configuration;
  const omittedSelections = resolvedCreationPreset?.omittedSelections ?? [];
  const [creationSurface, setCreationSurface] = useState<"agent" | "direct">(
    initialCreationSurface,
  );
  const [creationKind, setCreationKind] = useState<
    "assets" | "avatar" | "batch" | "motion" | "script" | "transfer" | "manifest"
  >(initialTaskDraft === undefined || initialTaskDraft.kind === "agent"
    ? "script"
    : initialTaskDraft.kind);
  const [localMotionVideo, setLocalMotionVideo] = useState(false);
  const [manifestBusy, setManifestBusy] = useState(false);
  const [manifestTarget, setManifestTarget] = useState<TaskFileReferenceTarget>();
  const [taskCreationDefaults, setTaskCreationDefaults] =
    useState<TaskCreationDefaultsV1>();
  const [prepareCycle, setPrepareCycle] = useState(0);
  const [preparedTaskId, setPreparedTaskId] = useState<TaskId>();
  const [directFile, setDirectFile] = useState<{
    projectId: TaskWorkspaceSelectionV1["project_id"];
    reference: DirectFileReferenceValue;
  }>();
  // A newly mounted form reads its initial reference before effects clean up
  // the previous receiver. Never offer another project's reference to it.
  const directFileReference = directFile?.projectId === agentWorkspace.project_id ? directFile?.reference : undefined;
  const [agentDocument, setAgentDocument] = useState<AgentDocumentViewV1>();
  const activityRef = useRef<TaskActivityState | undefined>(undefined);
  const batchActivityRef = useRef<BatchActivityState | undefined>(undefined);
  const controlGeneration = useRef(0);
  const catalogGeneration = useRef(0);
  const controlInFlight = useRef(false);
  const mounted = useRef(false);
  const onActiveChangeRef = useRef(onActiveChange);
  const ownerRef = useRef<SubscriptionOwner | undefined>(undefined);
  const taskGeneration = useRef(0);
  const fileTargetGeneration = useRef(0);
  const appliedTemplateEntryRequest = useRef<number | undefined>(undefined);

  useEffect(() => {
    setPreparedTaskId(undefined);
  }, [creationKind, creationSurface]);

  useEffect(() => {
    setDirectFile(undefined);
  }, [creationKind, creationSurface, agentWorkspace.project_id]);

  const selectCreationKind = useCallback((kind: typeof creationKind): void => {
    setDirectFile(undefined);
    setTaskCreationDefaults(undefined);
    setCreationKind(kind);
  }, []);

  const planningDefaultsChanged = useCallback((
    defaults: TaskCreationDefaultsV1 | undefined,
  ): void => {
    setTaskCreationDefaults(defaults);
    onPlanningDraftChange?.(defaults?.draft);
  }, [onPlanningDraftChange]);

  const replaceActivity = useCallback((next: TaskActivityState | undefined) => {
    activityRef.current = next;
    setActivity(next);
  }, []);

  const replaceBatchActivity = useCallback((
    next: BatchActivityState | undefined,
  ) => {
    batchActivityRef.current = next;
    setBatchActivity(next);
  }, []);

  const tryDispose = useCallback((owner: SubscriptionOwner) => {
    if (!owner.disposeRequested || owner.disposed || owner.dispose === undefined) {
      return;
    }
    owner.disposed = true;
    const dispose = owner.dispose;
    owner.dispose = undefined;
    try {
      dispose();
    } catch {
      // The local owner is already inactive.
    }
  }, []);

  const releaseOwner = useCallback((owner = ownerRef.current) => {
    if (owner === undefined) {
      return;
    }
    if (ownerRef.current === owner) {
      ownerRef.current = undefined;
    }
    owner.disposeRequested = true;
    tryDispose(owner);
  }, [tryDispose]);

  const releaseIntoFreshDocument = useCallback((owner: TaskSubscriptionOwner) => {
    releaseOwner(owner);
    setPrepareCycle((value) => value + 1);
  }, [releaseOwner]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controlGeneration.current += 1;
      catalogGeneration.current += 1;
      taskGeneration.current += 1;
      controlInFlight.current = false;
      releaseOwner();
    };
  }, [releaseOwner]);

  const receiveTask = useCallback((
    owner: TaskSubscriptionOwner,
    event: TaskEvent,
  ) => {
    if (
      !mounted.current ||
      owner.disposed ||
      owner.disposeRequested ||
      ownerRef.current !== owner ||
      owner.generation !== taskGeneration.current
    ) {
      return;
    }
    const current = activityRef.current;
    const incoming = eventPhase(event.event_type);
    if (current?.phase === "completed" || current?.phase === "cancelled") {
      return;
    }
    if (current?.phase === "cancelling" && incoming === "running") {
      return;
    }
    controlGeneration.current += 1;
    controlInFlight.current = false;
    const next: TaskActivityState = {
      action: event.action,
      ...(event.event_type === "failed" || event.event_type === "cancelled"
        ? { error: event.error }
        : {}),
      phase: incoming,
      ...(event.event_type === "completed" && event.playback !== undefined
        ? { playback: event.playback }
        : {}),
      progress: event.progress,
      warnings: event.event_type === "completed"
        ? projectedWarnings(event.output)
        : current?.warnings ?? [],
    };
    replaceActivity(next);
    if (
      incoming === "completed" ||
      incoming === "cancelled" ||
      (event.event_type === "failed" && event.error.retryable !== true)
    ) {
      releaseIntoFreshDocument(owner);
    }
  }, [releaseIntoFreshDocument, replaceActivity]);

  const onStarted = useCallback((taskId: string) => {
    if (!mounted.current) {
      void api.task.cancel(taskId).catch(() => undefined);
      return;
    }
    releaseOwner();
    const generation = ++taskGeneration.current;
    const owner: SubscriptionOwner = {
      dispose: undefined,
      disposeRequested: false,
      disposed: false,
      generation,
      kind: "task",
      taskId,
    };
    ownerRef.current = owner;
    replaceBatchActivity(undefined);
    replaceActivity({
      action: "Task started",
      phase: "running",
      progress: 0,
      warnings: [],
    });
    try {
      owner.dispose = api.task.subscribe(
        taskId,
        (event) => receiveTask(owner, event),
      );
      tryDispose(owner);
    } catch {
      releaseIntoFreshDocument(owner);
      void api.task.cancel(taskId).catch(() => undefined);
      replaceActivity({
        action: "Task could not be started",
        error: { message: "Task could not be started", retryable: false },
        phase: "failed",
        progress: 0,
        warnings: [],
      });
    }
    onDirectStarted?.();
  }, [
    api,
    receiveTask,
    releaseIntoFreshDocument,
    releaseOwner,
    replaceActivity,
    replaceBatchActivity,
    onDirectStarted,
    tryDispose,
  ]);

  const receiveBatch = useCallback((
    owner: BatchSubscriptionOwner,
    event: BatchEvent,
  ) => {
    if (
      !mounted.current ||
      owner.disposed ||
      owner.disposeRequested ||
      ownerRef.current !== owner ||
      owner.generation !== taskGeneration.current
    ) {
      return;
    }
    const current = batchActivityRef.current;
    if (current === undefined || ["cancelled", "completed", "failed"].includes(
      current.phase,
    )) {
      return;
    }
    if (current.phase === "cancelling" && event.phase === "running") return;
    controlGeneration.current += 1;
    controlInFlight.current = false;
    replaceBatchActivity({
      activity: event,
      ...(event.error === undefined ? {} : { error: event.error.message }),
      phase: event.phase,
      topics: current.topics,
    });
    if (["cancelled", "completed", "failed"].includes(event.phase)) {
      releaseOwner(owner);
    }
  }, [releaseOwner, replaceBatchActivity]);

  const onBatchStarting = useCallback((input: DesktopBatchCreateInputV2) => {
    releaseOwner();
    replaceActivity(undefined);
    replaceBatchActivity({ phase: "starting", topics: input.topics });
  }, [releaseOwner, replaceActivity, replaceBatchActivity]);

  const onBatchStartFailed = useCallback((input: DesktopBatchCreateInputV2) => {
    releaseOwner();
    replaceBatchActivity({
      error: "Batch could not be started",
      phase: "failed",
      topics: input.topics,
    });
    onDirectStartFailed?.();
  }, [onDirectStartFailed, releaseOwner, replaceBatchActivity]);

  const subscribeBatch = useCallback((
    batchId: string,
    topics: readonly string[],
  ) => {
    if (!mounted.current) {
      void api.batch.cancel(batchId).catch(() => undefined);
      return;
    }
    releaseOwner();
    const generation = ++taskGeneration.current;
    const owner: BatchSubscriptionOwner = {
      batchId,
      dispose: undefined,
      disposeRequested: false,
      disposed: false,
      generation,
      kind: "batch",
    };
    ownerRef.current = owner;
    replaceActivity(undefined);
    replaceBatchActivity({ phase: "running", topics });
    try {
      owner.dispose = api.batch.subscribe(
        batchId,
        (event) => receiveBatch(owner, event),
      );
      tryDispose(owner);
    } catch {
      releaseOwner(owner);
      void api.batch.cancel(batchId).catch(() => undefined);
      replaceBatchActivity({
        error: "Batch could not be started",
        phase: "failed",
        topics,
      });
    }
  }, [
    api,
    receiveBatch,
    releaseOwner,
    replaceActivity,
    replaceBatchActivity,
    tryDispose,
  ]);

  const onBatchStarted = useCallback((
    batchId: string,
    input: DesktopBatchCreateInputV2,
  ) => {
    subscribeBatch(batchId, input.topics);
    onDirectStarted?.();
  }, [onDirectStarted, subscribeBatch]);

  const onAgentExecutionStarted = useCallback((
    taskId: string,
    execution: AgentPlanSummaryV1["execution"],
  ) => {
    if (execution?.kind === "batch") {
      subscribeBatch(taskId, execution.topics);
      return;
    }
    onStarted(taskId);
  }, [onStarted, subscribeBatch]);

  const cancelTask = useCallback(async () => {
    const owner = ownerRef.current;
    const current = activityRef.current;
    if (
      owner?.kind !== "task" ||
      current === undefined ||
      controlInFlight.current
    ) {
      return;
    }
    controlInFlight.current = true;
    const generation = ++controlGeneration.current;
    replaceActivity({ ...current, action: "Cancelling task", phase: "cancelling" });
    try {
      await api.task.cancel(owner.taskId);
      if (
        mounted.current &&
        generation === controlGeneration.current &&
        ownerRef.current === owner
      ) {
        replaceActivity({
          ...activityRef.current!,
          action: "Task cancelled",
          error: { message: "Task cancelled", retryable: false },
          phase: "cancelled",
        });
        releaseIntoFreshDocument(owner);
      }
    } catch {
      if (mounted.current && generation === controlGeneration.current && ownerRef.current === owner) {
        replaceActivity({
          ...activityRef.current!,
          action: "Task control failed",
          error: { message: "Task control failed", retryable: true },
          phase: "failed",
        });
      }
    } finally {
      if (generation === controlGeneration.current) {
        controlInFlight.current = false;
      }
    }
  }, [api, releaseIntoFreshDocument, replaceActivity]);

  const resume = useCallback(async () => {
    const owner = ownerRef.current;
    const current = activityRef.current;
    if (
      owner?.kind !== "task" ||
      current === undefined ||
      controlInFlight.current
    ) {
      return;
    }
    controlInFlight.current = true;
    const generation = ++controlGeneration.current;
    replaceActivity({ ...current, action: "Resuming task", phase: "resuming" });
    try {
      await api.task.resume(owner.taskId);
      if (mounted.current && generation === controlGeneration.current && ownerRef.current === owner) {
        replaceActivity({ ...activityRef.current!, action: "Task resumed", phase: "running" });
      }
    } catch {
      if (mounted.current && generation === controlGeneration.current && ownerRef.current === owner) {
        replaceActivity({
          ...activityRef.current!,
          action: "Task control failed",
          error: { message: "Task control failed", retryable: true },
          phase: "failed",
        });
      }
    } finally {
      if (generation === controlGeneration.current) {
        controlInFlight.current = false;
      }
    }
  }, [api, replaceActivity]);

  const cancelBatch = useCallback(async () => {
    const owner = ownerRef.current;
    const current = batchActivityRef.current;
    if (
      owner?.kind !== "batch" ||
      current === undefined ||
      controlInFlight.current
    ) {
      return;
    }
    controlInFlight.current = true;
    const generation = ++controlGeneration.current;
    replaceBatchActivity({ ...current, phase: "cancelling" });
    try {
      await api.batch.cancel(owner.batchId);
    } catch {
      if (
        mounted.current &&
        generation === controlGeneration.current &&
        ownerRef.current === owner
      ) {
        replaceBatchActivity({
          ...batchActivityRef.current!,
          error: "Batch control failed",
          phase: current.activity?.phase ?? "running",
        });
      }
    } finally {
      if (generation === controlGeneration.current) {
        controlInFlight.current = false;
      }
    }
  }, [api, replaceBatchActivity]);

  const stopAgentExecution = useCallback(() => {
    if (ownerRef.current?.kind === "batch") {
      void cancelBatch();
      return;
    }
    void cancelTask();
  }, [cancelBatch, cancelTask]);

  const onTaskStarting = useCallback(() => {
    replaceBatchActivity(undefined);
    replaceActivity({
      action: "Starting task",
      phase: "starting",
      progress: 0,
      warnings: [],
    });
  }, [replaceActivity, replaceBatchActivity]);

  const onTaskStartFailed = useCallback(() => {
    replaceBatchActivity(undefined);
    replaceActivity({
      action: "Task could not be started",
      error: { message: "Task could not be started", retryable: false },
      phase: "failed",
      progress: 0,
      warnings: [],
    });
    onDirectStartFailed?.();
  }, [onDirectStartFailed, replaceActivity, replaceBatchActivity]);

  const taskActive = activity?.phase === "starting" || (
    ownerRef.current?.kind === "task" && activity !== undefined && ![
      "cancelled",
      "completed",
    ].includes(activity.phase)
  );
  const batchActive = batchActivity?.phase === "starting" || (
    ownerRef.current?.kind === "batch" && batchActivity !== undefined && ![
      "cancelled",
      "completed",
      "failed",
    ].includes(batchActivity.phase)
  );
  const active = taskActive || batchActive || agentActive || durableAgentActive || manifestBusy;
  const agentFileReferencesAvailable = durableAgentComposer === undefined;
  const agentExecutionActive = (
    ownerRef.current?.kind === "task" && activity !== undefined
  ) || (
    ownerRef.current?.kind === "batch" && batchActivity !== undefined
  );
  const agentExecutionStopping = activity?.phase === "cancelling" ||
    activity?.phase === "resuming" ||
    batchActivity?.phase === "cancelling";
  useEffect(() => {
    const generation = ++catalogGeneration.current;
    if (active) return;
    if (!utilityReady) {
      setCapabilityCatalog({ defaults: {}, entries: [] });
      setCapabilityCatalogLoading(false);
      return;
    }
    setCapabilityCatalogLoading(true);
    void api.providers.capabilityCatalog().then(
      (catalog) => {
        if (!mounted.current || generation !== catalogGeneration.current) return;
        setCapabilityCatalog(catalog);
        setCapabilityCatalogLoading(false);
      },
      () => {
        if (!mounted.current || generation !== catalogGeneration.current) return;
        setCapabilityCatalog({ defaults: {}, entries: [] });
        setCapabilityCatalogLoading(false);
      },
    );
  }, [active, api, utilityReady, workflowCatalogRevision]);
  const assetAnalysisSelection = taskCreationDefaults?.capability_defaults.analysis?.selection;
  const videoSelection = taskCreationDefaults?.capability_defaults.video?.selection;
  const orderedMotion = creationKind === "motion" && videoSelection !== undefined && videoSourceRolesForSelection(videoSelection).length > 0;
  useEffect(() => {
    const generation = ++fileTargetGeneration.current;
    if (onFileReferenceTargetChange === undefined) return;
    const receiveAgent = (document: AgentDocumentViewV1): void => {
      if (generation === fileTargetGeneration.current) setAgentDocument(document);
    };
    const receiveDirect = (reference: DirectFileReferenceValue): void => {
      if (generation === fileTargetGeneration.current) {
        setDirectFile({ projectId: agentWorkspace.project_id, reference });
      }
    };
    const target: TaskFileReferenceTarget | undefined = active
      ? undefined
      : creationSurface === "agent"
      ? agentFileReferencesAvailable?{ kind: "agent", receive: receiveAgent, planning: { workspace: agentWorkspace } }:durableAgentFileReferenceTarget
      : creationKind === "manifest"
      ? manifestTarget
      : preparedTaskId === undefined
      ? undefined
      : {
        ...(orderedMotion && videoSelection ? { importPurpose: (mime: string) => {
          const kind = mime.split("/")[0];
          return kind === "audio" || kind === "image" || kind === "video" ? videoSourceImportPurpose(videoSelection, kind) : undefined;
        }} : {}),
        ...(creationKind === "assets" && assetAnalysisSelection && supportsQwenVisionVideo(assetAnalysisSelection)
          ? { assetAnalysisSelection } : {}),
        accepts: mediaType => {
          if (!orderedMotion || !videoSelection) return acceptsFileReference(creationKind, mediaType);
          const kind = mediaType.split("/")[0];
          if (kind !== "video" && kind !== "audio" && kind !== "image" || kind === "video" && !localMotionVideo) return false;
          const roles = videoSourceRolesForSelection(videoSelection);
          if (!roles.some(role => motionMediaKind(role) === kind)) return false;
          const purpose = videoSourceImportPurpose(videoSelection, kind);
          return !purpose || videoSourceImportPolicy(purpose, kind)?.mediaTypes.some(mime => mime === mediaType) === true;
        },
        kind: "direct",
        receive: receiveDirect,
        taskId: preparedTaskId,
      };
    onFileReferenceTargetChange(target);
    return () => {
      if (generation === fileTargetGeneration.current) {
        fileTargetGeneration.current += 1;
        onFileReferenceTargetChange(undefined);
      }
    };
  }, [active, assetAnalysisSelection, agentFileReferencesAvailable, durableAgentFileReferenceTarget, agentWorkspace, creationKind, creationSurface, manifestTarget, orderedMotion, localMotionVideo, videoSelection, onFileReferenceTargetChange, preparedTaskId]);
  useEffect(() => {
    onActiveChange?.(active, manifestBusy);
  }, [active, manifestBusy, onActiveChange]);

  useEffect(() => {
    onActiveChangeRef.current = onActiveChange;
  }, [onActiveChange]);

  useEffect(() => () => onActiveChangeRef.current?.(false), []);

  useEffect(() => {
    if (templateEntry === undefined) {
      appliedTemplateEntryRequest.current = undefined;
      return;
    }
    if (
      active ||
      agentInitializing ||
      appliedTemplateEntryRequest.current === templateEntry.requestId
    ) return;
    appliedTemplateEntryRequest.current = templateEntry.requestId;
    setTaskCreationDefaults(undefined);
    setCreationSurface("direct");
    setCreationKind("script");
  }, [active, agentInitializing, templateEntry]);

  const agentWorkActivity = batchActivity !== undefined ? (
    <BatchActivity
      activity={batchActivity}
      onCancel={() => void cancelBatch()}
      showCancelControl={false}
    />
  ) : activity !== undefined ? (
    <TaskActivity
      activity={activity}
      onCancel={() => void cancelTask()}
      onResume={() => void resume()}
      showCancelControl={false}
    />
  ) : undefined;
  const directWorkActivity = ownerRef.current?.kind === "batch" || creationKind === "batch" ? (
    <BatchActivity
      {...(batchActivity === undefined ? {} : { activity: batchActivity })}
      onCancel={() => void cancelBatch()}
    />
  ) : (
    <TaskActivity
      {...(activity === undefined ? {} : { activity })}
      onCancel={() => void cancelTask()}
      onResume={() => void resume()}
    />
  );

  return (
    <section aria-labelledby="tasks-heading" className="workbench-band">
      <div className="band-content task-content quick-create-flow">
        <div className="task-workspace-heading">
          <div className="task-heading-copy">
            <h2 id="tasks-heading">{t("tasks.heading")}</h2>
          </div>
          <div className="task-workspace-heading-actions">
            <button
              aria-checked={creationSurface === "direct"}
              className="creation-mode-switch"
              disabled={active || agentInitializing}
              onClick={() => setCreationSurface((current) => (
                current === "agent" ? "direct" : "agent"
              ))}
              role="switch"
              type="button"
            >
              <SlidersHorizontal aria-hidden="true" size={14} />
              <span>{t("agent.mode.manualToggle")}</span>
              <span aria-hidden="true" className="creation-mode-switch-track">
                <span className="creation-mode-switch-thumb" />
              </span>
            </button>
          </div>
        </div>
        {creationSurface === "direct" ? (
          <>
            {contextControls}
            {resolvedCreationPreset === undefined ||
                resolvedCreationPreset.warnings.length === 0 ? null : (
              <div
                aria-label={t("workspace.newTask.reuseWarnings")}
                className="new-task-preset-warnings"
                role="status"
              >
                <ul>
                  {resolvedCreationPreset.warnings.map((warning) => (
                    <li key={warning}>{t(taskCreationWarningKey(warning))}</li>
                  ))}
                </ul>
              </div>
            )}
            <div aria-label={t("tasks.sourceGroup")} className="segmented-control source-type-control" role="group">
              <button
                aria-label={t("tasks.source.script")}
                aria-pressed={creationKind === "script"}
                disabled={active}
                onClick={() => selectCreationKind("script")}
                title={t("tasks.source.script")}
                type="button"
              >
                <FileText aria-hidden="true" size={15} />
                <span>{t("tasks.source.script")}</span>
              </button>
              <button
                aria-label={t("tasks.source.assets")}
                aria-pressed={creationKind === "assets"}
                disabled={active}
                onClick={() => selectCreationKind("assets")}
                title={t("tasks.source.assets")}
                type="button"
              >
                <Images aria-hidden="true" size={15} />
                <span>{t("tasks.source.assets")}</span>
              </button>
              <button
                aria-label={t("tasks.source.avatar")}
                aria-pressed={creationKind === "avatar"}
                disabled={active}
                onClick={() => selectCreationKind("avatar")}
                title={t("tasks.source.avatar")}
                type="button"
              >
                <UserRound aria-hidden="true" size={15} />
                <span>{t("tasks.source.avatar")}</span>
              </button>
              <button
                aria-label={t("tasks.source.motion")}
                aria-pressed={creationKind === "motion"}
                disabled={active}
                onClick={() => selectCreationKind("motion")}
                title={t("tasks.source.motion")}
                type="button"
              >
                <Clapperboard aria-hidden="true" size={15} />
                <span>{t("tasks.source.motion")}</span>
              </button>
              <button
                aria-label={t("tasks.source.transfer")}
                aria-pressed={creationKind === "transfer"}
                disabled={active}
                onClick={() => selectCreationKind("transfer")}
                title={t("tasks.source.transfer")}
                type="button"
              >
                <Blend aria-hidden="true" size={15} />
                <span>{t("tasks.source.transfer")}</span>
              </button>
              <button
                aria-label={t("tasks.source.batch")}
                aria-pressed={creationKind === "batch"}
                disabled={active}
                onClick={() => selectCreationKind("batch")}
                title={t("tasks.source.batch")}
                type="button"
              >
                <ListVideo aria-hidden="true" size={15} />
                <span>{t("tasks.source.batch")}</span>
              </button>
              {api.task.productionManifest && <button
                aria-label={t("tasks.source.manifest")}
                aria-pressed={creationKind === "manifest"}
                disabled={active}
                onClick={() => selectCreationKind("manifest")}
                title={t("tasks.source.manifest")}
                type="button"
              >
                <ListChecks aria-hidden="true" size={15} />
                <span>{t("tasks.source.manifest")}</span>
              </button>}
            </div>
          </>
        ) : null}
        {api.task.productionManifest && (
          <ProductionManifestForm workspace={agentWorkspace}
            visible={creationSurface === "direct" && creationKind === "manifest"}
            prepare={api.task.prepare} submit={api.task.productionManifest} disabled={!utilityReady}
            onReferenceTargetChange={setManifestTarget} onBusyChange={setManifestBusy}
            onStart={() => { if (mounted.current) onManifestStart?.(); }} />
        )}
        {creationSurface === "agent" && durableAgentComposer !== undefined
          ? durableAgentComposer
          : creationSurface === "agent" ? (
          <AgentPlanningWorkspace
            api={api.agent}
            providers={api.providers}
            executionActive={agentExecutionActive}
            executionStopping={agentExecutionStopping}
            resourceApi={api.taskResources}
            {...(initialStyleRef === undefined ? {} : { initialStyleRef })}
            {...(initialTaskDraft?.kind === "agent"
              ? { initialDraft: initialTaskDraft }
              : {})}
            onActiveChange={setAgentActive}
            onInitializationChange={setAgentInitializing}
            onExecutionStarted={onAgentExecutionStarted}
            onStopExecution={stopAgentExecution}
            {...(projectId === undefined ? {} : { projectId })}
            recoverExistingSession={recoverAgentSession}
            {...(agentSessionRecoveryScope === undefined
              ? {}
              : { recoveryScope: agentSessionRecoveryScope })}
            {...(agentDocument === undefined ? {} : { referencedDocument: agentDocument })}
            settings={contextControls}
            {...(taskCreationDefaults === undefined ? {} : { taskCreationDefaults })}
            utilityReady={utilityReady}
            {...(agentWorkActivity === undefined ? {} : { workActivity: agentWorkActivity })}
            workspace={agentWorkspace}
          />
        ) : creationKind === "manifest" ? null : creationKind === "script" ? (
          <QuickCreateForm
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "script"
              ? { initialDraft: initialTaskDraft }
              : {})}
            {...(effectiveInitialConfiguration?.kind === "script"
              ? { initialConfiguration: effectiveInitialConfiguration }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            omittedSelections={omittedSelections}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onTaskStartFailed}
            onStarted={onStarted}
            onStarting={onTaskStarting}
            prepareCycle={prepareCycle}
            {...(directFileReference === undefined ? {} : { fileReference: directFileReference })}
            onPreparedTaskIdChange={setPreparedTaskId}
            {...(active || templateEntry === undefined ? {} : { templateEntry })}
            utilityReady={utilityReady}
          />
        ) : creationKind === "assets" ? (
          <AssetCreateForm
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "assets"
              ? { initialDraft: initialTaskDraft }
              : {})}
            {...(effectiveInitialConfiguration?.kind === "assets"
              ? { initialConfiguration: effectiveInitialConfiguration }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            omittedSelections={omittedSelections}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onTaskStartFailed}
            onStarted={onStarted}
            onStarting={onTaskStarting}
            prepareCycle={prepareCycle}
            {...(directFileReference === undefined ? {} : { fileReference: directFileReference })}
            onPreparedTaskIdChange={setPreparedTaskId}
            utilityReady={utilityReady}
          />
        ) : creationKind === "avatar" ? (
          <DigitalHumanForm
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "avatar"
              ? { initialDraft: initialTaskDraft }
              : {})}
            {...(effectiveInitialConfiguration?.kind === "avatar"
              ? { initialConfiguration: effectiveInitialConfiguration }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            omittedSelections={omittedSelections}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onTaskStartFailed}
            onStarted={onStarted}
            onStarting={onTaskStarting}
            prepareCycle={prepareCycle}
            {...(directFileReference === undefined ? {} : { fileReference: directFileReference })}
            onPreparedTaskIdChange={setPreparedTaskId}
            utilityReady={utilityReady}
          />
        ) : creationKind === "motion" ? (
          <ImageToVideoForm
            onLocalVideoChange={setLocalMotionVideo}
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "motion"
              ? { initialDraft: initialTaskDraft }
              : {})}
            {...(effectiveInitialConfiguration?.kind === "motion"
              ? { initialConfiguration: effectiveInitialConfiguration }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            omittedSelections={omittedSelections}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onTaskStartFailed}
            onStarted={onStarted}
            onStarting={onTaskStarting}
            prepareCycle={prepareCycle}
            {...(directFileReference === undefined ? {} : { fileReference: directFileReference })}
            onPreparedTaskIdChange={setPreparedTaskId}
            utilityReady={utilityReady}
            workflowCatalogRevision={workflowCatalogRevision}
          />
        ) : creationKind === "transfer" ? (
          <ActionTransferForm
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "transfer"
              ? { initialDraft: initialTaskDraft }
              : {})}
            {...(effectiveInitialConfiguration?.kind === "transfer"
              ? { initialConfiguration: effectiveInitialConfiguration }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            omittedSelections={omittedSelections}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onTaskStartFailed}
            onStarted={onStarted}
            onStarting={onTaskStarting}
            prepareCycle={prepareCycle}
            {...(directFileReference === undefined ? {} : { fileReference: directFileReference })}
            onPreparedTaskIdChange={setPreparedTaskId}
            utilityReady={utilityReady}
            workflowCatalogRevision={workflowCatalogRevision}
          />
        ) : (
          <BatchCreateForm
            active={active}
            api={api}
            {...(initialTaskDraft?.kind === "batch"
              ? { initialDraft: initialTaskDraft }
              : {})}
            capabilityCatalog={capabilityCatalog}
            capabilityCatalogLoading={capabilityCatalogLoading}
            onPlanningDefaultsChange={planningDefaultsChanged}
            onStartFailed={onBatchStartFailed}
            onStarted={onBatchStarted}
            onStarting={onBatchStarting}
            utilityReady={utilityReady}
          />
        )}
        {creationSurface === "direct" && creationKind !== "manifest" ? directWorkActivity : null}
      </div>
    </section>
  );
}

function taskCreationWarningKey(warning: TaskCreationWarning) {
  return `workspace.newTask.warning.${warning}` as const;
}

function eventPhase(eventType: TaskEvent["event_type"]): TaskPhase {
  switch (eventType) {
    case "cancelled":
    case "completed":
    case "failed":
    case "interrupted":
      return eventType;
    case "progress":
    case "running":
      return "running";
  }
}

function projectedWarnings(output: unknown): readonly ActivityWarning[] {
  if (output === null || typeof output !== "object" || Array.isArray(output)) {
    return [];
  }
  const warnings = Reflect.get(output, "warnings");
  if (!Array.isArray(warnings)) {
    return [];
  }
  return warnings.flatMap((warning) => {
    if (warning === null || typeof warning !== "object" || Array.isArray(warning)) {
      return [];
    }
    const message = Reflect.get(warning, "message");
    return typeof message === "string" && message.length > 0 && message.length <= 1_024
      ? [{ message }]
      : [];
  });
}

function acceptsFileReference(
  creationKind: "assets" | "avatar" | "batch" | "motion" | "script" | "transfer",
  mediaType: string,
): boolean {
  switch (creationKind) {
    case "script": return mediaType.startsWith("audio/");
    case "assets": return mediaType.startsWith("image/") || mediaType.startsWith("video/");
    case "avatar": return mediaType.startsWith("image/") || mediaType.startsWith("audio/");
    case "motion": return mediaType.startsWith("image/");
    case "transfer": return mediaType.startsWith("image/") || mediaType.startsWith("video/");
    case "batch": return false;
  }
}
