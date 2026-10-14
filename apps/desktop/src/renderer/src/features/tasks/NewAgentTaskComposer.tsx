import { DEFAULT_CREATION_ANALYSIS_LIMITS, creationResearchAuthorizationSchema } from "@onepix/domain";
import { ResearchAuthorizationControls } from "./ResearchAuthorizationControls.js";
import type { AgentModelOverrides } from "@onepix/agent-contracts";
import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { CreationResearchAuthorizationV1, CreationAuthorizationV1, TaskAgentCompositionV1, TaskSessionId, TaskSourceSelections } from "@onepix/domain";
import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  AgentModelSettings,
  areAgentModelSelectionsValid,
} from "./AgentModelSettings.js";
import { TaskSourceControls } from "./TaskSourceControls.js";
import {buildTaskComposition} from "./task-source-composition.js";
import {
  newTaskSessionId,
  newTaskSessionOperationId,
} from "./task-session-identities.js";

type ComposerApi = Pick<OnePixApi, "agent" | "taskResources" | "taskSession">;

interface PendingAttempt {
  readonly composition: TaskAgentCompositionV1;
  readonly researchAuthorization?: CreationResearchAuthorizationV1;
  readonly creationAuthorization: CreationAuthorizationV1;
  readonly createIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly displayTitle: string;
  readonly message: string;
  readonly outputPolicy: TaskWorkspaceSelectionV1["output_policy"];
  readonly projectId?: NonNullable<TaskWorkspaceSelectionV1["project_id"]>;
  readonly sendIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly taskSessionId: ReturnType<typeof newTaskSessionId>;
}

interface ActiveAttempt {
  readonly revision: number;
  readonly taskSessionId: TaskSessionId;
}

