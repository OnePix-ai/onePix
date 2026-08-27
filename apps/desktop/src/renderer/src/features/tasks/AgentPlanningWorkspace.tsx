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
} from "@onepix/domain";
import type {
  AgentManagedToolName,
  AgentModelOverridesV1,
  AgentSkillReferenceV1,
} from "@onepix/agent-contracts";
import { Bot, LoaderCircle, Paperclip, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { AgentApi } from "../../../../preload/agent-api.js";
import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { AgentPlanReview } from "./AgentPlanReview.js";
import {
  AgentModelSettings,
  areAgentModelSelectionsValid,
  effectivePlanningSelection,
} from "./AgentModelSettings.js";
import { AgentSkillPicker } from "./AgentSkillPicker.js";
import {
  appendAgentTurn,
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
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "agent" }>;
  readonly libraryApi: Pick<OnePixApi["library"], "list">;
  readonly onActiveChange?: (active: boolean) => void;
  readonly onInitializationChange?: (initializing: boolean) => void;
  readonly onExecutionStarted: (
    taskId: string,
    execution: AgentPlanSummaryV1["execution"],
  ) => void;
  readonly projectId?: string;
  readonly referencedDocument?: AgentDocumentViewV1;
  readonly settings?: React.ReactNode;
  readonly taskCreationDefaults?: TaskCreationDefaultsV1;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
}

