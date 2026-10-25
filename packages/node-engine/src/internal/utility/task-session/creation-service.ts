import {creationAssetPolicy} from "./creation-asset-policy.js";
import { requireVideoCreationDocument } from "@onepix/domain";
import type {NativeExecutionOwnership} from "../../../execution-ownership.js";
import {authenticateCreationPreparationOwner} from "../resources/creation-preparation-owner.js";
import {CreationResourcePreparationUnavailable} from "../resources/preparation-unavailable.js";
import {MAX_TOOL_CALLS} from "@onepix/agent-contracts";
import {creationSourceViews} from "./creation-source-views.js";
import {resolveCreationWorkspaceArtifact} from "./creation-source-adoption.js";
import {captureCreationAnalysisScope} from "./creation-analysis-authority.js";
import { ONE_CLICK_PROVIDER_CALL_LIMIT } from "./creation-one-click-budget.js";
import { currentCreationIntent, intentDigest, intentNotice } from "./creation-intent.js";
import { FileWorkspaceOwnerStore, FileCreationIntentStore } from "@onepix/persistence";
import { creationIntentGrantSchema } from "@onepix/agent-contracts";
import {currentTaskComposition} from "@onepix/domain";
import { creationStyleBindingsCoverIntent, creationStyleBindingsFromIntent, creationStyleBindings, rebindCreationStyles, retainedCreationStyleRoot, requireResolvedCreationSelections } from "./creation-resources.js";
import { creationAppliedResourceProof } from "@onepix/agent-contracts";
import { createHash } from "node:crypto";
import { canonicalJson } from "@onepix/agent-planning";
import * as ipc from "@onepix/contracts";
import { artifactRefSchema, creationDocumentSchema, taskSessionSchema, type TaskId, type TaskSessionId, type TaskSessionV1 } from "@onepix/domain";
import { batchCreateOutputSchema, type BatchCreateOutputV1, type CreationStateV2, type TaskSessionStore } from "@onepix/application";
import { projectCreationCurrentWork } from "@onepix/agent-execution";
import { creationJournalEventSchema, defaultCreationLocalToolPolicy, type CreationContinuationV1, type CreationPlanningAttemptV2, type CreationPlanningBindingV2, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import type { PlanningGenerateOrigin } from "../resources/planning-guidance.js";
import type { DesktopCreationEntry } from "./creation-entry.js";
import type { TaskSessionPlannerPort } from "./service.js";
import { CreationConversationReader } from "./creation-conversation.js";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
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
const requiresOperationReconciliation = (state: CreationStateV2) => state.operations.some(operation => {
  const outcome = operation.late_outcome ?? operation.outcome;
  return ["prepared", "dispatched", "running", "unknown"].includes(operation.status) ||
    outcome?.status === "unknown" || outcome?.status === "running" ||
    operation.status === "cancelled" && operation.dispatched_at !== undefined &&
      !["succeeded", "failed", "cancelled"].includes(outcome?.status ?? "unknown") ||
    operation.provider_calls?.some(call => call.status === "unknown" || call.status === "dispatched");
});
/** Original terminal observations resolve uncertainty, not the conservative time
 * charge. Old journals intentionally retain their exact reservation/head bytes. */
function originalTerminalActions(events: readonly CreationJournalEventV2[]): ReadonlySet<string> {
  const actions = new Map<string, CreationJournalEventV2>();
  const terminal = new Set<string>();
  for (const event of events) {
    const payload = event.payload;
    if (payload.type === "action.intent") actions.set(event.event_id, event);
    if (payload.type !== "action.observation" || !["succeeded", "failed"].includes(payload.status)) continue;
    const action = actions.get(payload.action_event_id);
    if (action?.payload.type === "action.intent" && action.task_session_id === event.task_session_id &&
        action.sequence < event.sequence && action.payload.continuation_id === payload.continuation_id &&
        action.payload.operation_id === payload.operation_id) terminal.add(action.event_id);
  }
  return terminal;
}
export const requiresContinuationReconciliation = (cursor: CreationContinuationV1 | undefined, events: readonly CreationJournalEventV2[]) => {
  if (cursor?.active_action !== undefined || cursor?.phase_feedback !== undefined || cursor?.conversation !== undefined) return true;
  const terminal = originalTerminalActions(events);
  if (cursor?.execution_time?.reservations.some(reservation => reservation.kind === "tool" &&
      (reservation.retained || reservation.elapsed_ms === undefined) && !terminal.has(reservation.call_event_id))) return true;
  // Cancellation clears the cursor before an action's original receipt may be
  // available. Exact journal evidence also covers owners without a time policy.
  return events.some(event => event.payload.type === "action.intent" && !terminal.has(event.event_id));
};
export interface CreationTaskSessionPlannerPort extends Omit<TaskSessionPlannerPort, "plan"> {
  plan(request: ipc.AgentPlanRequestHostV1, signal?: AbortSignal, origin?: PlanningGenerateOrigin): Promise<Awaited<ReturnType<TaskSessionPlannerPort["plan"]>>>;
  recoverGenerate(request: ipc.TaskSessionGenerateHostRequestV1, signal: AbortSignal | undefined, origin: PlanningGenerateOrigin): Promise<Awaited<ReturnType<TaskSessionPlannerPort["plan"]>>>;
}
export interface CreationTaskSessionServiceDependencies {
  ownership?:Pick<NativeExecutionOwnership,"withSession"|"withSessionControl"|"withTaskControl"|"currentSignal"|"untilAccepted"|"joinSession">;
  entry: DesktopCreationEntry;
  preview?: (id: TaskSessionId, artifact: import("@onepix/domain").ArtifactRef, documentRevision: number) => Promise<import("@onepix/domain").PreviewRef>;
  metadata: TaskSessionStore;
  clock: {
    now(): Date;
  };
  planner: CreationTaskSessionPlannerPort;
  histories?: {
    delete(taskId: TaskId, signal: AbortSignal): Promise<void>;
  };
  batches?: { load(taskId: TaskId): Promise<BatchCreateOutputV1 | undefined> };
}
/** Existing desktop task channels are projections and typed intents for the shared work owner. */
export class CreationTaskSessionService {
  readonly #listeners = new Set<(event: ipc.TaskSessionSubscriptionEventV1) => void>();
  readonly #sequences = new Map<string, number>();
  readonly #publishedCompletions = new Map<string, string>();
  readonly #continuations = new Map<TaskSessionId, Promise<unknown>>();
  readonly #batchActivities = new Map<TaskId, ipc.BatchActivityV1>();
  readonly dependencies: CreationTaskSessionServiceDependencies;
  constructor(dependencies: CreationTaskSessionServiceDependencies) { this.dependencies = dependencies; }
  async initialize():Promise<void> {
    // Views load current JSON on demand. Startup cannot recover or dispatch another host's task.
  }
  subscribe(listener: (event: ipc.TaskSessionSubscriptionEventV1) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  private async required(id: TaskSessionId) {
    const result = await this.dependencies.metadata.get(id);
    if (!result) throw Object.assign(Error("task_session_missing"), {
      code: "NOT_FOUND"
    });
    return result;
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
    await this.create(request, "agent", signal);
    if (request.initial_message) {
      await this.dependencies.entry.controller.send({
        task_session_id: request.task_session_id,
        event_id: request.idempotency_key,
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
    const document = creationDocumentSchema.parse({
      schema_version: 2, work_kind: "video",
      id: `work_${hash(request.task_session_id).slice(0, 26)}`,
      revision: 0,
      brief: {
        title: request.display_title,
        objective: "initial_message" in request ? request.initial_message ?? request.display_title : request.display_title,
        language: "zh-CN",
        output: {
          schema_version: 1,
          width: 1080,
          height: 1920,
          fps: {
            numerator: 30,
            denominator: 1
          },
          duration_frames: 1,
          duration_tolerance_frames: 0
        }
      },
      shots: [],
      artifacts: [],
      timeline: {
        clips: []
      },
      audio_tracks: [],
      resource_bindings: original?.document.resource_bindings ?? creationStyleBindings(resources,resolved?.stylePins,resolved?.styleRoot),
      ...(original?.document.style_selection??resolved?.styleSelection?{style_selection:original?.document.style_selection??resolved?.styleSelection}:{})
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
      document,
      execution_policy,
      resource_catalog_revision: original?.resource_catalog_revision ?? 0,
      ...(observedIntent?{resource_selection_intent:observedIntent}:{}),
      resources: original?.resources ?? resources.map(creationAppliedResourceProof),
      models: original?.models ?? [],
      budget: original?.budget ?? ("creation_authorization" in request && request.creation_authorization ? { ...request.creation_authorization.budget, max_cost_microunits: request.creation_authorization.budget.cost_policy.kind === "bounded" ? request.creation_authorization.budget.cost_policy.max_cost_microunits : 0 } : { max_calls: ONE_CLICK_PROVIDER_CALL_LIMIT, max_cost_microunits: 0, cost_policy:{kind:"unknown_allowed"} })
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
  private run(id:TaskSessionId, operation:string, signal?:AbortSignal){
    const owner=this.dependencies.ownership?.currentSignal();if(owner)signal=signal?AbortSignal.any([signal,owner]):owner;
    return this.schedule(id,()=>this.continueCurrent(id,operation,signal));
  }
  private async continueCurrent(id: TaskSessionId, operation: string, signal?: AbortSignal) {
    const intent=await currentCreationIntent(this.dependencies.entry,id);
    let cancelled=false;
    await this.dependencies.entry.journal.visit(id,event=>{if(event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression."&&event.sequence>(intent?.activation.sequence??-1))cancelled=true;});
    if(cancelled)return {status:"blocked" as const,reason:"creation_cancelled_requires_new_intent"};
    let head=await this.dependencies.entry.journal.readHead(id),cursor=head?.continuation;
    const initial=await this.dependencies.entry.initializations.get(id);
    let policy=intent?.grant.local_tool_policy??initial?.local_tool_policy;
    if(!policy){const current=await this.dependencies.entry.sessions.get(id);for(const operation of current?.operations??[]){const original=await this.dependencies.entry.admissions.get(operation.id);if(original){policy=original.local_tool_policy;break;}}}
    const originalIntent=cursor?await currentCreationIntent(this.dependencies.entry,id,cursor.continuation_id):undefined;
    const sameIntent=intent?.grant.identity_digest===originalIntent?.grant.identity_digest;
    const successorId=`continue_${hash(operation).slice(0, 40)}`;
    if(cursor&&!sameIntent&&intent){
      const entry=this.dependencies.entry,state=await entry.sessions.get(id);
      // Only a separately activated user grant may retire an old model request.
      // Action receipts and nested review lanes retain their original owner.
      if(!state||requiresOperationReconciliation(state)||requiresContinuationReconciliation(cursor,await this.events(id)))
        return {status:"blocked" as const,reason:"creation_operation_reconciliation_required"};
      const append=async(payload:CreationJournalEventV2["payload"],event_id:string)=>{
        signal?.throwIfAborted();
        const result=await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:head!.event_count,timestamp:this.dependencies.clock.now().toISOString(),stage:state.session.current_stage,document_revision:state.document.revision,payload}),head!.revision);
        head=result.head;
      };
      if(cursor.status==="active")await append({type:"continuation.cancel",continuation_id:cursor.continuation_id,reason:"superseded_by_authorized_intent"},`intent_retire_${intentDigest(intent.grant.operation_id).slice(0,40)}`);
      // Persist the successor explicitly: a cancelled runner never starts one.
      // The old request and retained time reservation remain in the journal.
      const activeTime=policy?.schema_version===2?policy.active_time:cursor.execution_time?.policy;
      await append({type:"continuation.start",continuation_id:successorId,model_call_limit:policy?.schema_version===2?policy.max_model_calls:8,tool_call_limit:policy?.schema_version===2?policy.max_tool_calls:8,...(activeTime?{active_time_policy:activeTime}:{})},`intent_continue_${intentDigest(intent.grant.operation_id).slice(0,40)}`);
      cursor=head!.continuation;
    }
    let active=cursor&&(sameIntent||intent)?cursor:undefined;
    if(!active || active.status!=="active"&&!active.conversation){
      let userSequence=-1,answered=false,continuationSequence=-1,controlSequence=-1,successorStarted=false;
      const requests=new Map<string,number>(),decisions=new Map<string,number>();
      await this.dependencies.entry.journal.visit(id,event=>{
        const payload=event.payload;
        if(payload.type==="continuation.start"){
          if(payload.continuation_id===active?.continuation_id)continuationSequence=event.sequence;
          if(payload.continuation_id===successorId)successorStarted=true;
        }
        if(payload.type==="control.notice")controlSequence=event.sequence;
        if(event.event_id===operation&&payload.type==="user.message")userSequence=event.sequence;
        if(payload.type==="model.request")requests.set(event.event_id,event.sequence);
        if(payload.type==="model.decision"){const sequence=requests.get(payload.request_event_id);if(sequence!==undefined)decisions.set(event.event_id,sequence);}
        if(payload.type==="assistant.response"&&userSequence>=0&&(decisions.get(payload.decision_event_id)??-1)>userSequence)answered=true;
      });
      // The durable response names its actual decision/request. A response to an
      // older request cannot consume feedback that arrived while that model ran.
      // Runner reserves model.request against the context head revision with CAS,
      // so a later request sequence proves this user event entered that context.
      if(answered)return{status:"yielded" as const,reason:"user_message_already_answered"};
      // A reply can yield after feedback that its original request never saw.
      // Only that durable, uncovered user event may own a successor; outcomes,
      // review lanes and unresolved receipts must keep their existing cursor.
      if(active?.status==="yielded"&&!active.active_request&&!active.active_decision&&!active.active_action&&
          !active.conversation&&!active.phase_feedback&&!successorStarted&&continuationSequence>=0&&
          userSequence>continuationSequence&&controlSequence<=continuationSequence&&
          !active.execution_time?.reservations.some(reservation=>reservation.kind==="model"&&reservation.retained)&&
          !requiresContinuationReconciliation(active,await this.events(id))){
        const current=await this.dependencies.entry.sessions.get(id);
        const uncertain=current?.operations.some(operation=>{
          const outcome=operation.late_outcome??operation.outcome;
          return operation.status==="unknown"||operation.status==="dispatched"||outcome?.status==="unknown"||
            operation.status==="cancelled"&&operation.dispatched_at!==undefined&&
              !["succeeded","failed","cancelled"].includes(outcome?.status??"unknown")||
            operation.provider_calls?.some(call=>call.status==="unknown"||call.status==="dispatched");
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
      signal: signal ?? new AbortController().signal
    });
    if (result.status === "blocked") {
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
      throw Error("creation_plan_result_unknown");
    }
    const stale = binding !== undefined && !(await this.dependencies.entry.planningOriginCurrent(binding.attempt)) ||
      pending !== undefined && !(await this.dependencies.entry.planningOriginCurrent(pending));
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
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSessionControl(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.sendOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    })):this.sendOwned(raw,signal);
  }
  private async sendOwned(raw: ipc.TaskSessionSendRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request = ipc.taskSessionSendRequestSchema.parse(raw);
    const metadata = await this.required(request.task_session_id);
    requireResolvedCreationSelections(metadata);
    const events = await this.events(request.task_session_id);
    if (metadata.revision !== request.expected_revision && !events.some(event => event.event_id === request.idempotency_key)) throw conflict();
    await this.requireCurrentCreationIntent(metadata);
    await this.dependencies.entry.controller.send({
      task_session_id: request.task_session_id,
      event_id: request.idempotency_key,
      text: request.message
    });
    await this.invalidatePlanning(await this.required(request.task_session_id));
    await this.dependencies.metadata.updateLatestUserMessage(request.task_session_id, request.message);
    await this.acceptCreationProgress(request.task_session_id,accept);
    await this.retryPendingResources(request.task_session_id,signal);
    await this.run(request.task_session_id, request.idempotency_key, signal);
    return this.publish(request.task_session_id);
  }
  /** Only a fresh explicit message retries its original readiness; reads and startup never prepare. */
  private async retryPendingResources(id:TaskSessionId,signal?:AbortSignal){
    const entry=this.dependencies.entry,state=await entry.sessions.get(id);
    if(!state||state.session.phase!=="working"||state.session.pending_review||requiresOperationReconciliation(state))return;
    const intent=await currentCreationIntent(entry,id),original=intent?.grant??await entry.initializations.get(id),selection=original?.resource_selection_intent;
    if(!selection||!creationStyleBindingsFromIntent(selection).length)return;
    const operation=intent?`intent_readiness_${intentDigest(intent.grant.operation_id).slice(0,40)}`:`readiness_bind_${intentDigest(id).slice(0,40)}`;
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
    if(!accept)return;
    const state=await this.dependencies.entry.sessions.get(id);
    // Plan review needs the completed conversational reply before generating its
    // plan. Other policies acknowledge durable intent while the owner joins all
    // continuation/child work during cancellation and shutdown.
    if(state?.session.execution_policy.mode!=="plan_review")accept(await this.publish(id));
  }
  async generate(raw: ipc.TaskSessionGenerateHostRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.generateOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.generateOwned(raw,signal);
  }
  private async generateOwned(raw: ipc.TaskSessionGenerateHostRequestV1, signal?:AbortSignal) {
    const hostRequest = ipc.taskSessionGenerateHostRequestSchema.parse(raw);
    const {
      host_selection,
      ...request
    } = hostRequest;
    let current = await this.required(request.task_session_id);
    requireResolvedCreationSelections(current);
    const previous = await this.dependencies.entry.planning.getAttempt(request.idempotency_key);
    if (previous) {
      if (previous.task_session_id !== request.task_session_id) throw Error("creation_plan_identity_conflict");
      const origin = this.planningGenerateOrigin(previous, hostRequest);
      const planned = await this.dependencies.planner.recoverGenerate(hostRequest, signal, origin);
      const result = await this.dependencies.entry.planning.getResult(request.idempotency_key);
      if (!result) {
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
        return this.publish(request.task_session_id);
      }
      await this.dependencies.entry.planning.saveBinding(result);
      return this.publishPlanningResult(result, planned);
    }
    if (current.revision !== request.expected_revision) throw conflict();
    const state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (!state) throw Error("creation_session_missing");
    if (state.session.execution_policy.mode === "interactive") {
      await this.run(request.task_session_id, request.idempotency_key, signal);
      return this.publish(request.task_session_id);
    }
    await this.requireCurrentCreationIntent(current);
    const cursor = (await this.dependencies.entry.journal.readHead(request.task_session_id))?.continuation;
    if (cursor?.active_request || cursor?.active_decision || cursor?.active_compaction || cursor?.unknown_compaction || requiresOperationReconciliation(state) ||
        requiresContinuationReconciliation(cursor, await this.events(request.task_session_id))) throw conflict();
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
    const parentOwner=owner.owner.kind==="intent"&&activeIntent?activeIntent.grant.original_owner.identity_digest:original.identity_digest;
    if(state.parent_allowance&&state.parent_allowance.owner_id!==parentOwner)throw Error("creation_plan_parent_budget_owner_changed");
    const planCalls=Math.min(MAX_TOOL_CALLS,original.budget.max_calls??MAX_TOOL_CALLS,state.parent_allowance?.max_calls??MAX_TOOL_CALLS);
    await owner.check();
    const submittedRequest: ipc.AgentPlanningSubmittedRequestV1 = {
      task_session_id: current.task_session_id,
      request: {
        schema_version: 1,
        goal: events.filter(event => event.payload.type === "user.message").map(event => event.payload.type === "user.message" ? event.payload.text : "").join("\n"),
        budget: {
          max_approval_points: 3,
          max_cost_microunits: 5_000_000,
          max_time_ms: 300_000,
          max_tool_calls: planCalls
        },
        capability_requirements: ["video-generation"],
        constraints: {
          language: "zh-CN"
        },
        context_scopes: current.project_id ? [{
          id: current.project_id,
          kind: "project"
        }] : [{
          id: "local",
          kind: "user"
        }],
        desired_artifact_kinds: ["video"],
        preferred_pipeline: {
          id: "standard",
          version: "1.0.0"
        },
        prompt_version: "1.0.0",
        skill_set_version: "1.0.0",
        source_guidance: sourceComposition.source_selections,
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
      metadata_revision: current.revision,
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
    const planned = await this.dependencies.planner.plan({
      ...submittedRequest,
      host_selection
    }, signal, origin);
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
      return this.publish(current.task_session_id);
    }
    const binding = await this.dependencies.entry.planning.saveBinding({
      schema_version: 2,
      attempt,
      agent_session_id: planned.agent_session_id,
      plan_id: planned.plan.plan_id,
      bundle_digest: planned.plan.bundle_digest,
      context_digest: planned.plan.context_digest,
      created_at: this.dependencies.clock.now().toISOString()
    });
    return this.publishPlanningResult(binding, planned);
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
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSession(raw.task_session_id,signal??new AbortController().signal,async ownerSignal=>{const result=await this.approveOwned(raw,ownerSignal);accept(result);})):this.approveOwned(raw,signal);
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
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSessionControl(raw.task_session_id,new AbortController().signal,ownerSignal=>this.cancelOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.cancelOwned(raw,signal);
  }
  private async cancelOwned(raw: ipc.TaskSessionCancelRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionCancelRequestSchema.parse(raw);
    signal?.throwIfAborted();
    const current = await this.required(request.task_session_id);
    if (current.revision !== request.expected_revision) throw conflict();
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
    return ownership?ownership.withSession(request.task_session_id,new AbortController().signal,ownerSignal=>this.updateOwned(request,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.updateOwned(request,signal);
  }
  private async updateOwned(raw: ipc.TaskSessionUpdateRequestV1, signal?:AbortSignal) {
    const request = ipc.taskSessionUpdateRequestSchema.parse(raw);
    signal?.throwIfAborted();
    const current = await this.required(request.task_session_id);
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
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSession(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.creationNewIntentOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    })):this.creationNewIntentOwned(raw,signal);
  }
  private async creationNewIntentOwned(raw:ipc.TaskSessionCreationNewIntentRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request=ipc.taskSessionCreationNewIntentRequestSchema.parse(raw);
    signal?.throwIfAborted();
    return this.schedule(request.task_session_id,async()=>{
      const entry=this.dependencies.entry,store=new FileCreationIntentStore(entry.dependencies.root);
      let grant=await store.get(request.operation_id);
      if(grant&&grant.request_digest!==intentDigest(request))throw conflict();
      let metadata=await this.required(request.task_session_id);
      if(!grant){
        const state=await this.creationDocumentCommand(request);
        if(metadata.revision!==request.expected_metadata_revision||requiresOperationReconciliation(state)||
            requiresContinuationReconciliation((await entry.journal.readHead(request.task_session_id))?.continuation,await this.events(request.task_session_id)))throw conflict();
        const initial=await entry.initializations.get(request.task_session_id);
        const original=initial??(state.operations[0]?await entry.admissions.get(state.operations[0].id):undefined);
        if(!original||original.task_session_id!==request.task_session_id||original.document.id!==state.document.id)throw Error("creation_intent_owner_missing");
        const selected={...metadata,agent_composition:request.agent_composition};
        requireResolvedCreationSelections(selected);
        // Settings can already contain the pending choice. Only the preceding
        // admitted intent proves which selection owns the current work root.
        const authority=(await currentCreationIntent(entry,request.task_session_id))?.grant??initial;
        const {agent_composition:_editedComposition,...metadataOwner}=metadata;
        const authorizedMetadata={...metadataOwner,...(authority?.agent_composition?{agent_composition:authority.agent_composition}:{})};
        const resource_selection_intent=await entry.dependencies.resources?.observe?.(selected,signal,retainedCreationStyleRoot(authorizedMetadata,selected,state.document));
        const resources=resource_selection_intent?[]:(await entry.dependencies.resources?.resolve(selected,{purpose:"selection",original_metadata:metadata,original:state.session,stage:state.session.current_stage,...(signal?{signal}:{})}))?.pages??[];
        const policy=request.creation_authorization.execution_policy;
        const analysisScope=await captureCreationAnalysisScope(entry,{task_session_id:request.task_session_id,work_id:state.document.id,scope:state.session.scope==="project"?{kind:"project",project_id:state.session.project_id!}:{kind:"global"},authorization:request.creation_authorization,...(original.analysis_scope?{original:original.analysis_scope}:{})});
        const input={...(analysisScope?{analysis_scope:analysisScope}:{}),operation_id:request.operation_id,request_digest:intentDigest(request),user_event_id:request.operation_id,original_metadata:metadata,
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
          budget:{...request.creation_authorization.budget,max_cost_microunits:request.creation_authorization.budget.cost_policy.kind==="bounded"?request.creation_authorization.budget.cost_policy.max_cost_microunits:0}};
        if (canonicalJson(await this.required(request.task_session_id)) !== canonicalJson(metadata)) throw conflict();
        grant=await store.save(creationIntentGrantSchema.parse({...input,schema_version:2,created_at:this.dependencies.clock.now().toISOString(),identity_digest:intentDigest(input)}));
        if (canonicalJson(await this.required(request.task_session_id)) !== canonicalJson(metadata)) throw conflict();
      }

      const journal=await this.events(request.task_session_id);
      const activation=journal.find(event=>event.payload.type==="control.notice"&&event.payload.text===intentNotice(grant!));
      if(activation){
        const current=await currentCreationIntent(entry,request.task_session_id);
        const cancelled=journal.some(event=>event.sequence>activation.sequence&&event.payload.type==="control.notice"&&event.payload.text==="The user cancelled future progression.");
        if(!cancelled&&current?.grant.identity_digest===grant.identity_digest){await this.acceptCreationProgress(request.task_session_id,accept);await this.prepareIntentResources(grant,signal);await this.continueCurrent(request.task_session_id,request.operation_id);}
        return this.publish(request.task_session_id);
      }
      const recoveryState=await entry.sessions.get(request.task_session_id);
      if(!recoveryState||requiresOperationReconciliation(recoveryState)||
          requiresContinuationReconciliation((await entry.journal.readHead(request.task_session_id))?.continuation,await this.events(request.task_session_id)))throw conflict();
      const reopenOperation=`intent_work_${intentDigest(request.operation_id).slice(0,40)}`;
      const reopened=recoveryState?.receipts.some(receipt=>receipt.operation_id===reopenOperation);
      const metadataChanges = {
        kind: "agent" as const,
        phase: "conversing" as const,
        agent_composition: request.agent_composition,
        creation_intent_activation: {
          operation_id: grant.operation_id,
          grant_digest: grant.identity_digest,
        },
      };
      const needsMetadataSave = grant.original_metadata.kind!=="agent" || canonicalJson(grant.original_metadata.agent_composition??null)!==canonicalJson(request.agent_composition);
      const originalMetadataCurrent = (current:TaskSessionV1) => canonicalJson(current)===canonicalJson(grant!.original_metadata);
      const activatedMetadataCurrent = (current:TaskSessionV1) => needsMetadataSave && canonicalJson(current)===canonicalJson({
        ...grant!.original_metadata,...metadataChanges,revision:grant!.original_metadata.revision+1,updated_at:current.updated_at,
      });
      metadata=await this.required(request.task_session_id);
      if(!originalMetadataCurrent(metadata)&&!activatedMetadataCurrent(metadata))throw conflict();
      if(!recoveryState||!reopened&&canonicalJson(recoveryState.document)!==canonicalJson(grant.document)||recoveryState.session.scope!==grant.scope||recoveryState.session.project_id!==grant.project_id)throw conflict();
      if(!reopened&&(recoveryState.session.phase!=="working"||!requireVideoCreationDocument(recoveryState.document).shots.length)){
        let source=grant.document;
        if(!requireVideoCreationDocument(source).shots.length&&grant.original_owner.source==="admission"&&entry.dependencies.completedWork){
          const admission=await entry.admissions.get(grant.original_owner.operation_id);
          if(!admission||admission.identity_digest!==grant.original_owner.identity_digest||admission.task_session_id!==request.task_session_id)throw Error("creation_intent_owner_missing");
          if(!("kind" in admission.request)&&["standard","asset-based","short-drama"].includes(admission.request.pipeline_id))source=await entry.dependencies.completedWork(admission.task_id,signal??new AbortController().signal);
        }
        const document=creationDocumentSchema.parse({...source,id:grant.document.id,revision:grant.document.revision+1,artifacts:[...grant.document.artifacts,...source.artifacts.filter(item=>!grant!.document.artifacts.some(previous=>previous.id===item.id&&previous.revision===item.revision))]});
        await entry.sessions.reviseDocument({task_session_id:request.task_session_id,operation_id:reopenOperation,expected_revision:recoveryState.revision,document});
      }
      await entry.controller.send({task_session_id:request.task_session_id,event_id:grant.user_event_id,text:request.message});
      let state=(await entry.sessions.get(request.task_session_id))!;
      const policyOperation=`intent_policy_${intentDigest(request.operation_id).slice(0,40)}`;
      const receipt=state.receipts.find(item=>item.operation_id===policyOperation);
      await entry.sessions.setPolicy({task_session_id:request.task_session_id,operation_id:policyOperation,expected_revision:receipt?receipt.revision-1:state.revision,execution_policy:grant.execution_policy});
      metadata=await this.required(request.task_session_id);
      if(!originalMetadataCurrent(metadata)&&!activatedMetadataCurrent(metadata))throw conflict();
      if(needsMetadataSave&&originalMetadataCurrent(metadata))metadata=await this.save(grant.original_metadata,metadataChanges);
      await entry.controller.recordIntent({task_session_id:request.task_session_id,operation_id:`intent_${request.operation_id}`,text:intentNotice(grant)});
      const accepted=await this.publish(request.task_session_id);
      if(grant.execution_policy.mode!=="plan_review")accept?.(accepted);
      await this.prepareIntentResources(grant,signal);
      await this.continueCurrent(request.task_session_id,request.operation_id);
      return this.publish(request.task_session_id);
    });
  }
  private async prepareIntentResources(grant:import("@onepix/agent-contracts").CreationIntentGrantV2,signal?:AbortSignal){
    if(!grant.resource_selection_intent)return;
    const entry=this.dependencies.entry,task=await this.required(grant.task_session_id),state=await entry.sessions.get(grant.task_session_id);
    if(!state)throw Error("creation_intent_owner_missing");
    const ready=await entry.dependencies.resources?.resolve(task,{purpose:"selection",original:state.session,stage:state.session.current_stage,...(signal?{signal}:{})});
    const current=await entry.sessions.get(grant.task_session_id);
    if(!current||current.revision!==state.revision||canonicalJson(await this.required(grant.task_session_id))!==canonicalJson(task))throw conflict();
    if(current.receipts.some(receipt=>receipt.operation_id===`intent_readiness_${intentDigest(grant.operation_id).slice(0,40)}`))return;
    await entry.sessions.reviseDocument({task_session_id:grant.task_session_id,expected_revision:current.revision,operation_id:`intent_readiness_${intentDigest(grant.operation_id).slice(0,40)}`,document:{...rebindCreationStyles(current.document,ready!),revision:current.document.revision+1}});
  }
  private async creationDocumentCommand(request: {task_session_id:TaskSessionId; operation_id:string; expected_revision:number; document_revision:number}) {
    await this.required(request.task_session_id);
    const state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (!state) throw conflict();
    if (!state.receipts.some(receipt => receipt.operation_id === request.operation_id) &&
      (state.revision !== request.expected_revision || state.document.revision !== request.document_revision)) throw conflict();
    return state;
  }
  async creationPolicy(raw: ipc.TaskSessionCreationPolicyRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.creationPolicyOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.creationPolicyOwned(raw,signal);
  }
  private async creationPolicyOwned(raw: ipc.TaskSessionCreationPolicyRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, requested_policy, ...command} = ipc.taskSessionCreationPolicyRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.required(command.task_session_id);
    await this.dependencies.entry.controller.switchPolicy({...command, mode:requested_policy.mode, ...(requested_policy.mode === "interactive" && requested_policy.auto_advance_through ? {auto_advance_through:requested_policy.auto_advance_through} : {})});
    return this.publish(command.task_session_id);
  }
  async creationEdit(raw: ipc.TaskSessionCreationEditRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.creationEditOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.creationEditOwned(raw,signal);
  }
  private async creationEditOwned(raw: ipc.TaskSessionCreationEditRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, document_revision: _document, ...command} = ipc.taskSessionCreationEditRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(raw);
    await this.dependencies.entry.controller.edit(command);
    return this.publish(command.task_session_id);
  }
  async creationUndo(raw: ipc.TaskSessionCreationUndoRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.creationUndoOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.creationUndoOwned(raw,signal);
  }
  private async creationUndoOwned(raw: ipc.TaskSessionCreationUndoRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationUndoRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    await this.dependencies.entry.controller.undo(command);
    return this.publish(command.task_session_id);
  }
  async creationRedo(raw: ipc.TaskSessionCreationRedoRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.creationRedoOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.creationRedoOwned(raw,signal);
  }
  private async creationRedoOwned(raw: ipc.TaskSessionCreationRedoRequestV1, signal?:AbortSignal) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationRedoRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    await this.dependencies.entry.controller.redo(command);
    return this.publish(command.task_session_id);
  }
  async creationAssessment(raw:ipc.TaskSessionCreationAssessmentRequestV1,signal?:AbortSignal){
    const request=ipc.taskSessionCreationAssessmentRequestSchema.parse(raw),perform=async(active:AbortSignal)=>{const state=await this.dependencies.entry.sessions.get(request.task_session_id),owner=state?.document.work_kind==="series"?this.dependencies.entry.dependencies.seriesAssessments:this.dependencies.entry.dependencies.assessments;if(!owner)throw Error("production_assessment_unavailable");const {schema_version:_schema,...command}=request;await owner.record(command,active);return this.publish(request.task_session_id);};
    const ownership=this.dependencies.ownership;return ownership?ownership.withSession(request.task_session_id,signal??new AbortController().signal,perform):perform(signal??new AbortController().signal);
  }
  async creationConfirmReview(raw: ipc.TaskSessionCreationConfirmReviewRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSessionControl(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.creationConfirmReviewOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    })):this.creationConfirmReviewOwned(raw,signal);
  }
  private async creationConfirmReviewOwned(raw: ipc.TaskSessionCreationConfirmReviewRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const {schema_version: _schema, ...command} = ipc.taskSessionCreationConfirmReviewRequestSchema.parse(raw);
    signal?.throwIfAborted(); await this.creationDocumentCommand(command);
    try { await this.dependencies.entry.controller.confirm(command); }
    catch (error) { if (error instanceof Error && error.message === "review_conflict") throw conflict(); throw error; }
    // The durable confirmation owns progression; renderer disposal cannot cancel it.
    const accepted=await this.publish(command.task_session_id);
    accept?.(accepted);
    const state=await this.dependencies.entry.sessions.get(command.task_session_id),phase=state?.production_phase;
    const phaseConfirmation=command.stage==="rough_cut"&&phase?.review.stage==="rough_cut"&&phase.review.id===command.review_id&&phase.review.document_revision===command.document_revision;
    const waiting=phaseConfirmation&&(await this.dependencies.entry.dependencies.tasks.loadRun(phase.proof.task_id))?.status==="awaiting_review";
    if(waiting)await this.dependencies.entry.resume(phase!.proof.task_id,command.task_session_id);
    else await this.run(command.task_session_id, command.operation_id);
    return this.publish(command.task_session_id);
  }
  async creationContinue(raw: ipc.TaskSessionCreationContinueRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.untilAccepted<ipc.TaskSessionDetailViewV1>(accept=>ownership.withSessionControl(raw.task_session_id,new AbortController().signal,async ownerSignal=>{
      const result=await this.creationContinueOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal,accept);
      accept(result);
    })):this.creationContinueOwned(raw,signal);
  }
  private async creationContinueOwned(raw: ipc.TaskSessionCreationContinueRequestV1, signal?:AbortSignal, accept?: (detail: ipc.TaskSessionDetailViewV1) => void) {
    const request = ipc.taskSessionCreationContinueRequestSchema.parse(raw);
    signal?.throwIfAborted();
    await this.requireCurrentCreationIntent(await this.required(request.task_session_id));
    const events = await this.events(request.task_session_id);
    const previous = events.find(event => event.event_id === `control_${hash(request.operation_id)}`);
    const text = `Continue creation: ${canonicalJson(request)}`;
    if (previous) {
      if (previous.payload.type !== "control.notice" || previous.payload.text !== text) throw conflict();
    } else {
      await this.creationDocumentCommand(request);
      await this.dependencies.entry.controller.recordIntent({task_session_id:request.task_session_id,operation_id:request.operation_id,text});
    }
    await this.acceptCreationProgress(request.task_session_id,accept);
    await this.run(request.task_session_id,request.operation_id);
    return this.publish(request.task_session_id);
  }
  private completionPending(state: CreationStateV2, operation: CreationStateV2["operations"][number]): boolean {
    if (!operation.dispatched_at || operation.cancel_requested_at) return false;
    if (["dispatched", "running", "unknown"].includes(operation.status)) return true;
    if (operation.status !== "succeeded" || operation.outcome?.status !== "succeeded" || !operation.outcome.artifacts.length) return false;
    const receipt = state.receipts.find(row => row.operation_id === `adopt_${hash(operation.id)}`);
    if (!receipt) return state.document.revision === operation.document_revision || state.production_phase?.proof.pipeline_operation_id === operation.id;
    if (!this.dependencies.entry.dependencies.quality || receipt.document_revision !== state.document.revision) return false;
    const video = operation.outcome.artifacts.find(ref => ref.kind === "video");
    if (!video || !state.document.artifacts.some(row => canonicalJson(row.content) === canonicalJson(video))) return false;
    // This is only a scheduling hint. The original publication is authenticated by
    // the controller's completion hook and again by the quality projection below.
    return state.current_quality?.document_revision !== state.document.revision || canonicalJson(state.current_quality.output) !== canonicalJson(video);
  }
  private async reconcileCompleted(metadata: TaskSessionV1, state: CreationStateV2 | undefined, signal?: AbortSignal): Promise<boolean> {
    const { entry, ownership } = this.dependencies;
    // The live original lifetime owns its completion. Reads only settle an abandoned,
    // already-completed kernel result after acquiring this session's current OS lease.
    if (!state?.operations.some(op => this.completionPending(state, op)) || ownership?.currentSignal()) return false;
    const taskId = metadata.run_task_ids.at(-1);
    if (!taskId) return false;
    let original: Awaited<ReturnType<typeof entry.admissions.get>>;
    for (const op of state.operations) {
      if (!this.completionPending(state, op)) continue;
      const candidate = await entry.admissions.get(op.id);
      if (state.receipts.some(receipt => receipt.operation_id === `adopt_${hash(op.id)}`) && candidate && ("kind" in candidate.request || !["standard", "asset-based", "short-drama", "creation.compose"].includes(candidate.request.pipeline_id))) continue;
      if (candidate?.task_id === taskId) { original = candidate; break; }
    }
    if (!original) return false;
    if (original.task_session_id !== metadata.task_session_id) throw Error("creation_original_origin_mismatch");
    if ((await entry.dependencies.tasks.loadRun(taskId))?.status !== "completed") return false;
    const settle = async (active: AbortSignal) => {
      active.throwIfAborted();
      const latest = await this.required(metadata.task_session_id), current = await entry.sessions.get(metadata.task_session_id);
      const operation = current?.operations.find(op => op.id === original.operation_id);
      if (latest.run_task_ids.at(-1) !== taskId || !current || !operation || !this.completionPending(current, operation)) return false;
      const run = await entry.dependencies.tasks.loadRun(taskId);
      if (run?.status !== "completed") return false;
      if (run.origin?.kind !== "creation" || run.origin.operation_id !== original.operation_id || run.origin.task_session_id !== original.task_session_id) throw Error("creation_original_origin_mismatch");
      active.throwIfAborted();
      const owner = entry.recoveryAdmission();
      await entry.controller.recover(original.task_session_id, original.operation_id, {
        signal: owner ? AbortSignal.any([active, owner.signal]) : active,
        verify: async () => { active.throwIfAborted(); await owner?.verify(); active.throwIfAborted(); },
        ...(owner?.assertActive ? { assertActive: owner.assertActive } : {}),
      });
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
  async get(raw: ipc.TaskSessionGetRequestV1, signal?: AbortSignal): Promise<ipc.TaskSessionDetailViewV1> {
    return this.readDetail(raw, signal, "read");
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
  private async readDetail(raw: ipc.TaskSessionGetRequestV1, signal: AbortSignal | undefined, mode: "read" | "publish" | "snapshot"): Promise<ipc.TaskSessionDetailViewV1> {
    const request = ipc.taskSessionGetRequestSchema.parse(raw);
    signal?.throwIfAborted();
    let metadata = await this.required(request.task_session_id);
    const historical=await this.dependencies.entry.sessions.store.getHistorical?.(request.task_session_id);
    let state = historical?undefined:await this.dependencies.entry.sessions.get(request.task_session_id);
    const reconciled = !historical && mode !== "snapshot" && await this.reconcileCompleted(metadata, state, signal);
    if (reconciled) {
      metadata = await this.required(request.task_session_id);
      state = await this.dependencies.entry.sessions.get(request.task_session_id);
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
    const unavailableQuality=unavailablePhase&&state?.current_quality?.output.task_id===phaseProof?.task_id;
    const quality=this.dependencies.entry.dependencies.quality,assessments=this.dependencies.entry.dependencies.assessments;
    const verifiedQuality=state?.current_quality&&!unavailableQuality&&quality?await this.readCurrentOutput(request.task_session_id,state.current_quality.output.task_id,signal??new AbortController().signal,active=>quality.current(request.task_session_id,active)):undefined;
    const phasePreview=state?.production_phase?.preview;
    const verifiedPhasePreview=!unavailablePhase&&state&&phasePreview&&await this.dependencies.entry.dependencies.phasePreview?.(request.task_session_id,state.document.revision,phasePreview,signal??new AbortController().signal)?phasePreview:undefined;
    const events = await this.events(request.task_session_id);
    const sourceViews=state?await creationSourceViews(this.dependencies.entry.dependencies.root,state,events,this.dependencies.entry.dependencies.artifacts):undefined;
    const conversationPage = await new CreationConversationReader({visit:async (_id, visit) => { for (const event of events) visit(event); }}).page(request.task_session_id, {
      after_sequence: request.conversation_after_sequence ?? -1,
      limit: request.conversation_page_size ?? 50,
    });
    const conversation = conversationPage.items;
    let showPlan = false;
    if (metadata.current_agent_session_id) {
      const bound = await this.dependencies.entry.planning.getBinding(metadata.current_agent_session_id);
      showPlan = bound !== undefined && (await this.dependencies.entry.planningOriginCurrent(bound.attempt));
      if (!showPlan) for (const op of state?.operations ?? []) {
        const admission = await this.dependencies.entry.admissions.get(op.id);
        if (admission?.source.kind === "approved_plan" && admission.source.bundle.agent_session_id === metadata.current_agent_session_id) {
          showPlan = true;
          break;
        }
      }
    }
    const plan = showPlan && metadata.current_agent_session_id ? (await this.dependencies.planner.get(metadata.current_agent_session_id, signal))?.plan : undefined;
    const runs = await Promise.all(metadata.run_task_ids.map(async (task_id, index) => {
      const run = await this.dependencies.entry.dependencies.tasks.loadRun(task_id);
      const activity = metadata.manual_draft?.kind === "batch" ? this.#batchActivities.get(task_id) : undefined;
      const rawSummary = !run && !activity && metadata.manual_draft?.kind === "batch" ? await this.dependencies.batches?.load(task_id) : undefined;
      const summary = rawSummary ? batchCreateOutputSchema.parse(rawSummary) : undefined;
      if (summary && summary.batch_id !== task_id) throw Error("task_session_original_batch_mismatch");
      const batchStatus = activity ? activity.phase === "cancelling" ? "running" as const : activity.phase : summary ? summary.counts.cancelled + summary.counts.not_started > 0 ? "cancelled" as const : "completed" as const : undefined;
      return {
        task_id,
        ordinal: index + 1,
        selected: index === metadata.run_task_ids.length - 1,
        status: run?.status === "interrupted" ? "failed" as const : run?.status === "pending" ? "queued" as const : run?.status ?? batchStatus ?? "queued" as const,
        artifact_available: run?.status === "completed",
        updated_at: metadata.updated_at
      };
    }));
    const {
      creation_intent_activation: _activation,
      agent_session_ids: _agents,
      current_agent_session_id: _current,
      current_planning_operation_id: _planning,
      run_task_ids: _runs,
      ...display
    } = metadata;
    const batchRun = metadata.manual_draft?.kind === "batch" ? runs.at(-1) : undefined;
    const active = batchRun?.status === "running" || state?.operations.some(op => ["prepared", "dispatched", "running", "unknown"].includes(op.status));
    const terminal = state?.operations.at(-1)?.status;
    const terminalOutcome = terminal === "succeeded" ? "completed" : terminal === "failed" || terminal === "cancelled" ? terminal : undefined;
    const phase = active ? "running" : metadata.phase === "planning" || metadata.phase === "awaiting_approval" && showPlan ? metadata.phase : state?.session.phase === "completed" || terminalOutcome !== undefined || batchRun && ["completed", "cancelled", "failed"].includes(batchRun.status) ? "idle" : metadata.kind === "agent" ? "conversing" : "draft";
    const activeIntent=await currentCreationIntent(this.dependencies.entry,request.task_session_id),initialization=await this.dependencies.entry.initializations.get(request.task_session_id);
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
    const creation_intent_required=Boolean(analysisAuthority&&intentDigest(metadata.agent_composition??null)!==intentDigest(analysisAuthority.agent_composition??null));
    const intentHead=creation_intent_required?await this.dependencies.entry.journal.readHead(request.task_session_id):undefined;
    const creation_intent_blocked=creation_intent_required&&state&&(requiresOperationReconciliation(state)||requiresContinuationReconciliation(intentHead?.continuation,events))?"reconciliation_required" as const:undefined;
    const originalSelection=analysisAuthority?.resource_selection_intent;
    const expectedStyleBindings=originalSelection?creationStyleBindingsFromIntent(originalSelection):[];
    let initializationReady=expectedStyleBindings.length===0;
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
    const styleObservation=originalSelection?.choices.find(choice=>choice.request.kind==="exact"?choice.request.ref.kind==="style":choice.request.resource_kind==="style")?.observation;
    const styleRef=styleObservation?.selection?.ref??originalSelection?.rendering_fallback;
    const styleProvenance=styleRef&&state?.document.resource_bindings.some(binding=>canonicalJson(binding.ref)===canonicalJson(styleRef))?{ref:styleRef,source:styleObservation?.selection?(styleObservation.selection.from.kind==="exact"?"explicit" as const:"default" as const):"product_fallback" as const,automatic_context_suppressed:styleObservation?.automatic_context_suppressed??false}:undefined;
    const detail = ipc.taskSessionDetailViewSchema.parse({
      ...display,
      creation_readiness,
      creation_intent_required,
      ...(creation_intent_blocked?{creation_intent_blocked}:{}),
      ...(sourceViews?{creation_source_links:sourceViews.links,creation_source_links_truncated:sourceViews.truncated}:{}),
      ...(styleProvenance?{creation_style_provenance:styleProvenance}:{}),
      ...(preview?{creation_preview:preview}:{}),
      ...(state?.parent_allowance?{creation_parent_allowance:state.parent_allowance}:{}),
      ...(originalAnalysis?{creation_analysis:{schema_version:1,modes:originalAnalysis.modes,limits:originalAnalysis.limits}}:{}),
      ...(originalBudget?.cost_policy?{creation_budget:{max_calls:originalBudget.max_calls,cost_policy:originalBudget.cost_policy}}:{}),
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
      ...(conversationPage.next_cursor !== undefined ? {
        conversation_next_cursor: conversationPage.next_cursor
      } : {}),
      runs,
      ...(plan ? {
        plan
      } : {}),
      ...(historical?{creation_history:{schema_version:1,status:historical.status,resume_allowed:false,...(historical.title?{title:historical.title}:{}),...(historical.artifacts?{artifacts:historical.artifacts}:{})}}:{}),
      ...(state ? {
        creation_document: state.document,
        ...(this.dependencies.entry.dependencies.seriesAssessments?{creation_series_assessment:await this.dependencies.entry.dependencies.seriesAssessments.current(request.task_session_id,signal??new AbortController().signal)}:{}),
        ...(!unavailableQuality&&assessments?{creation_assessment:await this.readCurrentOutput(request.task_session_id,state.current_quality?.output.task_id,signal??new AbortController().signal,active=>assessments.current(request.task_session_id,active))}:{}),
        ...(this.dependencies.entry.dependencies.productionView?{creation_production:await this.dependencies.entry.dependencies.productionView.read(request.task_session_id,signal??new AbortController().signal)}:{}),
        creation: projectCreationCurrentWork(state, {
          ...(verifiedQuality?{verified_quality:verifiedQuality}:{}),
          ...(verifiedPhasePreview?{verified_phase_preview:verifiedPhasePreview}:{}),
          ...(request.artifact_preview_cursor ? {artifact_preview_cursor:request.artifact_preview_cursor} : {}),
          ...(request.confirmation_cursor ? {confirmation_cursor:request.confirmation_cursor} : {}),
          ...(request.review_artifact_cursors ? {review_artifact_cursors:request.review_artifact_cursors} : {}),
          ...((await this.dependencies.entry.journal.readHead(request.task_session_id)) ? {
            journal_head: (await this.dependencies.entry.journal.readHead(request.task_session_id))!
          } : {})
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
    const limit = request.page_size ?? 50;
    const items: ipc.TaskSessionSummaryViewV1[] = [];
    let cursor = request.cursor;
    // Page metadata by stable scope/search keys, then filter the same current projection as get().
    do {
      signal?.throwIfAborted();
      const page = await this.dependencies.metadata.list({
        limit: 100,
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
        const detail = await this.get({
          schema_version: 1,
          task_session_id: metadata.task_session_id
        }, signal);
        if (request.phase !== undefined && detail.phase !== request.phase) continue;
        items.push(ipc.taskSessionSummaryViewSchema.parse({
          schema_version: 1,
          task_session_id: detail.task_session_id,
          kind: detail.kind,
          phase: detail.phase,
          revision: detail.revision,
          created_at: detail.created_at,
          updated_at: detail.updated_at,
          display_title: detail.display_title,
          output_policy: detail.output_policy,
          ...(detail.project_id ? {
            project_id: detail.project_id
          } : {}),
          ...(detail.last_outcome ? {
            last_outcome: detail.last_outcome
          } : {}),
          run_count: detail.runs.length,
          ...(detail.runs.at(-1) ? {
            latest_run: detail.runs.at(-1)
          } : {})
        }));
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
        if (current.manual_draft?.kind === "batch" && current.run_task_ids.includes(activity.batch_id)) await this.publish(current.task_session_id, () => this.#batchActivities.get(activity.batch_id) === activity);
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
            if(admission.source.kind!=="stage"||!["succeeded","failed"].includes(recovered.status))continue;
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
        });
      }
      cursor = page.next_cursor;
    } while (cursor);
  }
  async delete(raw: ipc.TaskSessionDeleteRequestV1, signal?:AbortSignal) {
    const ownership=this.dependencies.ownership;
    return ownership?ownership.withSession(raw.task_session_id,new AbortController().signal,ownerSignal=>this.deleteOwned(raw,signal?AbortSignal.any([signal,ownerSignal]):ownerSignal)):this.deleteOwned(raw,signal);
  }
  private async deleteOwned(raw: ipc.TaskSessionDeleteRequestV1, signal?:AbortSignal): Promise<ipc.TaskSessionDeleteResultV1> {
    const request = ipc.taskSessionDeleteRequestSchema.parse(raw);
    const current = await this.required(request.task_session_id);
    if (current.revision !== request.expected_revision) throw conflict();
    const state = await this.dependencies.entry.sessions.get(request.task_session_id);
    if (state?.operations.some(op => ["prepared", "dispatched", "running", "unknown"].includes(op.status))) throw Error("creation_operation_active");
    for (const taskId of current.run_task_ids) {
      signal?.throwIfAborted();
      // Failed predispatch attempts and already removed histories may have no
      // saved run. Remove their session references without deleting partial files.
      if (!(await this.dependencies.entry.dependencies.tasks.loadRun(taskId))) continue;
      await this.dependencies.histories?.delete(taskId, signal ?? new AbortController().signal);
    }
    if (!(await this.dependencies.metadata.remove(current.task_session_id, current.revision))) throw conflict();
    return {
      removed: true,
      task_session_id: current.task_session_id
    };
  }
}