export function NewAgentTaskComposer({
  api,
  contextControls,
  initialStyleRef,
  onCreated,
  utilityReady,
  workspace,
}: {
  readonly api: ComposerApi;
  readonly contextControls?: React.ReactNode;
  readonly initialStyleRef?: NonNullable<TaskSourceSelections["styles"]>[number];
  readonly onCreated: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [researchAuthorization,setResearchAuthorization]=useState<CreationResearchAuthorizationV1>();
  const [mode,setMode]=useState<"plan_review"|"interactive"|"direct">("plan_review");
  const [understandMaterials,setUnderstandMaterials]=useState(false);
  const [maxCalls,setMaxCalls]=useState(8);
  const [boundedCost,setBoundedCost]=useState(false);
  const [maxCost,setMaxCost]=useState(0);
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState<PendingAttempt>();
  const [activeAttempt, setActiveAttempt] = useState<ActiveAttempt>();
  const [modelOverrides, setModelOverrides] = useState<AgentModelOverrides>();
  const [sourceSelections, setSourceSelections] = useState<TaskSourceSelections>({knowledge:[],skills:[],...(initialStyleRef?{styles:[initialStyleRef]}:{})});
  useEffect(() => { if (initialStyleRef) setSourceSelections(current => ({...current,styles:[initialStyleRef]})); }, [initialStyleRef]);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const agent = useAgentSession(api.agent, utilityReady, { recoverExistingSession: false });
  const busy = creating || activeAttempt !== undefined;
  const settingsLocked = busy || pendingAttempt !== undefined;
  const availability = agent.availability?.available === true ? agent.availability : undefined;
  const composition = buildTaskComposition(sourceSelections, modelOverrides);
  const canStart = utilityReady && availability !== undefined &&
    areAgentModelSelectionsValid(availability, modelOverrides) && selectedSkillsValid &&
    message.trim().length > 0 && !busy && (!researchAuthorization || creationResearchAuthorizationSchema.safeParse(researchAuthorization).success);

  const start = async (): Promise<void> => {
    const text = message.trim();
    if (!canStart || text.length === 0) return;
    setError(undefined);
    const attempt: PendingAttempt = pendingAttempt ?? {
      composition,
      ...(researchAuthorization ? {researchAuthorization} : {}),
      creationAuthorization: {schema_version:1,execution_policy:{mode},capabilities:["standard","asset-based","digital-human","image-to-video","action-transfer","audio-transcription","creation.compose",...(understandMaterials?["asset.analysis" as const]:[])],...(understandMaterials?{analysis:{schema_version:1 as const,modes:["vision" as const,"transcription" as const,"document" as const,"video" as const],limits:DEFAULT_CREATION_ANALYSIS_LIMITS}}:{}),budget:{max_calls:maxCalls,cost_policy:boundedCost?{kind:"bounded",max_cost_microunits:Math.round(maxCost*1000000)}:{kind:"unknown_allowed"}}},
      createIdempotencyKey: newTaskSessionOperationId(),
      displayTitle: workspace.display_title,
      message: text,
      outputPolicy: workspace.output_policy,
      ...(workspace.project_id === undefined ? {} : { projectId: workspace.project_id }),
      sendIdempotencyKey: newTaskSessionOperationId(),
      taskSessionId: newTaskSessionId(),
    };
    if (pendingAttempt === undefined) setPendingAttempt(attempt);
    setCreating(true);
    let created;
    let recovered=false;
    try {
      created = await api.taskSession.createAgent({
        agent_composition: attempt.composition,
        creation_authorization: attempt.creationAuthorization,
        ...(attempt.researchAuthorization ? {research_authorization:attempt.researchAuthorization} : {}),
        display_title: attempt.displayTitle,
        idempotency_key: attempt.createIdempotencyKey,
        output_policy: attempt.outputPolicy,
        ...(attempt.projectId === undefined ? {} : { project_id: attempt.projectId }),
        schema_version: 1,
        task_session_id: attempt.taskSessionId,
      });
    } catch (candidate) {
      try {
        recovered=true;
        created = await api.taskSession.get({
          schema_version: 1,
          task_session_id: attempt.taskSessionId,
        });
      } catch (recoveryError) {
        if (["TASK_SESSION_NOT_FOUND", "not_found", "task_session_not_found"].includes(
          taskSessionErrorCode(recoveryError),
        )) setPendingAttempt(undefined);
        setError(taskSessionError(candidate, t("taskSession.error.create")));
        setCreating(false);
        return;
      }
    }
    setCreating(false);
    setPendingAttempt(undefined);
    if(recovered&&created.creation_readiness?.status!=="ready"){onCreated(created.task_session_id);return;}
    setActiveAttempt({ revision: created.revision, taskSessionId: created.task_session_id });
    onCreated(created.task_session_id);
    try {
      const sent = await api.taskSession.send({
        expected_revision: created.revision,
        idempotency_key: attempt.sendIdempotencyKey,
        message: attempt.message,
        schema_version: 1,
        task_session_id: created.task_session_id,
      });
      const lastResult = [...sent.conversation].reverse().find(event =>
        event.payload.type === "assistant.reply" || event.payload.type === "assistant.failure" ||
        event.payload.type === "creation.stage" && ["failed","unknown"].includes(event.payload.status) ||
        event.payload.type === "system.notice" && event.payload.notice === "process_unavailable");
      if (lastResult && lastResult.payload.type !== "assistant.reply") return;
      if (attempt.creationAuthorization.execution_policy.mode === "plan_review") {
        await api.taskSession.generate({
          schema_version: 1,
          task_session_id: sent.task_session_id,
          expected_revision: sent.revision,
          idempotency_key: newTaskSessionOperationId(),
        });
      }
      setMessage("");
    } catch {
      // The durable task route owns and renders the persisted per-turn failure.
    } finally {
      setActiveAttempt(undefined);
    }
  };

  const cancel = async (): Promise<void> => {
    if (activeAttempt === undefined) return;
    try {
      await api.taskSession.cancel({
        expected_revision: activeAttempt.revision,
        idempotency_key: newTaskSessionOperationId(),
        schema_version: 1,
        task_session_id: activeAttempt.taskSessionId,
      });
    } catch (candidate) {
      setError(taskSessionError(candidate, t("taskSession.error.operation")));
    } finally {
      setActiveAttempt(undefined);
    }
  };

  return (
    <div className="agent-composer new-agent-task-composer" role="group" aria-label={t("agent.composer.label")}>
      <div className="agent-composer__body">
        {contextControls}
        <div className="creation-parameter-row">
          <label className="field-label creation-mode-field"><span>{t("creation.mode")}</span><select disabled={settingsLocked} value={mode} onChange={event=>setMode(event.currentTarget.value as typeof mode)}><option value="plan_review">{t("creation.plan")}</option><option value="interactive">{t("creation.interactive")}</option><option value="direct">{t("creation.direct")}</option></select></label>
          <label className="field-label"><span>{t("creation.maxCalls")}</span><input disabled={settingsLocked} type="number" min={1} max={1000} value={maxCalls} onChange={event=>setMaxCalls(Math.max(1,Math.min(1000,Math.floor(Number(event.currentTarget.value)||1))))}/></label>
          <label className="field-label creation-cost-policy-field"><span>{t("creation.costPolicy")}</span><select disabled={settingsLocked} value={boundedCost?"bounded":"unknown_allowed"} onChange={event=>setBoundedCost(event.currentTarget.value==="bounded")}><option value="unknown_allowed">{t("creation.unknownCost")}</option><option value="bounded">{t("creation.boundedCost")}</option></select></label>
          {boundedCost?<label className="field-label"><span>{t("creation.maxCost")}</span><input disabled={settingsLocked} type="number" min={0} max={1000000} step={0.01} value={maxCost} onChange={event=>setMaxCost(Math.max(0,Math.min(1000000,Number(event.currentTarget.value)||0)))}/><small>{t("creation.boundedHint")}</small></label>:null}
        </div>
        <ResearchAuthorizationControls value={researchAuthorization} disabled={settingsLocked} onChange={setResearchAuthorization}>
          <label className="creation-checkbox"><input type="checkbox" disabled={settingsLocked} checked={understandMaterials} onChange={event=>setUnderstandMaterials(event.currentTarget.checked)}/>{t("creation.understandMaterials")}</label>
        </ResearchAuthorizationControls>
        <label className="field-label" htmlFor="new-agent-task-message">
          <span>{t("agent.goal.label")}</span>
          <textarea
            aria-label={t("agent.goal.label")}
            disabled={settingsLocked}
            id="new-agent-task-message"
            onChange={(event) => setMessage(event.currentTarget.value)}
            placeholder={t("agent.goal.placeholder")}
            rows={4}
            value={message}
          />
        </label>
        {availability === undefined ? null : (
          <AgentModelSettings
            availability={availability}
            disabled={settingsLocked}
            onChange={setModelOverrides}
            {...(modelOverrides === undefined ? {} : { modelOverrides })}
          />
        )}
        {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
        {agent.availability?.available === false ? (
          <p className="inline-status" role="status">{t("agent.status.unavailable")}</p>
        ) : null}
      </div>
      <div className="agent-planning-actions">
        <div className="agent-composer-toolbar">
          <TaskSourceControls api={api.taskResources} target={{kind:"workspace",...(workspace.project_id?{project_id:workspace.project_id}:{})}} selected={sourceSelections} disabled={settingsLocked} onChange={setSourceSelections} onValidityChange={setSelectedSkillsValid}/>
        </div>
        <button
          aria-label={t(activeAttempt === undefined ? "agent.action.start" : "taskSession.action.cancel")}
          className={`agent-run-control ${activeAttempt === undefined
            ? "action-button"
            : "icon-button icon-button--danger"}`}
          disabled={activeAttempt === undefined ? !canStart : false}
          onClick={() => void (activeAttempt === undefined ? start() : cancel())}
          title={t(activeAttempt === undefined ? "agent.action.start" : "taskSession.action.cancel")}
          type="button"
        >
          {activeAttempt === undefined
            ? <Play aria-hidden="true" fill="currentColor" size={15} />
            : <Square aria-hidden="true" size={15} />}
        </button>
      </div>
    </div>
  );
}

function taskSessionError(candidate: unknown, fallback: string): string {
  return `${fallback} (${taskSessionErrorCode(candidate)})`;
}

function taskSessionErrorCode(candidate: unknown): string {
  return typeof candidate === "object" && candidate !== null &&
      "code" in candidate && typeof candidate.code === "string"
    ? candidate.code
    : "internal_error";
}
