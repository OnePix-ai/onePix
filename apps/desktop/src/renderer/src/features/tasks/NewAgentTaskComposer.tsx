import { useTransferredFiles } from "./useTransferredFiles.js";
import { DraftImageTray, uploadMessageImages, type DraftMessageImage } from "./MessageImages.js";
import {currentOperationEvents,operationBlocksHandoff} from "./conversation-operations.js";
import { AgentMaterialPicker } from "./AgentMaterialPicker.js";
import { ComposerAddMenu } from "./ComposerPopover.js";
import { useComposerSources } from "./ComposerSources.js";
import { useTaskHistory } from "./TaskHistory.js";
import type { TaskSessionDetailViewV1, TaskSessionHistoryReferenceV1 } from "@onepix/contracts";
import { TaskComposer } from "./TaskComposer.js";
import { creationDirection, creationAssetReferenceKey, type AssetVersionRefV1, DEFAULT_CREATION_ANALYSIS_LIMITS, isCollaborationAddress, isCreationResourceMaintenance } from "@onepix/domain";
import {projectTaskConversation} from "./task-conversation-turns.js";
import {automaticPlanningClaim} from "./automatic-plan-handoff.js";
import { conversationCapabilities, localCompositionScope } from "./creation-defaults.js";
import { taskResearchAuthorization } from "./task-research-authorization.js";
import { useTaskConfiguration } from "../../settings/useTaskConfiguration.js";
import type { AgentModelOverrides } from "@onepix/agent-contracts";
import type { WorkspacePathPermissionV1 } from "@onepix/agent-contracts";
import { conversationPreferences } from "@onepix/contracts/settings";
import type { SessionPermission } from "@onepix/domain";
import { PermissionChoice } from "../settings/ConversationPreferences.js";
import {applyInitialWorkspacePermissions} from "../workspace/initial-workspace-permissions.js";
import {appendAgentFileReference,type TaskFileReferenceTarget} from "./task-file-reference.js";
import type {TaskAgentFileReference} from "@onepix/domain";
import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import type { CreationResearchAuthorizationV1, CreationAuthorizationV1, TaskAgentCompositionV1, TaskSessionId, TaskSourceSelections } from "@onepix/domain";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {hasTaskSessionPages, loadCompleteTaskSession} from "../../hooks/useTaskSession.js";

import type { OnePixApi } from "../../../../preload/api.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  AgentModelSettings,
  areAgentModelSelectionsValid,
} from "./AgentModelSettings.js";
import { TaskSourceControls } from "./TaskSourceControls.js";
import { AgentComposerAttachments } from "./AgentComposerAttachments.js";
import { removeTaskSourceAttachments, useMaterialAttachments, useTaskSourceAttachments } from "./task-source-attachments.js";
import { agentUnavailableLabel } from "./agent-failure-format.js";
import {buildTaskComposition} from "./task-source-composition.js";
import {
  newTaskSessionId,
  newTaskSessionOperationId,
} from "./task-session-identities.js";

type ComposerApi = Pick<OnePixApi, "agent" | "taskResources" | "taskSession"> & Partial<Pick<OnePixApi,"searchConnectors"|"project"|"providers">>;

interface PendingAttempt {
  readonly workspacePermissions?: readonly WorkspacePathPermissionV1[];
  readonly composition: TaskAgentCompositionV1;
  readonly researchAuthorization?: CreationResearchAuthorizationV1;
  readonly creationAuthorization: CreationAuthorizationV1;
  readonly createIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly displayTitle: string;
  readonly message: string;
  readonly references: TaskSessionHistoryReferenceV1[];
  readonly images: readonly DraftMessageImage[];
  readonly outputPolicy: TaskWorkspaceSelectionV1["output_policy"];
  readonly projectId?: NonNullable<TaskWorkspaceSelectionV1["project_id"]>;
  readonly sendIdempotencyKey: ReturnType<typeof newTaskSessionOperationId>;
  readonly taskSessionId: ReturnType<typeof newTaskSessionId>;
}

interface ActiveAttempt {
  readonly revision: number;
  readonly taskSessionId: TaskSessionId;
}

