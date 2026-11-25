import {
  agentGoalRequestIpcSchema,
  MAX_AGENT_GOAL_BYTES,
  type AgentPlanSummaryV1,
  type AgentPlanRequestIpcV1,
  type AgentDocumentViewV1,
  type AgentSessionViewV1,
} from "@onepix/contracts/agent";
import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { TaskCreationDefaultsV1 } from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  type TaskCreationDraftV1,
  type TaskSourceSelections,
} from "@onepix/domain";
import type {
  AgentModelOverrides,
} from "@onepix/agent-contracts";
import { LoaderCircle, Play, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { AgentApi } from "../../../../preload/agent-api.js";
import type { OnePixApi } from "../../../../preload/api.js";
import {
  useAgentSession,
  type AgentSessionRecoveryScope,
} from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  AgentConversationTimeline,
  agentErrorStatusLabel,
  agentStatusLabel,
} from "./AgentConversationTimeline.js";
import {
  AgentModelSettings,
  areAgentModelSelectionsValid,
} from "./AgentModelSettings.js";
import { AgentComposerAttachments } from "./AgentComposerAttachments.js";
import {TaskSourceControls} from "./TaskSourceControls.js";
import { agentUnavailableLabel } from "./agent-failure-format.js";
import { ComposerSendControls, useComposerSendShortcut } from "./ComposerSendControls.js";
import { removeTaskSourceAttachments, useTaskSourceAttachments } from "./task-source-attachments.js";
import {buildTaskComposition} from "./task-source-composition.js";
import {
  appendAgentTurn,
  attachAgentActivity,
  attachAgentSession,
  failLatestPendingAgentTurn,
  restoreAgentSessionTurn,
  type AgentConversationTurn,
} from "./agent-conversation.js";

const DEFAULT_BUDGET = Object.freeze({
  max_approval_points: 4,
  max_cost_microunits: 100_000_000,
  max_time_ms: 900_000,
  max_tool_calls: 32,
});

function referencedContextScopes(
  documents: readonly AgentDocumentViewV1[],
  projectId: string | undefined,
): AgentPlanRequestIpcV1["request"]["context_scopes"] {
  const globalScope = { id: "global", kind: "user" } as const;
  const identities = new Set<string>(["user:global"]);
  const scopes: AgentPlanRequestIpcV1["request"]["context_scopes"] = [globalScope];
  if (projectId !== undefined) {
    identities.add(`project:${projectId}`);
    scopes.push({ id: projectId, kind: "project" });
  }
  for (const { scope } of documents) {
    const identity = `${scope.kind}:${scope.id}`;
    if (identities.has(identity)) continue;
    identities.add(identity);
    scopes.push(scope);
  }
  return scopes;
}

interface AgentPlanningWorkspaceProps {
  readonly api: AgentApi;
  readonly providers?: OnePixApi["providers"] | undefined;
  readonly executionActive?: boolean;
  readonly executionStopping?: boolean;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "agent" }>;
  readonly initialStyleRef?: import("@onepix/domain").StyleRevisionRef;
  readonly resourceApi: OnePixApi["taskResources"];
  readonly onActiveChange?: (active: boolean) => void;
  readonly onInitializationChange?: (initializing: boolean) => void;
  readonly onExecutionStarted: (
    taskId: string,
    execution: AgentPlanSummaryV1["execution"],
  ) => void;
  readonly onStopExecution?: () => void;
  readonly projectId?: string;
  readonly recoverExistingSession?: boolean;
  readonly recoveryScope?: AgentSessionRecoveryScope;
  readonly referencedDocument?: AgentDocumentViewV1;
  readonly settings?: React.ReactNode;
  readonly taskCreationDefaults?: TaskCreationDefaultsV1;
  readonly utilityReady: boolean;
  readonly workActivity?: React.ReactNode;
  readonly workspace: TaskWorkspaceSelectionV1;
}