export function AgentPlanningWorkspace({
  api,
  initialDraft,
  libraryApi,
  onActiveChange,
  onExecutionStarted,
  onInitializationChange,
  projectId,
  referencedDocument,
  settings,
  taskCreationDefaults,
  utilityReady,
  workspace,
}: AgentPlanningWorkspaceProps): React.JSX.Element {
  const { t } = useI18n();
  const controller = useAgentSession(api, utilityReady);
  const [editing, setEditing] = useState(true);
  const [goal, setGoal] = useState(
    (initialDraft ?? defaultTaskCreationDraft("agent")).goal,
  );
  const [turns, setTurns] = useState<readonly AgentConversationTurn[]>([]);
  const [managedToolBudget, setManagedToolBudget] = useState(1);
  const [selectedManagedTools, setSelectedManagedTools] = useState<
    readonly AgentManagedToolName[]
  >([]);
  const [modelOverrides, setModelOverrides] = useState<AgentModelOverridesV1>();
  const [selectedSkills, setSelectedSkills] = useState<readonly AgentSkillReferenceV1[]>([]);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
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
    selectedSkillsValid && goalValid;
  const availableManagedTools = (() => {
    const availability = controller.availability;
    if (availability?.available !== true) return [];
    const selection = effectivePlanningSelection(availability, modelOverrides);
    if (selection === undefined) return [];
    const entry = availability.capability_catalog.find((entry) =>
      entry.profile_id === selection.profile_id &&
      entry.provider_id === selection.provider_id &&
      entry.model_id === selection.model_id &&
      entry.capabilities.includes("text") &&
      entry.workflow?.workflow_id === selection.workflow_id
    );
    return entry?.managed_tools ?? [];
  })();
  const managedToolIdentity = availableManagedTools.join("\u0000");

  useEffect(() => {
    setManagedToolBudget(1);
    setSelectedManagedTools([]);
  }, [managedToolIdentity]);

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
      setSelectedSkills(current.selected_skills ?? []);
    }
    if (current !== undefined) {
      setTurns((existing) => current.goal === undefined
        ? attachAgentSession(existing, current)
        : restoreAgentSessionTurn(existing, current));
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
  }, [controller.session, onExecutionStarted]);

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
      ...(selectedManagedTools.length === 0 ? {} : {
        managed_tools: {
          max_calls: managedToolBudget,
          tools: selectedManagedTools,
        },
      }),
      ...(modelOverrides === undefined ? {} : { model_overrides: modelOverrides }),
      prompt_version: "1.0.0",
      schema_version: 1,
      ...(selectedSkills.length === 0 ? {} : { selected_skills: selectedSkills }),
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
    managedToolBudget,
    modelOverrides,
    projectId,
    selectedManagedTools,
    selectedSkills,
    taskCreationDefaults,
    workspace,
  ]);

  const toggleManagedTool = useCallback((tool: AgentManagedToolName): void => {
    setSelectedManagedTools((current) => {
      const selected = new Set(current);
      if (selected.has(tool)) {
        selected.delete(tool);
        if (tool === "web_search") selected.delete("web_extractor");
      } else {
        selected.add(tool);
        if (
          tool === "web_extractor" &&
          availableManagedTools.includes("web_search")
        ) selected.add("web_search");
      }
      return availableManagedTools.filter((candidate) => selected.has(candidate));
    });
  }, [managedToolIdentity]);

  const revise = useCallback(() => {
    const sessionId = controller.session?.agent_session_id;
    if (sessionId !== undefined) editedSession.current = sessionId;
    setEditing(true);
    void controller.reject(t("agent.rejectReason"));
  }, [controller, t]);

  const reject = useCallback(async () => {
    await controller.reject(t("agent.rejectReason"));
  }, [controller, t]);

  const statusText = statusLabel(controller.session, controller.operation, t);
  const actionStatusText = controller.errorCode !== undefined
    ? errorStatusLabel(controller.errorCode, t)
    : controller.availability !== undefined && !controller.availability.available
    ? t("agent.status.unavailable")
    : statusText;
  const composerStatusText = turns.length === 0 ? actionStatusText : undefined;
  const showReview = !editing
    && controller.session?.plan !== undefined
    && controller.session?.status === "awaiting_approval";
  const reviewTurnIndex = showReview && controller.session !== undefined
    ? turns.findIndex((turn) =>
      turn.session?.agent_session_id === controller.session?.agent_session_id
    )
    : -1;
  const conversation = turns.length > 0 || showReview ? (
    <div
      aria-label={t("agent.conversation.label")}
      className="agent-conversation"
      role="log"
    >
      {turns.map((turn, index) => {
        const turnShowsReview = showReview && index === reviewTurnIndex &&
          controller.session !== undefined;
        const turnStatus = turnShowsReview
          ? undefined
          : conversationTurnStatus(turn, index === turns.length - 1
            ? controller.operation
            : undefined, t);
        return (
          <div className="agent-conversation-turn" key={turn.key}>
            <article aria-label={t("agent.message.you")} className="agent-message agent-message--user">
              <div className="agent-message-bubble"><p>{turn.goal}</p></div>
            </article>
            {turnShowsReview ? (
              <article aria-label={t("agent.message.agent")} className="agent-message agent-message--assistant">
                <span aria-hidden="true" className="agent-message-avatar">
                  <Bot size={18} />
                </span>
                <div className="agent-message-bubble agent-message-bubble--plan">
                  <AgentPlanReview
                    busy={busy}
                    capabilityCatalog={controller.availability?.available === true
                      ? controller.availability.capability_catalog
                      : []}
                    onApprove={() => void controller.approveAndStart()}
                    onReject={() => void reject()}
                    onRevise={revise}
                    session={controller.session!}
                  />
                </div>
              </article>
            ) : turnStatus === undefined ? null : (
              <article aria-label={t("agent.message.agent")} className="agent-message agent-message--assistant">
                <span aria-hidden="true" className="agent-message-avatar">
                  <Bot size={18} />
                </span>
                <div className="agent-message-bubble">
                  <p role={turn.errorCode !== undefined || turn.session?.status === "failed"
                    ? "alert"
                    : "status"}>
                    {index === turns.length - 1 && controller.operation === "planning"
                      ? <LoaderCircle aria-hidden="true" className="spin" size={16} />
                      : null}
                    {turnStatus}
                  </p>
                </div>
              </article>
            )}
          </div>
        );
      })}
      {showReview && controller.session !== undefined && reviewTurnIndex < 0 ? (
          <article aria-label={t("agent.message.agent")} className="agent-message agent-message--assistant">
            <span aria-hidden="true" className="agent-message-avatar">
              <Bot size={18} />
            </span>
            <div className="agent-message-bubble agent-message-bubble--plan">
              <AgentPlanReview
                busy={busy}
                capabilityCatalog={controller.availability?.available === true
                  ? controller.availability.capability_catalog
                  : []}
                onApprove={() => void controller.approveAndStart()}
                onReject={() => void reject()}
                onRevise={revise}
                session={controller.session}
              />
            </div>
          </article>
      ) : null}
    </div>
  ) : null;

  return (
    <div className="agent-planning-workspace">
      <div
        aria-label={t("agent.composer.label")}
        className="agent-composer"
        role="group"
      >
        {settings}
        {showReview && controller.errorCode !== undefined ? (
          <p className="agent-inline-status" role="alert">
            {actionStatusText}
          </p>
        ) : null}
        {availableManagedTools.length > 0 ? (
          <fieldset
            aria-label={t("agent.managedTools.group")}
            className="agent-managed-tools"
            disabled={busy || showReview}
          >
            <legend>{t("agent.managedTools.group")}</legend>
            <p className="quiet-text">{t("agent.managedTools.notice")}</p>
            <div className="agent-managed-tools__choices">
              {availableManagedTools.map((tool) => (
                <label key={tool}>
                  <input
                    checked={selectedManagedTools.includes(tool)}
                    onChange={() => toggleManagedTool(tool)}
                    type="checkbox"
                  />
                  <span>{t(`agent.managedTools.${tool}`)}</span>
                </label>
              ))}
            </div>
            <label className="field-label">
              <span>{t("agent.managedTools.budget")}</span>
              <select
                disabled={selectedManagedTools.length === 0}
                onChange={(event) => setManagedToolBudget(Number(event.currentTarget.value))}
                value={managedToolBudget}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
          </fieldset>
        ) : null}
        <label className="field-label" htmlFor="agent-goal">
          <span>{t("agent.goal.label")}</span>
          <textarea
            {...(goalTooLong ? { "aria-describedby": "agent-goal-error" } : {})}
            disabled={busy || showReview}
            id="agent-goal"
            onChange={(event) => setGoal(event.currentTarget.value)}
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
        <div className="agent-composer-toolbar">
          <button
            className="agent-attachment-button"
            disabled={busy || showReview}
            onClick={() => void controller.importDocument()}
            title={t("agent.action.addContext")}
            type="button"
          >
            <Paperclip aria-hidden="true" size={16} />
            {t("agent.action.addContext")}
          </button>
          <AgentSkillPicker
            disabled={busy || showReview}
            libraryApi={libraryApi}
            onChange={setSelectedSkills}
            onValidityChange={setSelectedSkillsValid}
            selected={selectedSkills}
          />
        </div>
        {controller.documents.length > 0 ? (
          <ul aria-label={t("agent.context.list")} className="agent-context-list">
            {controller.documents.map((document) => (
              <li key={document.document_id}>
                <span>{document.display_label}</span>
                <button
                  aria-label={t("agent.action.removeContext", { name: document.display_label })}
                  className="icon-button"
                  disabled={busy || showReview}
                  onClick={() => void controller.removeDocument(document.document_id)}
                  title={t("agent.action.removeContext", { name: document.display_label })}
                  type="button"
                >
                  <Trash2 aria-hidden="true" size={16} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {controller.availability?.available === true ? (
          <AgentModelSettings
            availability={controller.availability}
            disabled={busy || showReview}
            onChange={setModelOverrides}
            {...(modelOverrides === undefined ? {} : { modelOverrides })}
          />
        ) : null}

        {!showReview ? (
          <div className="agent-planning-actions">
            {composerStatusText !== undefined ? (
              <p
                className="agent-inline-status"
                role={controller.errorCode === undefined ? "status" : "alert"}
              >
                {busy ? <LoaderCircle aria-hidden="true" className="spin" size={16} /> : null}
                {composerStatusText}
              </p>
            ) : <span />}
            {isCancellable(controller.session) ? (
              <button
                className="secondary-button"
                disabled={busy && controller.operation !== "planning"}
                onClick={() => void controller.cancel()}
                type="button"
              >
                <X aria-hidden="true" size={16} />
                {t("common.cancel")}
              </button>
            ) : null}
            <button
              className="action-button"
              disabled={!canCreate}
              onClick={() => void plan()}
              type="button"
            >
              <Sparkles aria-hidden="true" size={16} />
              {t("agent.action.plan")}
            </button>
          </div>
        ) : null}
      </div>
      {conversation}
    </div>
  );
}

function conversationTurnStatus(
  turn: AgentConversationTurn,
  operation: string | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string | undefined {
  if (turn.errorCode !== undefined) return errorStatusLabel(turn.errorCode, t);
  return statusLabel(turn.session, operation, t) ?? t("agent.status.planning");
}

function errorStatusLabel(
  errorCode: string,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (errorCode) {
    case "invalid_request":
      return t("agent.status.invalidRequest");
    case "invalid_model_output":
      return t("agent.status.invalidModelOutput");
    default:
      return t("agent.status.providerFailure");
  }
}

function isCancellable(session: AgentSessionViewV1 | undefined): boolean {
  return session !== undefined && ["assembling", "planning", "starting"].includes(session.status);
}

function statusLabel(
  session: AgentSessionViewV1 | undefined,
  operation: string | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string | undefined {
  if (operation === "loading") return t("agent.status.loading");
  if (operation === "planning") return t("agent.status.planning");
  if (operation === "approving") return t("agent.status.starting");
  if (operation === "rejecting") return t("agent.status.rejecting");
  if (operation === "cancelling") return t("agent.status.cancelling");
  if (operation === "importing") return t("agent.status.importing");
  if (operation === "removing") return t("agent.status.removing");
  if (session === undefined) return undefined;
  switch (session.status) {
    case "idle": return t("agent.status.idle");
    case "assembling": return t("agent.status.assembling");
    case "planning": return t("agent.status.planning");
    case "awaiting_approval": return t("agent.status.awaitingApproval");
    case "rejected": return t("agent.status.rejected");
    case "stale": return t("agent.status.stale");
    case "starting": return t("agent.status.starting");
    case "started": return t("agent.status.started");
    case "cancelled": return t("agent.status.cancelled");
    case "failed": return session.error?.code === "execution_model_unavailable" &&
        session.error.capability !== undefined
      ? t("agent.status.executionModelUnavailable", {
          capability: t(`agent.modelSettings.${session.error.capability}`),
        })
      : t("agent.status.failed");
    case "interrupted": return t("agent.status.interrupted");
  }
}