interface PreparedMessage {
  readonly attempt: PendingAttempt;
  readonly created: TaskSessionDetailViewV1;
  readonly images: import("@onepix/domain").TaskMessageImage[];
}

export function NewAgentTaskComposer({
  api,
  contextControls,
  initialStyleRef,
  onCreated,
  utilityReady,
  workspace,
  workspacePermissions,
  onActiveChange,
  onFileReferenceTargetChange,
}: {
  readonly api: ComposerApi;
  readonly contextControls?: React.ReactNode;
  readonly initialStyleRef?: import("@onepix/domain").StyleRevisionRef;
  readonly onCreated: (taskSessionId: TaskSessionId) => void;
  readonly utilityReady: boolean;
  readonly workspace: TaskWorkspaceSelectionV1;
  readonly workspacePermissions?: readonly WorkspacePathPermissionV1[] | undefined;
  readonly onActiveChange?: (active:boolean)=>void;
  readonly onFileReferenceTargetChange?: ((target:TaskFileReferenceTarget|undefined)=>void)|undefined;
}): React.JSX.Element {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const [imageDrafts,setImageDrafts]=useState<DraftMessageImage[]>([]);
  const taskConfiguration=useTaskConfiguration();
  const [materials, setMaterials] = useState<AssetVersionRefV1[]>([]);
  const materialItems = useMaterialAttachments(api, materials);
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState<PendingAttempt>();
  const [prepared, setPrepared] = useState<PreparedMessage>();
  const [activeAttempt, setActiveAttempt] = useState<ActiveAttempt>();
  const activeAttemptToken = useRef<object | undefined>(undefined);
  const visibleWorkspace = useRef<TaskWorkspaceSelectionV1 | undefined>(undefined);
  useLayoutEffect(() => {
    visibleWorkspace.current = workspace;
    return () => { visibleWorkspace.current = undefined; };
  }, [workspace]);
  const [modelOverrides, setModelOverrides] = useState<AgentModelOverrides>();
  const [sourceSelections, setSourceSelections] = useState<TaskSourceSelections>({knowledge:[],skills:[],...(initialStyleRef?{style:{schema_version:1,preset:initialStyleRef}}:{})});
  useEffect(() => { if (initialStyleRef) setSourceSelections(current => ({...current,style:{schema_version:1,preset:initialStyleRef}})); }, [initialStyleRef]);
  const [selectedSkillsValid, setSelectedSkillsValid] = useState(true);
  const [importingContext, setImportingContext] = useState(false);
  const [fileReferences,setFileReferences]=useState<TaskAgentFileReference[]>([]);
  const attachments = useTaskSourceAttachments(sourceSelections, fileReferences);
  const fileReferencesRef=useRef(fileReferences);fileReferencesRef.current=fileReferences;
  const fileScope=useMemo(()=>workspace.project_id?{kind:"project" as const,project_id:workspace.project_id}:{kind:"global" as const},[workspace.project_id]);
  useLayoutEffect(()=>{fileReferencesRef.current=[];setFileReferences([]);setImageDrafts([]);},[fileScope]);
  const agent = useAgentSession(api.agent, utilityReady, { recoverExistingSession: false });
  const busy = creating || activeAttempt !== undefined;
  useEffect(()=>{onActiveChange?.(busy);},[busy,onActiveChange]);
  const transferLocked = busy || pendingAttempt !== undefined || !!prepared;
  const transfers = useTransferredFiles({
    project:api.project, scope:fileScope, images:imageDrafts, references:fileReferences,
    locked:transferLocked || importingContext || !utilityReady,
    addImages:images=>setImageDrafts(current=>[...current,...images]),
    save:async next=>{
      fileReferencesRef.current=next;
      setFileReferences(next);
      return true;
    },
  });
  const settingsLocked = transferLocked || transfers.importing;
  const draft = {api, projectId:workspace.project_id ?? null, text:message, onChange:setMessage,
    disabled:settingsLocked || importingContext || !utilityReady};
  const sources = useComposerSources(draft);
  const history = useTaskHistory({...draft, disabled:busy || !!pendingAttempt || importingContext || !utilityReady,
    onPickSource:sources.pick});
  const availability = agent.availability?.available === true ? agent.availability : undefined;
  const [selectedPermission,setPermission] = useState<SessionPermission>();
  const prefs = conversationPreferences(taskConfiguration.snapshot);
  const permission = selectedPermission === "auto" && !prefs.autoReview ? "workspace-write" : selectedPermission ?? prefs.permission;
  const composition = {
    ...buildTaskComposition(sourceSelections, modelOverrides,fileReferences.length?fileReferences:undefined),
    ...(permission !== "workspace-write" ? { permission_mode:permission } : {}),
  };
  useEffect(()=>{
    if(!onFileReferenceTargetChange)return;
    if(settingsLocked||!utilityReady||!api.project?.captureFileForCreation){onFileReferenceTargetChange(undefined);return;}
    let current=true;
    onFileReferenceTargetChange({kind:"creation",scope:fileScope,receive(reference){
      if(!current)throw Error("agent_file_receiver_closed");
      if(JSON.stringify(reference.scope)!==JSON.stringify(fileScope))throw Error("agent_file_scope_mismatch");
      const next=appendAgentFileReference(fileReferencesRef.current,reference);
      fileReferencesRef.current=next;setFileReferences(next);
    }});
    return ()=>{current=false;onFileReferenceTargetChange(undefined);};
  },[api.project,fileScope,onFileReferenceTargetChange,settingsLocked,utilityReady]);
  const addressed = isCollaborationAddress(message);
  const canStart = !transfers.blocked && !importingContext && !addressed && utilityReady && availability !== undefined &&
    areAgentModelSelectionsValid(availability, modelOverrides) && selectedSkillsValid &&
    message.trim().length > 0 && !busy && (pendingAttempt!==undefined || taskConfiguration.ready);

  const start = async (): Promise<void> => {
    const text = message.trim();
    if (!canStart || text.length === 0) return;
    setError(undefined);
    if (prepared) {
      if (workspace.project_id !== prepared.attempt.projectId || workspace.output_policy !== prepared.attempt.outputPolicy) {
        setError(t("taskHistory.originalWorkspace"));
        return;
      }
      // Reuse the original authorization, uploaded images and operation identity.
      // A lost response cannot turn an explicit retry into a second first turn.
      return sendFirst({...prepared, attempt:{...prepared.attempt, message:text, references:history.references}}, true);
    }
    setCreating(true);
    let attempt:PendingAttempt;
    try {
      if(!pendingAttempt && !taskConfiguration.configuration)throw Error("Invalid task configuration");
      const budget=taskConfiguration.configuration!;
      const direction = creationDirection(text);
      const mode = direction.selection === "agent" ? "direct" : direction.selection;
      const researchAuthorization = !pendingAttempt && !direction.offline
        ? await taskResearchAuthorization(api.searchConnectors, taskConfiguration.snapshot) : undefined;
      attempt = pendingAttempt ?? {
      composition: {...composition, ...(direction.selection === "agent" ? {execution_selection:"agent" as const} : {})},
      ...(researchAuthorization ? {researchAuthorization} : {}),
      creationAuthorization: {
        schema_version:1, execution_policy:{mode},
        ...(direction.composeOnly ? localCompositionScope(materials) : {
          assets:{publish_global:true,read_project_ids:[],...(materials.length ? {references:materials} : {})},
          capabilities:conversationCapabilities(),
          analysis:{schema_version:1 as const,modes:["vision","transcription","document","video"],limits:DEFAULT_CREATION_ANALYSIS_LIMITS},
        }),
        budget:{max_calls:budget.max_calls,max_tool_calls:budget.max_tool_calls,max_no_progress_retries:budget.max_no_progress_retries},
      },
      createIdempotencyKey: newTaskSessionOperationId(),
      displayTitle: workspace.display_title,
      ...(workspacePermissions?.length?{workspacePermissions:structuredClone(workspacePermissions)}:{}),
      message: text,
      references: structuredClone(history.references),
      images:imageDrafts,
      outputPolicy: workspace.output_policy,
      ...(workspace.project_id === undefined ? {} : { projectId: workspace.project_id }),
      sendIdempotencyKey: newTaskSessionOperationId(),
      taskSessionId: newTaskSessionId(),
    };
    } catch(candidate) {
      setError(taskSessionError(candidate,t("taskSession.error.create")));setCreating(false);return;
    }
    if (pendingAttempt === undefined) setPendingAttempt(attempt);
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
    let images: import("@onepix/domain").TaskMessageImage[];
    try {
      await applyInitialWorkspacePermissions(api.project,created.task_session_id,attempt.workspacePermissions);
      images=await uploadMessageImages(api.project,created.task_session_id,attempt.images);
    } catch (candidate) {
      setError(taskSessionError(candidate,t(attempt.images.length?"agent.images.uploadFailed":"workspace.files.grantFailed")));
      setCreating(false);
      return;
    }
    setCreating(false);
    setPendingAttempt(undefined);
    return sendFirst({attempt,created,images}, attempt.references.length > 0, recovered);
  };

  const sendFirst = async ({attempt,created,images}:PreparedMessage, waitForAcceptance:boolean, recovered=false) => {
    // Navigation belongs to this composer, while the original send and its
    // authorized plan may finish after the user opens another workspace.
    const open = () => {
      const visible = visibleWorkspace.current;
      if (visible && visible.project_id === attempt.projectId && visible.output_policy === attempt.outputPolicy) {
        onCreated(created.task_session_id);
      }
    };
    if (recovered && created.creation_readiness?.status !== "ready") {
      open();
      return;
    }
    const token = {};
    activeAttemptToken.current = token;
    const current = () => activeAttemptToken.current === token;
    setActiveAttempt({ revision: created.revision, taskSessionId: created.task_session_id });
    if (waitForAcceptance) setPrepared({attempt,created,images});
    else open();
    let accepted = false;
    try {
      const sentPage = await api.taskSession.send({
        expected_revision: created.revision,
        idempotency_key: attempt.sendIdempotencyKey,
        message: attempt.message,
        ...(attempt.references.length ? {history_references:attempt.references} : {}),
        ...(images.length?{images}:{}),
        schema_version: 1,
        task_session_id: created.task_session_id,
      });
      if (!current()) return;
      if (sentPage.task_session_id !== created.task_session_id) throw Error("task_session_refresh_identity_mismatch");
      accepted = true;
      if (waitForAcceptance) {
        setPrepared(undefined);
        open();
      }
      setActiveAttempt({revision: sentPage.revision, taskSessionId: sentPage.task_session_id});
      const sent = hasTaskSessionPages(sentPage)
        ? await loadCompleteTaskSession(api.taskSession, created.task_session_id, current) : sentPage;
      if (!current()) return;
      const afterSequence = created.conversation.reduce((sequence, event) => Math.max(sequence, event.sequence), -1);
      const freshEvents = currentOperationEvents(projectTaskConversation(sent.conversation).at(-1)?.items ?? []).filter(event => event.sequence > afterSequence);
      const reply = freshEvents.findLast(event => event.payload.type === "assistant.reply");
      const readySequence = reply?.payload.type === "assistant.reply" && reply.payload.decision === "plan" ? reply.sequence : afterSequence;
      if (freshEvents.some(operationBlocksHandoff) || freshEvents.some(({ payload, sequence }) => sequence > readySequence && (payload.type === "assistant.failure" || payload.type === "creation.stage" && payload.status === "failed" || payload.type === "system.notice" && ["process_unavailable","creation_no_progress"].includes(payload.notice)))) return;
      const delegated = "execution_selection" in attempt.composition && attempt.composition.execution_selection === "agent";
      if ((delegated || attempt.creationAuthorization.execution_policy.mode === "plan_review") && !isCreationResourceMaintenance(attempt.message)) {
        const claim = automaticPlanningClaim(api.taskSession, sent, { expectedTaskSessionId: created.task_session_id, afterSequence });
        if (claim) await claim.start();
      }
      setMessage("");setImageDrafts([]);history.reset();
    } catch (candidate) {
      // A revoked quote can fail before any event reaches the task. Keep that
      // draft here, but open the durable route if the send actually committed.
      if (!waitForAcceptance || accepted || !current()) return;
      let persisted = false;
      try {
        const check = await api.taskSession.get({schema_version:1,task_session_id:created.task_session_id});
        persisted = check.task_session_id === created.task_session_id &&
          check.conversation.some(event => event.payload.type === "user.message" && event.creation?.event_id === attempt.sendIdempotencyKey);
      } catch { /* Keep the same idempotency key when delivery is uncertain. */ }
      if (!current()) return;
      if (persisted) {
        setPrepared(undefined);
        open();
      } else {
        setError(taskSessionError(candidate, t("taskHistory.firstSendFailed")));
      }
    } finally {
      if (current()) {activeAttemptToken.current = undefined; setActiveAttempt(undefined);}
    }
  };

  const cancel = async (): Promise<void> => {
    if (activeAttempt === undefined) return;
    activeAttemptToken.current = undefined;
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
    <TaskComposer
      className="new-agent-task-composer"
      label={t("agent.goal.label")}
      disabled={busy}
      readOnly={pendingAttempt !== undefined}
      id="new-agent-task-message"
      onChange={setMessage}
      onFiles={transfers.onFiles}
      canSend={canStart}
      actionLabel={t(activeAttempt === undefined ? "agent.action.start" : "taskSession.action.cancel")}
      running={activeAttempt !== undefined}
      onSend={() => void start()}
      onStop={() => void cancel()}
      placeholder={t("agent.goal.placeholder")}
      value={message}
      header={<>
        {contextControls}
        {history.header}
        {addressed && <p className="quiet-text" role="status">{t("conversation.collaboration.originalTask")}</p>}
        <DraftImageTray items={imageDrafts} disabled={settingsLocked} onRemove={index=>setImageDrafts(values=>values.filter((_,i)=>i!==index))}/>
      </>}
      attachments={<>
        {transfers.status}
        <AgentComposerAttachments previewFiles={transfers.previewFiles} items={[...attachments.items, ...materialItems]} disabled={settingsLocked || importingContext}
          onRemove={ids => {
            if (materialItems.some(item => ids.includes(item.id))) {
              setMaterials(current => current.filter(ref => !ids.includes(creationAssetReferenceKey(ref))));
              return;
            }
            setSourceSelections(current => removeTaskSourceAttachments(current, ids));
            const next = fileReferencesRef.current.filter(reference => !ids.includes(reference.id));
            fileReferencesRef.current = next;
            setFileReferences(next);
          }} />
      </>}
      footer={<>
        {error === undefined ? null : <p className="inline-error" role="alert">{error}</p>}
        {agent.availability?.available === false ? (
          <p className="inline-status" role="status">{agentUnavailableLabel(agent.availability, t)}</p>
        ) : null}
      </>}
    >
      <div className="agent-composer-toolbar agent-composer-toolbar--compact">
        <ComposerAddMenu disabled={settingsLocked} sourceRequest={sources.request}>
          <AgentMaterialPicker api={api} currentProject={workspace.project_id} selected={materials} disabled={settingsLocked} onChange={setMaterials}/>
          {sources.shotPicker}
          <TaskSourceControls api={api.taskResources} target={{kind:"workspace",...(workspace.project_id?{project_id:workspace.project_id}:{})}} selected={sourceSelections} disabled={settingsLocked} onChange={setSourceSelections} onValidityChange={setSelectedSkillsValid}
            onResourceLabels={attachments.onResourceLabels} onImportingChange={setImportingContext}
            fileContext={api.project?{api:api.project,scope:fileScope,permissions:workspacePermissions,references:fileReferences,onAdd:reference=>{if(JSON.stringify(reference.scope)!==JSON.stringify(fileScope))throw Error("agent_file_scope_mismatch");const next=appendAgentFileReference(fileReferencesRef.current,reference);fileReferencesRef.current=next;setFileReferences(next);}}:undefined}/>
        </ComposerAddMenu>
        {history.button}
        <PermissionChoice disabled={settingsLocked} value={permission} onChange={setPermission}/>
        {availability === undefined ? null : (
          <AgentModelSettings compact
            providers={api.providers}
            onPlanningVerified={agent.refreshAvailability}
            availability={availability}
            disabled={settingsLocked}
            onChange={setModelOverrides}
            {...(modelOverrides === undefined ? {} : { modelOverrides })}
          />
        )}
      </div>
    </TaskComposer>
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