export function AgentPlanningWorkspace({
  api,
  providers,
  executionActive = false,
  executionStopping = false,
  initialDraft,
  initialStyleRef,
  resourceApi,
  onActiveChange,
  onExecutionStarted,
  onInitializationChange,
  onStopExecution,
  projectId,
  recoverExistingSession = true,
  recoveryScope,
  referencedDocument,
  settings,
  taskCreationDefaults,
  utilityReady,
  workActivity,
  workspace,
}: AgentPlanningWorkspaceProps): React.JSX.Element {
  const { t } = useI18n();
  const controller = useAgentSession(api, utilityReady, {
    planning: { workspace },
    recoverExistingSession,
    ...(recoveryScope === undefined ? {} : { recoveryScope }),
  });
  const [editing, setEditing] = useState(true);
  const [goal, setGoal] = useState(
    (initialDraft ?? defaultTaskCreationDraft("agent")).goal,
  );
  const [turns, setTurns] = useState<readonly AgentConversationTurn[]>([]);
  const [modelOverrides, setModelOverrides] = useState<AgentModelOverrides>();
  const [unresolvedSources,setUnresolvedSources]=useState(false);
  const [sourceSelections,setSourceSelections]=useState<TaskSourceSelections>({knowledge:[],skills:[],...(initialStyleRef ? {style:{schema_version:1,preset:initialStyleRef}} : {})});
  useEffect(() => { if (initialStyleRef) setSourceSelections(current => ({...current,style:{schema_version:1,preset:initialStyleRef}})); }, [initialStyleRef]);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const [importingSources, setImportingSources] = useState(false);
  const { items: sourceAttachments, onResourceLabels } = useTaskSourceAttachments(sourceSelections);
  const documentAttachments = controller.documents.map(document => ({
    id: `document:${document.document_id}`,
    label: document.display_label,
    kind: "context" as const,
    removeLabel: t("agent.action.removeContext", { name: document.display_label }),
  }));
  const editedSession = useRef<string | undefined>(undefined);
  const restoredSkillSession = useRef<string | undefined>(undefined);
  const localSubmissionStarted = useRef(false);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const startedTask = useRef<string | undefined>(undefined);
  const turnSequence = useRef(0);
  const goalBytes = new TextEncoder().encode(goal).byteLength;
  const goalValid = goal.trim().length > 0 && goalBytes <= MAX_AGENT_GOAL_BYTES;
  const goalTooLong = goalBytes > MAX_AGENT_GOAL_BYTES;
  const busy = controller.operation !== undefined;
  const creationActive = controller.active && controller.operation !== "loading";
  const available = utilityReady && controller.availability?.available === true;
  const modelSelectionsValid = controller.availability?.available === true &&
    areAgentModelSelectionsValid(controller.availability, modelOverrides);
  const canCreate = !controller.active && available && modelSelectionsValid &&
    !unresolvedSources && selectedSkillsValid && goalValid;
  useEffect(() => {
    if (referencedDocument !== undefined) controller.addDocument(referencedDocument);
  }, [controller.addDocument, referencedDocument]);

  useEffect(() => {
    onActiveChange?.(creationActive);
  }, [creationActive, onActiveChange]);

  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);

  useEffect(() => {
    onInitializationChange?.(controller.operation === "loading");
  }, [controller.operation, onInitializationChange]);

  useEffect(
    () => () => onInitializationChange?.(false),
    [onInitializationChange],
  );

  useEffect(() => {
    const current = controller.session;
    if (
      current !== undefined &&
      !localSubmissionStarted.current &&
      restoredSkillSession.current !== current.agent_session_id
    ) {
      restoredSkillSession.current = current.agent_session_id;
      setSourceSelections(current.source_guidance ?? {knowledge:[],skills:[]});
      setUnresolvedSources(!current.source_guidance&&Boolean(current.selected_skills?.length));
    }
    if (current !== undefined) {
      setTurns((existing) => {
        const attached = current.goal === undefined
          ? attachAgentSession(existing, current)
          : restoreAgentSessionTurn(existing, current);
        return controller.activity === undefined
          ? attached
          : attachAgentActivity(attached, controller.activity);
      });
    }
    if (
      current?.status === "awaiting_approval" &&
      editedSession.current !== current.agent_session_id
    ) {
      setEditing(false);
    }
    if (
      current?.status === "started" &&
      current.pipeline_task_id !== undefined &&
      startedTask.current !== current.pipeline_task_id
    ) {
      startedTask.current = current.pipeline_task_id;
      onExecutionStarted(current.pipeline_task_id, current.plan?.execution);
    }
  }, [controller.activity, controller.session, onExecutionStarted]);

  useEffect(() => {
    if (controller.errorCode === undefined) return;
    setTurns((current) => failLatestPendingAgentTurn(current, controller.errorCode!));
  }, [controller.errorCode]);

  useLayoutEffect(() => {
    if (editing && editedSession.current !== undefined) goalRef.current?.focus();
  }, [controller.operation, controller.session?.status, editing]);

  const plan = useCallback(async () => {
    if (!canCreate) return;
    const turnKey = `turn:${String(++turnSequence.current)}`;
    const parsed = agentGoalRequestIpcSchema.safeParse({
      budget: DEFAULT_BUDGET,
      capability_requirements: [],
      constraints: taskCreationDefaults === undefined
        ? {}
        : { task_creation_defaults: taskCreationDefaults },
      context_scopes: referencedContextScopes(controller.documents, projectId),
      desired_artifact_kinds: ["video"],
      goal,
      ...(modelOverrides === undefined ? {} : { model_overrides: modelOverrides }),
      prompt_version: "1.0.0",
      schema_version: 1,
      source_guidance:buildTaskComposition(sourceSelections,modelOverrides).source_selections,
      skill_set_version: "1.0.0",
    });
    localSubmissionStarted.current = true;
    if (!parsed.success) {
      setTurns((current) => failLatestPendingAgentTurn(
        appendAgentTurn(current, turnKey, goal),
        "invalid_request",
      ));
      return;
    }
    setTurns((current) => appendAgentTurn(current, turnKey, parsed.data.goal));
    const next = await controller.plan({
      request: parsed.data,
      workspace,
    });
    if (next !== undefined) {
      setTurns((current) => attachAgentSession(current, next));
    }
    if (next?.status === "awaiting_approval") {
      editedSession.current = undefined;
      setEditing(false);
    }
  }, [
    canCreate,
    controller,
    goal,
    modelOverrides,
    projectId,
    sourceSelections,
    taskCreationDefaults,
    workspace,
  ]);

  const revise = useCallback(() => {
    const sessionId = controller.session?.agent_session_id;
    if (sessionId !== undefined) editedSession.current = sessionId;
    setEditing(true);
    void controller.reject(t("agent.rejectReason"));
  }, [controller, t]);

  const reject = useCallback(async () => {
    await controller.reject(t("agent.rejectReason"));
  }, [controller, t]);

  const statusText = agentStatusLabel(controller.session, controller.operation, t);
  const actionStatusText = controller.errorCode !== undefined
    ? controller.session?.status === "awaiting_approval" &&
        controller.session.plan !== undefined
      ? t("agent.status.failed")
      : agentErrorStatusLabel(controller.errorCode, t)
    : controller.availability !== undefined && !controller.availability.available
    ? agentUnavailableLabel(controller.availability, t)
    : statusText;
  const composerStatusText = turns.length === 0 ? actionStatusText : undefined;
  const showReview = !editing
    && controller.session?.plan !== undefined
    && controller.session?.status === "awaiting_approval";
  const hasConversation = turns.length > 0 || showReview || workActivity !== undefined;
  const planningCancellable = isCancellable(controller.session);
  const planningInProgress = controller.operation === "planning" || planningCancellable;
  const stopActive = planningInProgress || executionActive;
  const stopDisabled = planningInProgress
    ? !planningCancellable || (busy && controller.operation !== "planning")
    : executionStopping || onStopExecution === undefined;

  const toggleExecution = useCallback((): void => {
    if (planningInProgress) {
      if (planningCancellable) void controller.cancel();
      return;
    }
    if (executionActive) {
      onStopExecution?.();
      return;
    }
    void plan();
  }, [controller, executionActive, onStopExecution, plan, planningCancellable, planningInProgress]);

  const sendShortcut = useComposerSendShortcut(() => { void plan(); }, canCreate && !busy && !executionActive && !showReview);

  return (
    <div className={`agent-planning-workspace${hasConversation
      ? " agent-planning-workspace--conversation"
      : ""}`}>
      <AgentConversationTimeline
        busy={busy}
        capabilityCatalog={controller.availability?.available === true
          ? controller.availability.capability_catalog
          : []}
        {...(controller.session === undefined ? {} : { currentSession: controller.session })}
        {...(showReview && controller.session !== undefined
          ? { interactiveSessionId: controller.session.agent_session_id }
          : {})}
        onApprove={() => void controller.approveAndStart()}
        onReject={() => void reject()}
        onRevise={revise}
        {...(controller.operation === undefined ? {} : { operation: controller.operation })}
        turns={turns}
        {...(workActivity === undefined ? {} : { workActivity })}
      />
      <div
        aria-label={t("agent.composer.label")}
        className="agent-composer"
        role="group"
      >
        <div className="agent-composer__body">
          {settings}
          {showReview && controller.errorCode !== undefined ? (
            <p className="agent-inline-status" role="alert">
              {actionStatusText}
            </p>
          ) : null}
          <label className="field-label" htmlFor="agent-goal">
            <textarea
              aria-label={t("agent.goal.label")}
              {...(goalTooLong ? { "aria-describedby": "agent-goal-error" } : {})}
              disabled={busy || executionActive || showReview}
              id="agent-goal"
              onChange={(event) => setGoal(event.currentTarget.value)}
              {...sendShortcut.inputProps}
              placeholder={t("agent.goal.placeholder")}
              ref={goalRef}
              rows={4}
              value={goal}
            />
            {goalTooLong ? (
              <span className="error-text" id="agent-goal-error" role="alert">
                {t("agent.goal.tooLong")}
              </span>
            ) : null}
          </label>
          <AgentComposerAttachments
            items={[...sourceAttachments, ...documentAttachments]}
            disabled={busy || executionActive || showReview || importingSources}
            onRemove={ids => {
              setSourceSelections(current => removeTaskSourceAttachments(current, ids));
              for (const document of controller.documents) {
                if (ids.includes(`document:${document.document_id}`)) void controller.removeDocument(document.document_id);
              }
            }}
          />
          {unresolvedSources?<p role="status" className="inline-status">原技能选择已保留，请重新选择知识或技能参考。</p>:null}
          {controller.availability?.available === true ? (
            <AgentModelSettings
              providers={providers}
              onPlanningVerified={controller.refreshAvailability}
              availability={controller.availability}
              disabled={busy || executionActive || showReview}
              onChange={setModelOverrides}
              {...(modelOverrides === undefined ? {} : { modelOverrides })}
            />
          ) : null}
        </div>

        <div className="agent-planning-actions">
          <div className="agent-composer-toolbar">
            <TaskSourceControls
              api={resourceApi}
              target={{ kind: "workspace", ...(workspace.project_id ? { project_id: workspace.project_id } : {}) }}
              selected={sourceSelections}
              disabled={busy || executionActive || showReview}
              onChange={selected => {
                setSourceSelections(selected);
                if (selected.knowledge.length || selected.skills.length) setUnresolvedSources(false);
              }}
              onImportingChange={setImportingSources}
              onResourceLabels={onResourceLabels}
              onValidityChange={setSelectedSkillsValid}
            />
            <button type="button" disabled={busy || executionActive || showReview} onClick={() => void controller.importDocument()}>
              {t("agent.action.attachFile")}
            </button>
            {controller.availableDocuments.some(document => !controller.documents.some(selected => selected.document_id === document.document_id)) ? (
              <select aria-label={t("agent.context.available")} value="" disabled={busy || executionActive || showReview}
                onChange={event => {
                  const document = controller.availableDocuments.find(candidate => candidate.document_id === event.target.value);
                  if (document) controller.addDocument(document);
                }}>
                <option value="">{t("agent.context.available")}</option>
                {controller.availableDocuments.filter(document => !controller.documents.some(selected => selected.document_id === document.document_id)).map(document => (
                  <option key={document.document_id} value={document.document_id}>{document.display_label}</option>
                ))}
              </select>
            ) : null}
          </div>
          {!showReview ? (
            <>
              {composerStatusText !== undefined ? (
                <p
                  className="agent-inline-status"
                  role={controller.errorCode === undefined ? "status" : "alert"}
                >
                  {busy
                    ? <LoaderCircle aria-hidden="true" className="spin" size={16} />
                    : null}
                  {composerStatusText}
                </p>
              ) : null}
              <ComposerSendControls shortcut={sendShortcut}><button
                aria-label={t(stopActive ? "agent.action.stop" : "agent.action.start")}
                className={`agent-run-control ${stopActive
                  ? "icon-button icon-button--danger"
                  : "action-button"}`}
                disabled={stopActive ? stopDisabled : !canCreate}
                onClick={toggleExecution}
                title={t(stopActive ? "agent.action.stop" : "agent.action.start")}
                type="button"
              >
                {stopActive
                  ? <Square aria-hidden="true" size={15} />
                  : <Play aria-hidden="true" fill="currentColor" size={15} />}
              </button></ComposerSendControls>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function isCancellable(session: AgentSessionViewV1 | undefined): boolean {
  return session !== undefined && ["assembling", "planning", "starting"].includes(session.status);
}
