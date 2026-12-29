import {taskSessionCreationContinueRequestSchema} from "@onepix/contracts";
import {AssetManagementAdmissions,assetManagementSourceTarget} from "../utility/assets/management-admission.js";
import {requireAssetManagementIntent,assetManagementReadScopes} from "../utility/assets/management-authority.js";
import {creationManagementEvidence} from "../utility/resources/resource-management-intent.js";
import {assetWorkspaceCommandSchema,assetWorkspaceAdmissionSchema,type AssetWorkspaceCommandV1,type AssetWorkspaceAdmissionV1} from "@onepix/agent-contracts";
import {creationAssetReferenceKey,MANAGED_ASSET_ROOT_ID,assetRootBindingSchema,assetVersionRefSchema,sameResourceScope,taskOwnershipScope,type AssetVersionRefV1,type ResourceScope} from "@onepix/domain";
import {FileAssetPublicationStore,FileAssetCatalogStore,FileAssetReferenceStore} from "@onepix/persistence";
import {resolveActivatedCreationIntentFromEvents} from "../creation-intent-authority.js";
import { creationModelIdentitySchema } from "../creation-model-identity.js";
import { verifyCreationConversationAction } from "@onepix/agent-execution";
import { createHash, randomBytes } from "node:crypto";
import { classifyCreationSourceBytes, creationSourceAffectedShots, creationSourceRefreshInputSchema, creationSourceRefreshSchema, creationSourceAdoptInputSchema, creationSourceAdmissionSchema, canonicalCreationValue, type CreationStateV2 } from "@onepix/application";
import { currentTaskComposition, taskSessionIdSchema, taskIdSchema, type TaskSessionId, type SessionPermission } from "@onepix/domain";
import { reduceCreationJournal, creationInitializationSchema, creationAdmissionSchema, workspaceCommandSchema, workspaceMutationReceiptSchema, workspacePrefixContains, workspacePathAllows, workspaceGrantPathPolicy, type WorkspacePathPermissionV1, type CreationJournalEventV2, type CreationJournalHeadV2, type CreationInitializationV2, type CreationAdmissionV2, type CreationIntentGrantV2, type WorkspaceOperation, type WorkspaceCommandV1 } from "@onepix/agent-contracts";
import { FileCreationIntentStore, FileCreationModelPinStore, FileCreationSourceAdoptionStore, FileWorkspaceOperationStore, FileSkillEvaluationTrialStore, FileCreationInitializationStore, FileCreationAdmissionStore, FileCreationJournalStore, FileCreationSessionStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FsTaskStore, FsTaskWorkspaceStore, type WorkspaceOwnerV1 } from "@onepix/persistence";
import type { ProjectFileService } from "./project-file-service.js";
import type { WorkspaceHostBinding, WorkspaceHostRequest, NativeWorkspaceHistoryProof,NativeWorkspaceSetupDescriptor,NativeWorkspaceSetupGuard,NativeWorkspaceSetupProof } from "./workspace-host.js";
import type { ManagedAssetStorage } from "../shared/managed-asset-storage.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
type Phase = "execute" | "commit" | "lookup" | "resume-import";
type Action = CreationJournalEventV2 & { payload: Extract<CreationJournalEventV2["payload"], { type: "action.intent" }> };
type AssetAdmissionRequest={session_id:string;action_id:string;preflight_only?:true;command:AssetWorkspaceCommandV1;read_version?:AssetVersionRefV1|undefined};
interface AssetAdmissionMemory {admission:AssetWorkspaceAdmissionV1;head_digest:string;state_digest:string;owner_digest:string;expires_at:number;execution:CreationInitializationV2|CreationAdmissionV2|CreationIntentGrantV2;pin:{key:{task_session_id:TaskSessionId;continuation_id:string;original_owner_digest:string};digest:string}|null;}
/** A planner handoff inherits the entire ledger. Older starts carry only its
 * predecessor ID. The journal visitor has already replayed all transitions and
 * checked the head, so walk the same events without opening the journal again.
 * A later intent grant, a skipped planner or a different policy breaks the chain. */
function matchesWorkspaceTimePolicy(
  start: CreationJournalEventV2,
  events: readonly CreationJournalEventV2[],
  policy: import("@onepix/agent-contracts").CreationExecutionTimePolicy,
) {
  const run = start.payload;
  if (run.type !== "continuation.start") return false;
  const expected = canonicalCreationValue(policy);
  const recorded = events[start.sequence];
  if (!recorded || canonicalCreationValue(recorded) !== canonicalCreationValue(start)) return false;
  const seen = new Set<string>();
  let id = run.continuation_id;
  for (let index = start.sequence; index >= 0; index--) {
    const event = events[index];
    if (!event || event.sequence !== index || event.task_session_id !== start.task_session_id) return false;
    const p = event.payload;
    if (p.type === "control.notice" && p.text.startsWith("Creation intent grant: ")) return false;
    if (p.type !== "continuation.start") continue;
    if (p.continuation_id !== id || seen.has(id) || p.tool_call_limit !== run.tool_call_limit ||
        p.model_call_limit !== run.model_call_limit ||
        (p.active_time_policy && canonicalCreationValue(p.active_time_policy) !== expected)) return false;
    if (!p.quota_from_continuation_id) return !!p.active_time_policy;
    seen.add(id);
    id = p.quota_from_continuation_id;
  }
  return false;
}
/** A v2 grant uses the already charged original dispatch; lookup never renews it. */
export function workspaceActionExpiresAt(original: CreationInitializationV2 | CreationAdmissionV2 | CreationIntentGrantV2, start: CreationJournalEventV2, action: Action, events: readonly CreationJournalEventV2[], head: CreationJournalHeadV2 | undefined, phase: Phase | "resume-adoption", now: number): string {
  const policy = original.local_tool_policy;
  if (policy?.schema_version !== 2) return new Date(Date.parse(start.timestamp) + (policy?.max_time_ms ?? 300000)).toISOString();
  let continuation = head?.continuation;
  if (phase === "lookup") {
    // Reconstruct the original read-only authority; a later continuation cannot renew it.
    const recordedStart = events[start.sequence], recordedAction = events[action.sequence];
    if (!head || events.length > 10000 || !recordedStart || !recordedAction || start.sequence >= action.sequence ||
        canonicalCreationValue(recordedStart) !== canonicalCreationValue(start) || canonicalCreationValue(recordedAction) !== canonicalCreationValue(action)) throw Error("workspace_time_binding_mismatch");
    let reconstructed: CreationJournalHeadV2 | undefined;
    let originalHead: CreationJournalHeadV2 | undefined;
    const ids = new Set<string>(), runs = new Set<string>(), operations = new Set<string>();
    for (const event of events) {
      if (ids.has(event.event_id)) throw Error("workspace_time_binding_mismatch");
      ids.add(event.event_id);
      if (event.payload.type === "continuation.start") {
        if (runs.has(event.payload.continuation_id)) throw Error("workspace_time_binding_mismatch");
        runs.add(event.payload.continuation_id);
      }
      if (event.payload.type === "action.intent") {
        if (operations.has(event.payload.operation_id)) throw Error("workspace_time_binding_mismatch");
        operations.add(event.payload.operation_id);
      }
      reconstructed = reduceCreationJournal(reconstructed, event);
      if (reconstructed.continuation?.continuation_id === action.payload.continuation_id) originalHead = reconstructed;
    }
    if (!reconstructed || canonicalCreationValue(reconstructed) !== canonicalCreationValue(head)) throw Error("workspace_time_binding_mismatch");
    continuation = originalHead?.continuation;
  }
  const time = continuation?.execution_time;
  const reserves = events.filter(event => event.payload.type === "execution.time.reserve" && event.payload.call_event_id === action.event_id);
  const reserve = reserves[0], payload = reserve?.payload;
  const reservations = time?.reservations.filter(item => item.call_event_id === action.event_id) ?? [], reservation = reservations[0];
  if (start.payload.type !== "continuation.start" || start.payload.continuation_id !== action.payload.continuation_id || continuation?.continuation_id !== action.payload.continuation_id ||
      !time || !matchesWorkspaceTimePolicy(start,events,policy.active_time) || canonicalCreationValue(time.policy) !== canonicalCreationValue(policy.active_time) ||
      reserves.length !== 1 || !reserve || payload?.type !== "execution.time.reserve" || payload.kind !== "tool" || payload.continuation_id !== action.payload.continuation_id || payload.conversation_id !== action.payload.conversation_id ||
      reserve.stage !== action.stage || reserve.document_revision !== action.document_revision || reservations.length !== 1 || reservation?.kind !== "tool" ||
      reservation.reserved_at !== reserve.timestamp || reservation.reserved_ms !== payload.reserved_ms || reservation.reserved_ms > policy.active_time.max_dispatch_ms ||
      policy.active_time.max_active_ms!==null&&time.charged_ms > policy.active_time.max_active_ms || time.charged_ms !== time.reservations.reduce((total, item) => total + (item.elapsed_ms ?? item.reserved_ms), 0)) throw Error("workspace_time_binding_mismatch");
  const expires = Date.parse(reserve.timestamp) + reservation.reserved_ms;
  if (phase !== "lookup") {
    if (reservation.elapsed_ms !== undefined || (phase === "resume-import" || phase === "resume-adoption" ? reservation.retained !== true : reservation.retained === true)) throw Error("workspace_time_reservation_unavailable");
    if (!Number.isFinite(now) || now >= expires) throw Error("workspace_time_expired");
  }
  return new Date(expires).toISOString();
}
function continuesOriginalWork(event:CreationJournalEventV2, action:CreationJournalEventV2):boolean {
  if(event.payload.type!=="control.notice" || event.payload.restart_recovery!==true || event.sequence<=action.sequence ||
      event.stage!==action.stage || event.document_revision!==action.document_revision) return false;
  const prefix="Continue creation: ";
  if (!event.payload.text.startsWith(prefix)) return false;
  try {
    const request=taskSessionCreationContinueRequestSchema.parse(JSON.parse(event.payload.text.slice(prefix.length)));
    return request.task_session_id===action.task_session_id && request.document_revision===action.document_revision &&
      event.event_id===`control_${hash(request.operation_id)}` && event.payload.text===prefix+canonicalCreationValue(request);
  } catch { return false; }
}
export function assertWorkspaceJournalAction(request: Pick<WorkspaceHostRequest, "action_id" | "command">, events: readonly CreationJournalEventV2[], state: CreationStateV2, head: CreationJournalHeadV2 | undefined, phase: Phase): Action {
  const action = events.find(event => event.event_id === request.action_id);
  if (action?.payload.type !== "action.intent") throw Error("workspace_action_mismatch");
  const actionPayload = action.payload;
  const decision = events.find(event => event.event_id === actionPayload.decision_event_id);
  const command = workspaceCommandSchema.parse(request.command);
  if (decision?.payload.type !== "model.decision" || decision.payload.decision.type !== "command" ||
      decision.payload.decision.tool.id !== `workspace.${command.operation}` || decision.payload.decision.tool.version !== "1.0.0" ||
      canonicalCreationValue(workspaceCommandSchema.parse(decision.payload.decision.input)) !== canonicalCreationValue(command)) throw Error("workspace_action_mismatch");
  const decisionPayload = decision.payload;
  const start = events.find(event => event.event_id === decisionPayload.request_event_id);
  if (!start) throw Error("workspace_action_mismatch");
  const nested=actionPayload.conversation_id ? verifyCreationConversationAction({action,decision,request:start,events,head,state,phase:phase==="lookup"?"lookup":"dispatch",digest:hash}) : undefined;
  if (phase !== "lookup" && !nested) {
    const active = head?.continuation;
    if (active?.status !== "active" || active.active_action?.event_id !== action.event_id || active.active_action.operation_id !== action.payload.operation_id || active.active_decision?.event_id !== decision.event_id ||
        events.some(event => event.sequence > start.sequence && (event.payload.type === "user.message" || event.payload.type === "control.notice" && !(phase === "resume-import" && continuesOriginalWork(event,action)))) ||
        state.document.revision !== action.document_revision || state.session.current_stage !== action.stage || state.session.phase !== "working") throw Error("workspace_action_stale");
  }
  return action as Action;
}

/** Applied trial instructions narrow ordinary owner authority even without a model claim. */
export function assertSkillTrialWorkspaceSafety(command: WorkspaceCommandV1, scratch: string, protectedPrefixes: readonly string[]): void {
  if (["list", "stat", "search", "read", "import"].includes(command.operation)) return;
  const inside = (path: string) => workspacePrefixContains(scratch, path) && !protectedPrefixes.some(prefix => workspacePrefixContains(prefix,path) || workspacePrefixContains(path,prefix));
  const allowed = command.operation === "mkdir"
    ? (inside(command.path) || scratch.startsWith(`${command.path}/`) && command.path.startsWith("onepix-output/") && !protectedPrefixes.some(prefix => workspacePrefixContains(prefix,command.path) || workspacePrefixContains(command.path,prefix)))
    : command.operation === "write" ? inside(command.path) && command.expected_sha256 === null
    : command.operation === "patch" ? inside(command.path)
    : command.operation === "copy" ? command.source_kind === "file" && inside(command.destination)
    : false;
  if (!allowed) throw Error("skill_trial_workspace_scope_denied");
}

/** Main independently loads original JSON evidence. Utility supplies no grants, actor or native root. */
export class WorkspaceAuthority {
  readonly #sessions: FileCreationSessionStore;
  readonly #metadata: FileTaskSessionStore;
  readonly #initializations: FileCreationInitializationStore;
  readonly #admissions: FileCreationAdmissionStore;
  readonly #journal: FileCreationJournalStore;
  readonly #owners: FileWorkspaceOwnerStore;
  readonly #tasks: FsTaskStore;
  readonly #workspaces: FsTaskWorkspaceStore;
  readonly #opening = new Map<string, Promise<WorkspaceOwnerV1>>();
  readonly #assetAdmissionMemory=new Map<string,AssetAdmissionMemory>();
  constructor(private readonly options: { root: string; tasksRoot: string; files: ProjectFileService; now: () => number; assetStorage?: Pick<ManagedAssetStorage,"binding">; observeOriginalMutations?: (requests:readonly WorkspaceHostRequest[],currentTrash:string|undefined,signal:AbortSignal)=>Promise<readonly NativeWorkspaceHistoryProof[]>; lookupOriginalMutation?: (request: WorkspaceHostRequest, signal: AbortSignal) => Promise<unknown>; readOriginalMutationBinding?: (request: WorkspaceHostRequest, signal: AbortSignal) => Promise<{operation_id:string;binding_sha256:string}>; observeOriginalTrialSetup?:(request:WorkspaceHostRequest,signal:AbortSignal)=>Promise<NativeWorkspaceSetupProof>; readOriginalTrialSetup?:(request:WorkspaceHostRequest,signal:AbortSignal)=>Promise<NativeWorkspaceSetupProof> }) {
    this.#sessions = new FileCreationSessionStore(options.root); this.#metadata = new FileTaskSessionStore(options.root);
    this.#initializations = new FileCreationInitializationStore(options.root); this.#admissions = new FileCreationAdmissionStore(options.root);
    this.#journal = new FileCreationJournalStore(options.root); this.#owners = new FileWorkspaceOwnerStore(options.root);
    this.#tasks = new FsTaskStore(options.tasksRoot); this.#workspaces = new FsTaskWorkspaceStore(options.tasksRoot);
  }
  async #original(id: TaskSessionId) {
    const state = await this.#sessions.get(id), metadata = await this.#metadata.get(id);
    if (!state || !metadata) throw Error("workspace_owner_missing");
    let original: CreationInitializationV2 | CreationAdmissionV2 | undefined = await this.#initializations.get(id);
    let source: "initialization" | "admission" = "initialization";
    if (!original) { source = "admission"; for (const operation of state.operations) { original = await this.#admissions.get(operation.id); if (original) break; } }
    if (!original || original.task_session_id !== id || state.session.scope !== original.scope || state.session.project_id !== original.project_id || metadata.project_id !== original.project_id || state.document.id !== original.document.id) throw Error("workspace_owner_mismatch");
    if (source === "initialization") {
      const { schema_version: _schema, identity_digest, created_at: _created, ...input } = creationInitializationSchema.parse(original);
      if (hash(input) !== identity_digest) throw Error("workspace_original_corrupt");
    } else {
      const { schema_version: _schema, identity_digest, input_digest, admitted_at: _at, intent_journal_revision: _journal, source: origin, ...input } = creationAdmissionSchema.parse(original);
      if (hash(origin.kind === "direct" ? { kind: "direct", ...input } : { ...input, source: origin }) !== identity_digest || hash(input.request) !== input_digest || !metadata.run_task_ids.includes(input.task_id)) throw Error("workspace_original_corrupt");
    }
    return { original, source, state, metadata };
  }
  /** Exact activated execution intent is distinct from the immutable source/root owner. */
  async #journalSnapshot(id:TaskSessionId) {
    const snapshot = await this.#journal.snapshot(id,{maxEvents:10000,error:"workspace_journal_limit"});
    if (snapshot.events.length > 10000) throw Error("workspace_journal_limit");
    return snapshot;
  }
  async #executionOriginal(id:TaskSessionId,action:Action,events:readonly CreationJournalEventV2[],original:CreationInitializationV2|CreationAdmissionV2){
    if(!events.some(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===action.payload.continuation_id))throw Error("workspace_action_mismatch");
    const intent=await resolveActivatedCreationIntentFromEvents({root:this.options.root,journal:this.#journal,initializations:this.#initializations,admissions:this.#admissions},id,events,action.payload.continuation_id);
    return intent?.grant??original;
  }
  async #owner(id: TaskSessionId): Promise<WorkspaceOwnerV1> {
    const pending = this.#opening.get(id); if (pending) return pending;
    const operation = this.#prepareOwner(id); this.#opening.set(id, operation);
    try { return await operation; } finally { if (this.#opening.get(id) === operation) this.#opening.delete(id); }
  }
  async #prepareOwner(id: TaskSessionId, allowCreation = true, requireSource = true): Promise<WorkspaceOwnerV1> {
    const { original, source, metadata } = await this.#original(id);
    const scope = taskOwnershipScope(original);
    let owner = await this.#owners.get(id);
    const root = requireSource || !owner ? await this.options.files.workspaceRoot(scope) : undefined;
    if (!owner) {
      if (!allowCreation) throw Error("workspace_operation_missing");
      const task_id = "task_id" in original ? original.task_id : taskIdSchema.parse(`task_${randomBytes(16).toString("hex").slice(0, 26)}`);
      try {
        owner = await this.#owners.create({ schema_version: 2, session_id: id, original_sha256: original.identity_digest, source, source_operation_id: original.operation_id, task_id,
          root_id: scope.kind === "global" ? "root_global" : `root_${scope.project_id}`, root_identity: root!.root_identity, root_revision: root!.revision, scope,
          created_at: new Date(this.options.now()).toISOString(), writable_prefixes: [], revision: 0, revoked: false });
      } catch (error) { owner = await this.#owners.get(id); if (!owner) throw error; }
    }
    if (owner.original_sha256 !== original.identity_digest || owner.source_operation_id !== original.operation_id || owner.source !== source || canonicalCreationValue(owner.scope) !== canonicalCreationValue(scope) || root && (owner.root_identity !== root.root_identity || owner.root_revision !== root.revision)) throw Error("workspace_owner_mismatch");
    const ownerTaskId = owner.task_id;
    const readWorkspace = () => allowCreation ? this.#workspaces.load(ownerTaskId) : this.#workspaces.loadSnapshot(ownerTaskId);
    const workspace = await readWorkspace();
    if (!workspace) {
      if (!allowCreation) throw Error("workspace_task_missing");
      try { await this.#workspaces.create({ schema_version: 1, task_id: owner.task_id, created_at: owner.created_at, updated_at: owner.created_at, display_title: metadata.display_title, output_policy: source === "initialization" ? scope.kind : metadata.output_policy, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}) }); }
      catch (error) { if (!(await this.#workspaces.load(owner.task_id))) throw error; }
    }
    const savedWorkspace = await readWorkspace();
    if (!savedWorkspace || savedWorkspace.project_id !== original.project_id || !sameResourceScope(taskOwnershipScope(savedWorkspace), scope) ||
        savedWorkspace.output_policy !== (source === "initialization" ? scope.kind : metadata.output_policy) ||
        source === "admission" && (!("task_id" in original) || owner.task_id !== original.task_id)) throw Error("workspace_task_mismatch");
    if (source === "initialization") {
      const expected = { schema_version: 1, kind: "creation-workspace", task_session_id: id, original_sha256: original.identity_digest };
      const task = await this.#tasks.loadMetadata(owner.task_id);
      if (!task && !allowCreation) throw Error("workspace_task_missing");
      if (!task) await this.#tasks.saveMetadata(owner.task_id, { task_id: owner.task_id, created_at: owner.created_at, status: "pending", input: expected });
      const saved = await this.#tasks.loadMetadata(owner.task_id);
      if (!saved || canonicalCreationValue(saved.input) !== canonicalCreationValue(expected)) throw Error("workspace_task_mismatch");
    } else if (!(await this.#tasks.loadRun(owner.task_id))) throw Error("workspace_task_missing");
    return owner;
  }
  async viewGrant(session_id: string) {
    const owner = await this.#prepareOwner(taskSessionIdSchema.parse(session_id),true,false);
    return { schema_version: 1 as const, root_id: owner.root_id, task_id: owner.task_id, output_prefix: `onepix-output/${owner.task_id}`, writable_prefixes: owner.writable_prefixes, revoked: owner.revoked, ...(owner.source_read_revoked === undefined ? {} : {source_read_revoked:owner.source_read_revoked}), ...(owner.path_permissions ? { path_permissions: owner.path_permissions } : {}), revision: owner.revision };
  }
  #pathPolicy(owner: WorkspaceOwnerV1, mode?: SessionPermission) {
    return workspaceGrantPathPolicy({ ...owner, output_prefix: `onepix-output/${owner.task_id}` }, mode);
  }
  /** Read-only original owner snapshot for Skill availability. Every workspace action reauthenticates separately. */
  async skillGrant(session_id: string) {
    const id = taskSessionIdSchema.parse(session_id), owner = await this.#prepareOwner(id,true,false);
    const { original, metadata } = await this.#original(id);
    const output_prefix = `onepix-output/${owner.task_id}`;
    return { schema_version: 1 as const, root_id: owner.root_id, grant_id: `grant_${hash({ id, original: original.identity_digest }).slice(0, 32)}`,
      output_prefix, ...this.#pathPolicy(owner, currentTaskComposition(metadata.agent_composition)?.permission_mode),
      operations: ["list", "stat", "search", "read", ...(original.local_tool_policy?.workspace_mutations ?? []).map(ref => ref.id.slice("workspace.".length))],
      revoked: owner.revoked, revision: owner.revision };
  }
  async describe(session_id: string) {
    const owner = await this.#prepareOwner(taskSessionIdSchema.parse(session_id),true,false);
    if (owner.revoked) throw Error("workspace_not_authorized");
    return { schema_version: 1 as const, root_id: owner.root_id, task_id: owner.task_id, output_prefix: `onepix-output/${owner.task_id}` };
  }
  async authenticate(request: WorkspaceHostRequest, phase: Phase, signal: AbortSignal): Promise<WorkspaceHostBinding> {
    signal.throwIfAborted();
    const id = taskSessionIdSchema.parse(request.session_id), owner = phase === "execute" ? await this.#owner(id) : await this.#prepareOwner(id, false, false);
    const { original, state, metadata } = await this.#original(id);
    const {head, events} = await this.#journalSnapshot(id);
    const action = assertWorkspaceJournalAction(request, events, state, head, phase);
    const execution=await this.#executionOriginal(id,action,events,original);
    const decision = events.find(event => action.payload.type === "action.intent" && event.event_id === action.payload.decision_event_id);
    if (phase === "resume-import") {
      if (decision?.payload.type !== "model.decision" || decision.payload.decision.type !== "command" || decision.payload.decision.tool.id !== "workspace.import") throw Error("workspace_action_mismatch");
      const observation = events.findLast(e => e.payload.type === "action.observation" && e.payload.action_event_id === action.event_id);
      if (observation?.payload.type !== "action.observation" || observation.payload.operation_id !== action.payload.operation_id ||
          observation.payload.status !== "unknown" || observation.sequence <= action.sequence) throw Error("workspace_action_mismatch");
    }
    const requestId=decision?.payload.type === "model.decision" ? decision.payload.request_event_id : undefined;
    const requestEvent = events.find(event => event.event_id === requestId);
    if (requestEvent?.payload.type !== "model.request") throw Error("workspace_action_mismatch");
    if(action.payload.conversation_id){
      const pin=await new FileCreationModelPinStore({root:this.options.root,modelSchema:creationModelIdentitySchema}).get({task_session_id:id,continuation_id:action.payload.continuation_id,original_owner_digest:execution.identity_digest});
      if(!pin||!decision)throw Error("workspace_original_model_pin_missing");
      verifyCreationConversationAction({action,decision,request:requestEvent,events,head,state,phase:phase==="lookup"?"lookup":"dispatch",digest:hash,model_digest:hash(pin.model)});
    }
    const pathPolicy = this.#pathPolicy(owner, currentTaskComposition(metadata.agent_composition)?.permission_mode);
    let trial_setup:NativeWorkspaceSetupDescriptor|undefined,trial_setup_guard:NativeWorkspaceSetupGuard|undefined;
    const trialProofs=requestEvent.payload.applied_resources.filter(page=>page.trial_id!==undefined);
    if(trialProofs.length>1)throw Error("skill_trial_workspace_original_mismatch");
    for (const proof of trialProofs) {
      const trial = await new FileSkillEvaluationTrialStore(this.options.root).read(proof.trial_id!);
      const admission = trial && events.find(event => event.event_id === trial.action_event_id);
      const observation = trial && events.findLast(event => event.payload.type === "action.observation" && event.payload.action_event_id === trial.action_event_id && event.payload.operation_id === trial.action_operation_id);
      if (!trial || trial.task_session_id !== id || trial.original_owner_digest !== execution.identity_digest || trial.continuation_id !== action.payload.continuation_id ||
          trial.document_revision !== action.document_revision || canonicalCreationValue(trial.scope) !== canonicalCreationValue(owner.scope) ||
          canonicalCreationValue(trial.candidate_ref) !== canonicalCreationValue(proof.ref) || trial.page_digest !== proof.page_digest || proof.source.kind !== "skill_file" || proof.source.path !== "SKILL.md" || proof.offset !== 0 ||
          admission?.payload.type !== "action.intent" || admission.payload.operation_id !== trial.action_operation_id || admission.sequence >= requestEvent.sequence ||
          observation?.payload.type !== "action.observation" || observation.payload.status !== "succeeded" || observation.sequence >= requestEvent.sequence || (observation.payload.output as {trial_id?:unknown})?.trial_id !== trial.trial_id ||
          phase !== "lookup" && this.options.now() >= Date.parse(trial.deadline_at)) throw Error("skill_trial_workspace_original_mismatch");
      const command=workspaceCommandSchema.parse(request.command),scratch=`onepix-output/${owner.task_id}/skill-trials/${trial.trial_id}`;
      assertSkillTrialWorkspaceSafety(command,scratch,pathPolicy.protected_prefixes);
      if(events.some(event=>event.payload.type==="continuation.cancel"&&event.payload.continuation_id===trial.continuation_id))throw Error("skill_trial_workspace_original_mismatch");
      if(command.operation==="mkdir"&&command.path===scratch){
        trial_setup={schema_version:1,kind:"trial-directory-setup",owner:{session_id:id,task_id:owner.task_id,action_id:action.event_id,command_sha256:hash(command)},trial_id:trial.trial_id,original_owner_digest:trial.original_owner_digest,trial_action_id:trial.action_event_id,trial_operation_id:trial.action_operation_id,candidate_sha256:hash(proof.ref),page_sha256:proof.page_digest,path:scratch};
      }
      if(command.operation==="write"||command.operation==="patch"||command.operation==="copy"){
        const setup=events.findLast(event=>{
          if(event.payload.type!=="action.intent"||event.payload.continuation_id!==trial.continuation_id||event.sequence<=observation.sequence||event.sequence>=action.sequence)return false;
          const setupIntent=event.payload;
          const decision=events.find(item=>item.event_id===setupIntent.decision_event_id);
          if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="workspace.mkdir")return false;
          const parsed=workspaceCommandSchema.safeParse(decision.payload.decision.input);
          return parsed.success&&parsed.data.operation==="mkdir"&&parsed.data.root_id===command.root_id&&parsed.data.path===scratch;
        });
        const setupObservation=setup&&events.findLast(event=>event.payload.type==="action.observation"&&event.payload.action_event_id===setup.event_id&&setup.payload.type==="action.intent"&&event.payload.operation_id===setup.payload.operation_id);
        if(setup?.payload.type!=="action.intent"||setupObservation?.payload.type!=="action.observation"||setupObservation.payload.status!=="succeeded"||setupObservation.sequence<=setup.sequence||setupObservation.sequence>=action.sequence)throw Error("skill_trial_workspace_setup_missing");
        const setupIntent=setup.payload;
        const setupDecision=events.find(event=>event.event_id===setupIntent.decision_event_id);
        if(setupDecision?.payload.type!=="model.decision"||setupDecision.payload.decision.type!=="command")throw Error("skill_trial_workspace_setup_missing");
        const observedReceipt=workspaceMutationReceiptSchema.safeParse(setupObservation.payload.output);
        if(!observedReceipt.success||observedReceipt.data.status!=="committed")throw Error("skill_trial_workspace_setup_missing");
        const setupRequest={session_id:id,action_id:setup.event_id,command:setupDecision.payload.decision.input};
        // Main-only saved proof during commit; Native owns the current object check in its lease.
        const read=phase==="commit"?this.options.readOriginalTrialSetup:this.options.observeOriginalTrialSetup;
        if(!read)throw Error("skill_trial_workspace_setup_missing");
        const retained=await read(setupRequest,signal),guard=retained.guard;
        const expected={schema_version:1,kind:"trial-directory-setup",owner:{session_id:id,task_id:owner.task_id,action_id:setup.event_id,command_sha256:hash(workspaceCommandSchema.parse(setupRequest.command))},trial_id:trial.trial_id,original_owner_digest:trial.original_owner_digest,trial_action_id:trial.action_event_id,trial_operation_id:trial.action_operation_id,candidate_sha256:hash(proof.ref),page_sha256:proof.page_digest,path:scratch};
        if(retained.kind!=="historical-directory-setup-proof"||canonicalCreationValue(retained.receipt)!==canonicalCreationValue(observedReceipt.data)||hash(guard.setup)!==hash(expected)||guard.witness.path!==scratch||guard.witness.root_identity!==owner.root_identity)throw Error("skill_trial_workspace_setup_mismatch");
        trial_setup_guard=guard;
      }
      if(hash(await new FileSkillEvaluationTrialStore(this.options.root).read(proof.trial_id!))!==hash(trial))throw Error("skill_trial_workspace_original_mismatch");
    }
    const start = events.find(event => event.payload.type === "continuation.start" && event.payload.continuation_id === action.payload.continuation_id);
    if (start?.payload.type !== "continuation.start") throw Error("workspace_action_mismatch");
    const finiteLimits = [start.payload.tool_call_limit,execution.local_tool_policy?execution.local_tool_policy.max_tool_calls:8].filter((limit):limit is number=>typeof limit === "number");
    const maxOperations = finiteLimits.length?Math.min(...finiteLimits):null;
    const calls = events.filter(event => event.payload.type === "action.intent" && event.payload.continuation_id === action.payload.continuation_id && event.sequence <= action.sequence).length;
    if (owner.revoked || phase !== "lookup" && maxOperations!==null&&calls > maxOperations) throw Error("workspace_not_authorized");
    const latest = await this.#journal.readHead(id);
    if ((phase !== "lookup" || trialProofs.length>0) && latest?.revision !== head?.revision) throw Error("workspace_action_stale");
    signal.throwIfAborted();
    const operations: WorkspaceOperation[] = ["list", "stat", "search", "read", ...(execution.local_tool_policy?.workspace_mutations ?? []).map(ref => ref.id.slice("workspace.".length) as WorkspaceOperation)];
    // A permission change only updates the owner file. An unchanged journal
    // cannot authorize a commit after a user has changed a path grant.
    if(trialProofs.length){
      const current=await this.#original(id), currentOwner=await this.#owners.get(id);
      if(!currentOwner||hash(currentOwner)!==hash(owner)||hash(current.state)!==hash(state))throw Error("skill_trial_workspace_original_mismatch");
    } else if(phase!=="lookup"){
      const currentOwner=await this.#owners.get(id);
      if(!currentOwner || hash(currentOwner)!==hash(owner))throw Error("workspace_not_authorized");
    }
    signal.throwIfAborted();
    return { ...(trial_setup?{trial_setup}:{}),...(trial_setup_guard?{trial_setup_guard}:{}),scope: owner.scope, lease_id: owner.scope.kind === "project" ? owner.scope.project_id : "project_00000000000000000000000000",
      operation_id: hash({ task_session_id: id, operation_id: action.payload.operation_id }),
      grant: { schema_version: 1, grant_id: `grant_${hash({ id, original: original.identity_digest }).slice(0, 32)}`, root_id: owner.root_id,
        root_identity: owner.root_identity, root_revision: owner.root_revision, task_id: owner.task_id, session_id: id,
        ...pathPolicy,
        operations, expires_at: workspaceActionExpiresAt(execution, start, action, events, head, phase, this.options.now()),
        revision: owner.revision, max_operations: maxOperations===null?1000:Math.max(1, maxOperations), max_bytes: 1073741824 } };
  }
  /** Publication callbacks must not reenter the task mutation lock held by ArtifactStore. */
  async #sourceOwner(id:TaskSessionId,requireCurrentRoot=true) {
    const {original,source,metadata}=await this.#original(id),owner=await this.#owners.get(id);
    const scope=taskOwnershipScope(original);
    if(!owner||owner.original_sha256!==original.identity_digest||owner.source_operation_id!==original.operation_id||owner.source!==source||canonicalCreationValue(owner.scope)!==canonicalCreationValue(scope))throw Error("workspace_owner_mismatch");
    const workspace=await this.#workspaces.loadSnapshot(owner.task_id);
    if(!workspace||workspace.project_id!==original.project_id||!sameResourceScope(taskOwnershipScope(workspace),scope)||
      workspace.output_policy!==(source==="initialization"?scope.kind:metadata.output_policy)||
      source==="admission"&&(!("task_id"in original)||owner.task_id!==original.task_id))throw Error("workspace_owner_mismatch");
    if(requireCurrentRoot){const root=await this.options.files.workspaceRoot(scope);if(owner.root_identity!==root.root_identity||owner.root_revision!==root.revision)throw Error("workspace_owner_mismatch");}
    return owner;
  }
  async #managedAssetBinding(scope: ResourceScope, signal: AbortSignal) {
    if (!this.options.assetStorage) throw Error("asset_storage_unavailable");
    const binding = assetRootBindingSchema.parse(await this.options.assetStorage.binding(scope, signal));
    if (!sameResourceScope(binding.scope, scope)) throw Error("asset_source_scope_denied");
    if (binding.root_id !== MANAGED_ASSET_ROOT_ID || binding.revision !== 0) throw Error("asset_root_unbound");
    return binding;
  }

  async #managedAssetSource(version: AssetVersionRefV1, signal: AbortSignal, scopes: readonly ResourceScope[]) {
    if (!scopes.some(scope => sameResourceScope(scope, version.scope))) {
      // A reference to a foreign project is pinned to the user's choice.
      // Revalidate it even when reusing the action admission from memory.
      const catalog = await new FileAssetCatalogStore(this.options.root).list(version.scope);
      const references = new FileAssetReferenceStore(this.options.root);
      const key = creationAssetReferenceKey(version);
      if (!catalog.entries.some(row => row.selected && creationAssetReferenceKey(row.version) === key) ||
          await references.isDeleted(version) || (await references.lifecycle(version)).archived) throw Error("asset_source_scope_denied");
    }
    await new FileAssetPublicationStore(this.options.root).findPublication(version);
    return this.#managedAssetBinding(version.scope, signal);
  }

  /** Directory admission never gains an ordinary workspace file grant. */
  async assetDirectoryAdmission(request:{session_id:string;read_version?:AssetVersionRefV1|undefined},signal:AbortSignal){
    // Catalog metadata is independent of the original filesystem mount. A stale
    // root cannot authorize media reads, and must not block unrelated dialogue.
    signal.throwIfAborted();const id=taskSessionIdSchema.parse(request.session_id),owner=await this.#sourceOwner(id,false),{original,state}=await this.#original(id),{head,events}=await this.#journalSnapshot(id);
    if(owner.revoked||owner.source_read_revoked)throw Error("asset_source_scope_denied");
    const activated=head?.continuation?await resolveActivatedCreationIntentFromEvents({root:this.options.root,journal:this.#journal,initializations:this.#initializations,admissions:this.#admissions},id,events,head.continuation.continuation_id):undefined;
    const scopes = assetManagementReadScopes(owner.scope, (activated?.grant ?? original).local_tool_policy);
    let sourceRoot: import("@onepix/domain").AssetPublicationV1["root_binding"] | undefined;
    let sourceRootUnavailable = false;
    if (request.read_version) {
      const ref = assetVersionRefSchema.parse(request.read_version);
      if (!scopes.some(scope => sameResourceScope(scope, ref.scope))) throw Error("asset_source_scope_denied");
      try {
        sourceRoot = await this.#managedAssetSource(ref, signal, scopes);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Error) || error.message !== "asset_root_unbound") throw error;
        sourceRootUnavailable = true;
      }
    }
    const current=await this.#sourceOwner(id,false),latest=await this.#journal.readHead(id),work=await this.#sessions.get(id);signal.throwIfAborted();
    if(hash(current)!==hash(owner)||latest?.revision!==head?.revision||work?.revision!==state.revision)throw Error("asset_authority_changed");
    return{task_session_id:id,source_scopes:scopes,authority_digest:hash({owner,execution:(activated?.grant??original).identity_digest,head_revision:head?.revision,state_revision:state.revision}),...(sourceRoot?{source_root:sourceRoot}:sourceRootUnavailable?{source_root_unavailable:true as const}:{})};
  }
  /** Reuse only immutable derivations from a fully verified identical head.
   * readHead still verifies the complete history at the final live boundary. */
  async #rememberedAssetAdmission(key:string,request:AssetAdmissionRequest,owner:WorkspaceOwnerV1,original:CreationInitializationV2|CreationAdmissionV2,state:CreationStateV2,signal:AbortSignal){
    const prior=this.#assetAdmissionMemory.get(key);if(!prior)return undefined;
    const changed=()=>{this.#assetAdmissionMemory.delete(key);return undefined;};
    if(hash(owner)!==prior.owner_digest||hash(state)!==prior.state_digest)return changed();
    const live=()=>{signal.throwIfAborted();if(this.options.now()>=prior.expires_at)throw Error("workspace_time_expired");};live();
    const execution="original_owner"in prior.execution?await new FileCreationIntentStore(this.options.root).get(prior.execution.operation_id):original;
    if(!execution||hash(execution)!==hash(prior.execution))return changed();
    if(prior.pin){const pin=await new FileCreationModelPinStore({root:this.options.root,modelSchema:creationModelIdentitySchema}).get(prior.pin.key);if(!pin||hash(pin)!==prior.pin.digest)return changed();}
    const target=await this.#managedAssetBinding(prior.admission.target_scope,signal);
    if(hash(target)!==hash(prior.admission.target_root))return changed();
    const version="version"in request.command?request.command.version:request.read_version;
    if (version && hash(await this.#managedAssetSource(version, signal, prior.admission.source_scopes)) !== hash(prior.admission.source_root)) return changed();
    const current=await this.#sourceOwner(taskSessionIdSchema.parse(request.session_id),false),work=await this.#sessions.get(request.session_id);
    if(hash(current)!==prior.owner_digest||!work||hash(work)!==prior.state_digest)return changed();
    // This is the normal, fully validating history read, never an unchecked pointer.
    const head=await this.#journal.readHead(request.session_id);if(!head||hash(head)!==prior.head_digest)return changed();
    live();return assetWorkspaceAdmissionSchema.parse(prior.admission);
  }
  /** An asset action derives both scopes from the original work and original journal decision. */
  async assetAdmission(request:AssetAdmissionRequest,signal:AbortSignal){
    signal.throwIfAborted();if(request.preflight_only&&request.command.operation!=="adopt")throw Error("asset_preflight_operation_denied");const command=assetWorkspaceCommandSchema.parse(request.command),id=taskSessionIdSchema.parse(request.session_id),owner=await this.#sourceOwner(id,false);
    const {original,state}=await this.#original(id);
    if(owner.revoked||owner.source_read_revoked)throw Error("asset_scope_denied");
    const memoryKey=hash({session_id:id,action_id:request.action_id,command,read_version:request.read_version??null});
    if(!request.preflight_only){const remembered=await this.#rememberedAssetAdmission(memoryKey,request,owner,original,state,signal);if(remembered)return remembered;}
    const {head,events}=await this.#journalSnapshot(id);
    if(!head)throw Error("asset_action_stale");
    if(owner.revoked||owner.source_read_revoked)throw Error("asset_scope_denied");
    const action=events.find(event=>event.event_id===request.action_id);if(action?.payload.type!=="action.intent")throw Error("asset_action_mismatch");
    const payload=action.payload,decision=events.find(event=>event.event_id===payload.decision_event_id);
    if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!==`assets.${command.operation}`||decision.payload.decision.tool.version!=="1.0.0"||hash(assetWorkspaceCommandSchema.parse(decision.payload.decision.input))!==hash(command))throw Error("asset_action_mismatch");
    const modelRequest=events.find(event=>event.event_id===(decision.payload as Extract<typeof decision.payload,{type:"model.decision"}>).request_event_id),start=events.find(event=>event.payload.type==="continuation.start"&&event.payload.continuation_id===payload.continuation_id);
    if(!start||start.payload.type!=="continuation.start"||modelRequest?.payload.type!=="model.request")throw Error("asset_action_stale");
    const execution=await this.#executionOriginal(id,action as Action,events,original),policy=execution.local_tool_policy;if(command.operation!=="query"&&command.operation!=="impact"&&!policy?.asset_mutations?.some(ref=>ref.id===`assets.${command.operation}`))throw Error("asset_scope_denied");
    let pinProof:AssetAdmissionMemory["pin"]=null;
    if(payload.conversation_id){
      const key={task_session_id:id,continuation_id:payload.continuation_id,original_owner_digest:execution.identity_digest},pin=await new FileCreationModelPinStore({root:this.options.root,modelSchema:creationModelIdentitySchema}).get(key);
      if(!pin)throw Error("workspace_original_model_pin_missing");
      verifyCreationConversationAction({action,decision,request:modelRequest,events,head,state,phase:"dispatch",digest:hash,model_digest:hash(pin.model)});
      pinProof={key,digest:hash(pin)};
    }else if(head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||head.continuation.active_decision?.event_id!==decision.event_id||state.session.phase!=="working"||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage||events.some(event=>(event.payload.type==="user.message"||event.payload.type==="control.notice")&&event.sequence>modelRequest.sequence))throw Error("asset_action_stale");
    const originalDeadline=workspaceActionExpiresAt(execution,start,action as Action,events,head,request.preflight_only?"lookup":"execute",this.options.now());
    if(!request.preflight_only&&this.options.now()>=Date.parse(originalDeadline)||policy?.max_tool_calls!==null&&policy?.max_tool_calls!==undefined&&events.filter(event=>event.payload.type==="action.intent"&&event.payload.continuation_id===payload.continuation_id).length>policy.max_tool_calls)throw Error("asset_action_stale");
    const scopes = assetManagementReadScopes(owner.scope, policy);
    // A manual reference allows reading/adopting one immutable version, never
    // enumerating its project, exporting it, or performing library management.
    const references = command.operation === "query" || command.operation === "adopt"
      ? policy?.asset_access?.references : undefined;
    if (command.operation === "promote" && (owner.scope.kind !== "project" || !policy?.asset_publication?.write_global)) throw Error("asset_global_promotion_denied");
    if ((command.operation === "import" || command.operation === "register") && owner.scope.kind === "global" && !policy?.asset_publication?.write_global) throw Error("asset_global_publication_denied");
    const modifiesSource = command.operation === "edit" || command.operation === "archive" || command.operation === "restore";
    const targetScope = command.operation === "promote" ? { kind: "global" } as const : modifiesSource ? command.version.scope : owner.scope;
    const targetRoot = await this.#managedAssetBinding(targetScope, signal);
    let sourceRoot:typeof targetRoot|undefined;
    const version="version"in command?command.version:request.read_version;
    if(version){
      const ref = assetVersionRefSchema.parse(version);
      if (!scopes.some(scope => sameResourceScope(scope, ref.scope)) &&
          !references?.some(value => creationAssetReferenceKey(value) === creationAssetReferenceKey(ref))) throw Error("asset_source_scope_denied");
      if("version"in command&&request.read_version&&hash(request.read_version)!==hash(command.version))throw Error("asset_action_mismatch");
      if (modifiesSource && !sameResourceScope(owner.scope, ref.scope) && ref.scope.kind !== "global") throw Error("asset_target_scope_denied");
      sourceRoot = await this.#managedAssetSource(ref, signal, scopes);
    }
    if (modifiesSource || command.operation === "copy" || command.operation === "import" || command.operation === "promote") {
      const evidence=creationManagementEvidence(id,owner.scope,events,modelRequest.sequence),publications=new FileAssetPublicationStore(this.options.root),admissions=new AssetManagementAdmissions(publications),catalog=new FileAssetCatalogStore(this.options.root),references=new FileAssetReferenceStore(this.options.root);
      const prior=evidence?await admissions.read({execution:{task_session_id:id,action},evidence,command,target_scope:targetScope}):undefined;
      const sourceTarget=await assetManagementSourceTarget(command,assetManagementReadScopes(owner.scope,policy),prior,{list:scope=>catalog.list(scope),archived:async version=>(await references.lifecycle(version)).archived});
      requireAssetManagementIntent({task_session_id:id,access:{actor:"agent",task_scope:owner.scope,allow_global:true},...(evidence?{management_evidence:evidence}:{})},command,policy,sourceTarget);
    }
    const latest=await this.#journal.readHead(id),current=await this.#sourceOwner(id,false),work=await this.#sessions.get(id);
    signal.throwIfAborted();if(hash(current)!==hash(owner)||latest?.revision!==head.revision||work?.revision!==state.revision)throw Error("asset_authority_changed");
    const admission=assetWorkspaceAdmissionSchema.parse({schema_version:1,...(request.preflight_only?{preflight_only:true}:{}),task_session_id:id,task_id:owner.task_id,action_id:action.event_id,action_digest:hash(action),request_digest:hash(command),work:{id:state.document.id,revision:state.document.revision,digest:hash(state.document)},target_scope:targetScope,target_root:targetRoot,source_scopes:scopes,...(command.operation === "query" && references?.length ? {source_versions:references} : {}),...(sourceRoot?{source_root:sourceRoot}:{}),owner_digest:owner.original_sha256,grant_revision:owner.revision});
    if(!request.preflight_only){if(this.#assetAdmissionMemory.size>=32)this.#assetAdmissionMemory.clear();this.#assetAdmissionMemory.set(memoryKey,{admission:structuredClone(admission),head_digest:hash(head),state_digest:hash(state),owner_digest:hash(owner),expires_at:Date.parse(originalDeadline),execution:structuredClone(execution),pin:pinProof});}
    return admission;
  }
  /** A new keyed adoption action may inspect only the historical import's exact locator. */
  async sourceAdmission(request:{session_id:string;action_id:string;import_operation_id:string},signal:AbortSignal){
    signal.throwIfAborted();
    const id=taskSessionIdSchema.parse(request.session_id),owner=await this.#sourceOwner(id);
    const {original,state}=await this.#original(id),{head,events}=await this.#journalSnapshot(id);
    if(owner.revoked||!original.local_tool_policy?.source_mutations?.some(v=>v.id==="creation.source.adopt"))throw Error("source_adoption_not_authorized");
    const action=events.find(e=>e.event_id===request.action_id);
    if(action?.payload.type!=="action.intent")throw Error("source_adoption_action_mismatch");
    const actionPayload=action.payload,decision=events.find(e=>e.event_id===actionPayload.decision_event_id);
    const input=creationSourceAdoptInputSchema.parse({schema_version:1,import_operation_id:request.import_operation_id});
    if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.adopt"||decision.payload.decision.tool.version!=="1.0.0"||hash(decision.payload.decision.input)!==hash(input))throw Error("source_adoption_action_mismatch");
    const decisionPayload=decision.payload,start=events.find(e=>e.payload.type==="continuation.start"&&e.payload.continuation_id===actionPayload.continuation_id),modelRequest=events.find(e=>e.event_id===decisionPayload.request_event_id);
    const observation = events.findLast(event => event.payload.type === "action.observation" && event.payload.action_event_id === action.event_id);
    let pending: Awaited<ReturnType<FileCreationSourceAdoptionStore["get"]>>;
    if (observation?.payload.type === "action.observation" && observation.payload.status === "unknown" &&
        observation.payload.operation_id === actionPayload.operation_id && observation.sequence > action.sequence) {
      const adoptionId = `adoption_${hash({import_operation_id: input.import_operation_id, work_id: state.document.id, task_session_id: id}).slice(0,26)}`;
      pending = await new FileCreationSourceAdoptionStore(this.options.root).get(adoptionId, signal);
      if (!pending || pending.receipt || pending.source.action_digest !== hash(action)) throw Error("source_adoption_original_conflict");
    }
    const phase = pending ? "resume-adoption" : "execute";
    if(!start||!modelRequest||head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||head.continuation.active_decision?.event_id!==decision.event_id||state.session.phase!=="working"||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage||events.some(e=>e.sequence>modelRequest.sequence && (e.payload.type==="user.message" || e.payload.type==="control.notice" && !(pending && continuesOriginalWork(e,action)))))throw Error("source_adoption_action_stale");
    const execution=await this.#executionOriginal(id,action as Action,events,original);
    if(start.payload.type!=="continuation.start")throw Error("source_adoption_action_mismatch");
    if(this.options.now()>=Date.parse(workspaceActionExpiresAt(execution,start,action as Action,events,head,phase,this.options.now())))throw Error("source_adoption_action_stale");
    if(original.local_tool_policy.max_tool_calls!==null&&events.filter(e=>e.payload.type==="action.intent"&&e.payload.continuation_id===actionPayload.continuation_id).length>original.local_tool_policy.max_tool_calls)throw Error("workspace_not_authorized");
    const imports=new FileWorkspaceOperationStore(this.options.root),operation=await imports.get(input.import_operation_id),receipt=await imports.getImport(input.import_operation_id);
    const importAction=events.find(e=>e.event_id===operation?.action_id),importDecision=importAction?.payload.type==="action.intent"?events.find(e=>e.event_id===(importAction.payload as typeof actionPayload).decision_event_id):undefined;
    if(!operation||!receipt||receipt.status!=="committed"||!receipt.resource||operation.session_id!==id||operation.task_id!==owner.task_id||operation.root_id!==owner.root_id||operation.root_identity!==owner.root_identity||operation.root_revision!==owner.root_revision||receipt.binding_sha256!==operation.binding_sha256||receipt.resource.task_id!==owner.task_id||receipt.sha256!==receipt.resource.digest||importAction?.payload.type!=="action.intent"||operation.operation_id!==hash({task_session_id:id,operation_id:importAction.payload.operation_id})||importDecision?.payload.type!=="model.decision"||importDecision.payload.decision.type!=="command"||importDecision.payload.decision.tool.id!=="workspace.import"||importDecision.payload.decision.tool.version!=="1.0.0")throw Error("source_adoption_import_mismatch");
    const command=workspaceCommandSchema.parse(importDecision.payload.decision.input);
    if(command.operation!=="import"||command.root_id!==owner.root_id||hash(command)!==operation.command_sha256||command.expected_sha256!==receipt.resource.digest)throw Error("source_adoption_import_mismatch");
    if(!workspacePathAllows(this.#pathPolicy(owner), command.path, "read"))throw Error("source_adoption_not_authorized");
    const stat=await this.options.files.sourceStatus({scope:owner.scope,relative_path:command.path,signal});
    if(stat.status!=="present"||stat.sha256!==receipt.sha256||stat.byte_count!==receipt.byte_count)throw Error("source_adoption_source_changed");
    const current=await this.#sourceOwner(id),latest=await this.#journal.readHead(id),currentWork=await this.#sessions.get(id);
    signal.throwIfAborted();
    if(hash(current)!==hash(owner)||latest?.revision!==head.revision||currentWork?.revision!==state.revision)throw Error("source_adoption_authority_changed");
    if(this.options.now()>=Date.parse(workspaceActionExpiresAt(execution,start,action as Action,events,head,phase,this.options.now())))throw Error("source_adoption_action_stale");
    const proof = creationSourceAdmissionSchema.parse({schema_version:1,task_session_id:id,work_id:state.document.id,scope:owner.scope,task_id:owner.task_id,original_owner_digest:owner.original_sha256,action_id:action.event_id,action_digest:hash(action),request_digest:hash(input),grant_revision:owner.revision,import_operation_id:operation.operation_id,import_action_id:operation.action_id,import_command_digest:operation.command_sha256,import_binding_digest:operation.binding_sha256,root_id:owner.root_id,root_identity:owner.root_identity,root_revision:owner.root_revision,relative_path:command.path,resource:receipt.resource,byte_count:receipt.byte_count,source_identity:stat.identity});
    if (pending && hash(proof) !== hash(pending.source)) throw Error("source_adoption_authority_changed");
    return proof;
  }
  /** A new current action inspects only the exact original source; no imported snapshot is replaced. */
  async sourceRefresh(request:{session_id:string;action_id:string;adoption_id:string;expected_revision:number},signal:AbortSignal){
    signal.throwIfAborted();
    const id=taskSessionIdSchema.parse(request.session_id),owner=await this.#prepareOwner(id,false,false),{original,state}=await this.#original(id),{head,events}=await this.#journalSnapshot(id);
    if(owner.revoked||!original.local_tool_policy?.source_mutations?.some(v=>v.id==="creation.source.refresh"))throw Error("source_refresh_not_authorized");
    const input=creationSourceRefreshInputSchema.parse({schema_version:1,adoption_id:request.adoption_id,expected_revision:request.expected_revision});
    const action=events.find(e=>e.event_id===request.action_id);
    if(action?.payload.type!=="action.intent")throw Error("source_refresh_action_mismatch");
    const actionPayload=action.payload,decision=events.find(e=>e.event_id===actionPayload.decision_event_id);
    if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.refresh"||decision.payload.decision.tool.version!=="1.0.0"||hash(decision.payload.decision.input)!==hash(input))throw Error("source_refresh_action_mismatch");
    const decisionPayload=decision.payload,start=events.find(e=>e.payload.type==="continuation.start"&&e.payload.continuation_id===actionPayload.continuation_id),modelRequest=events.find(e=>e.event_id===decisionPayload.request_event_id);
    if(!start||!modelRequest||head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||head.continuation.active_decision?.event_id!==decision.event_id||state.session.phase!=="working"||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage||events.some(e=>(e.payload.type==="user.message"||e.payload.type==="control.notice")&&e.sequence>modelRequest.sequence)||original.local_tool_policy.max_tool_calls!==null&&events.filter(e=>e.payload.type==="action.intent"&&e.payload.continuation_id===actionPayload.continuation_id).length>original.local_tool_policy.max_tool_calls)throw Error("source_refresh_action_stale");
    const execution=await this.#executionOriginal(id,action as Action,events,original);
    if(start.payload.type!=="continuation.start")throw Error("source_refresh_action_mismatch");
    if(this.options.now()>=Date.parse(workspaceActionExpiresAt(execution,start,action as Action,events,head,"execute",this.options.now())))throw Error("source_refresh_action_stale");
    const saved=await new FileCreationSourceAdoptionStore(this.options.root).get(input.adoption_id,signal),source=saved?.source;
    if(!saved?.receipt||!source||source.task_session_id!==id||source.task_id!==owner.task_id||source.work_id!==state.document.id||source.original_owner_digest!==owner.original_sha256||hash(source.scope)!==hash(owner.scope)||(saved.refresh_head?.revision??saved.refresh_history?.length??0)!==input.expected_revision)throw Error("source_refresh_original_mismatch");
    const imports=new FileWorkspaceOperationStore(this.options.root),operation=await imports.get(source.import_operation_id),imported=await imports.getImport(source.import_operation_id),importAction=events.find(e=>e.event_id===source.import_action_id);
    const importDecision=importAction?.payload.type==="action.intent"?events.find(e=>e.event_id===(importAction.payload as typeof actionPayload).decision_event_id):undefined;
    if(!operation||!imported?.resource||imported.status!=="committed"||operation.action_id!==source.import_action_id||operation.session_id!==id||operation.task_id!==source.task_id||operation.root_id!==source.root_id||operation.root_identity!==source.root_identity||operation.root_revision!==source.root_revision||operation.command_sha256!==source.import_command_digest||operation.binding_sha256!==source.import_binding_digest||imported.binding_sha256!==operation.binding_sha256||hash(imported.resource)!==hash(source.resource)||imported.sha256!==source.resource.digest||imported.byte_count!==source.byte_count||importAction?.payload.type!=="action.intent"||hash({task_session_id:id,operation_id:importAction.payload.operation_id})!==source.import_operation_id||importDecision?.payload.type!=="model.decision"||importDecision.payload.decision.type!=="command"||importDecision.payload.decision.tool.id!=="workspace.import")throw Error("source_refresh_import_mismatch");
    const importedCommand=workspaceCommandSchema.parse(importDecision.payload.decision.input);
    if(importedCommand.operation!=="import"||importedCommand.path!==source.relative_path||importedCommand.root_id!==source.root_id||importedCommand.expected_sha256!==source.resource.digest||hash(importedCommand)!==source.import_command_digest)throw Error("source_refresh_import_mismatch");
    let path=source.relative_path,status:"unchanged"|"changed"|"missing"|"unresolved"|"permission-revoked"="unresolved",sha256:string|undefined,identity:unknown;
    const transitions:unknown[]=[];let trash:string|undefined;const historyRequests:WorkspaceHostRequest[]=[];const historyReceipts:unknown[]=[];
    if(owner.root_id===source.root_id&&owner.root_identity===source.root_identity&&owner.root_revision===source.root_revision){
      try {
        // Resolve only retained host evidence before consulting the external source root.
        for(const event of events){
          if(event.sequence<=importAction.sequence||event.sequence>=action.sequence||event.payload.type!=="action.intent")continue;
          const eventPayload=event.payload,decision=events.find(e=>e.event_id===eventPayload.decision_event_id);
          if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!["workspace.move","workspace.trash","workspace.restore"].includes(decision.payload.decision.tool.id))continue;
          const command=workspaceCommandSchema.parse(decision.payload.decision.input);
          if(!["move","trash","restore"].includes(command.operation)||command.root_id!==source.root_id||command.path!==path)continue;
          if(command.operation!=="move"&&command.operation!=="trash"&&command.operation!=="restore")continue;
          if(command.source_kind!=="file"||command.expected_sha256!==source.resource.digest||command.operation==="restore"&&command.trash_operation_id!==trash||command.operation!=="restore"&&trash)throw Error("source_refresh_transition_unresolved");
          const observations=events.filter(e=>e.payload.type==="action.observation"&&e.payload.action_event_id===event.event_id&&e.payload.operation_id===eventPayload.operation_id&&e.sequence>event.sequence&&e.sequence<action.sequence);
          const observation=observations[0];
          if(observations.length!==1||observation?.payload.type!=="action.observation"||observation.payload.status!=="succeeded")throw Error("source_refresh_original_observation_missing");
          const receipt=workspaceMutationReceiptSchema.parse(observation.payload.output),binding=await imports.get(receipt.operation_id);
          if(receipt.operation_id!==hash({task_session_id:id,operation_id:eventPayload.operation_id})||!binding||binding.action_id!==event.event_id||binding.command_sha256!==hash(command)||binding.binding_sha256!==receipt.binding_sha256)throw Error("source_refresh_original_observation_mismatch");
          if(receipt.status==="conflict"||receipt.status==="denied")continue;
          if(receipt.status!=="committed"||receipt.sha256!==source.resource.digest||receipt.byte_count!==source.byte_count||receipt.operation_id!==hash({task_session_id:id,operation_id:eventPayload.operation_id})||!binding||binding.action_id!==event.event_id||binding.session_id!==id||binding.task_id!==source.task_id||binding.root_id!==source.root_id||binding.root_identity!==source.root_identity||binding.root_revision!==source.root_revision||binding.command_sha256!==hash(command)||binding.binding_sha256!==receipt.binding_sha256||transitions.length>=32)throw Error("source_refresh_transition_unresolved");
          historyRequests.push({session_id:id,action_id:event.event_id,command});historyReceipts.push(receipt);
          const next=command.operation==="move"?command.destination:path;
          transitions.push({operation:command.operation,operation_id:receipt.operation_id,binding_digest:receipt.binding_sha256,command_digest:hash(command),from:path,to:next,receipt_digest:hash(receipt)});path=next;
          trash=command.operation==="trash"?receipt.operation_id:undefined;
        }
        if(!workspacePathAllows(this.#pathPolicy(owner), path, "read"))status="permission-revoked";
        else {
        const root=await this.options.files.workspaceRoot(owner.scope);
        if(root.root_identity!==source.root_identity||root.revision!==source.root_revision)throw Error("source_refresh_root_changed");
        if(historyRequests.length){
          const sourceIdentity=source.source_identity;
          if(!this.options.observeOriginalMutations||sourceIdentity?.kind!=="native-file-id")throw Error("source_refresh_history_unavailable");
          const proofs=await this.options.observeOriginalMutations(historyRequests,trash,signal);
          if(proofs.length!==historyRequests.length)throw Error("source_refresh_history_mismatch");
          let object=sourceIdentity.identity;
          for(let index=0;index<proofs.length;index++){
            const proof=proofs[index]!;
            if(proof.source_identity!==object||proof.target_identity!==object||hash(proof.receipt)!==hash(historyReceipts[index])||proof.current_trash!==(proof.operation_id===trash))throw Error("source_refresh_history_mismatch");
            object=proof.target_identity;
          }
        }
        if(trash)status="missing";
        else {const observed=await this.options.files.sourceStatus({scope:owner.scope,relative_path:path,signal});status=observed.status==="missing"?"missing":"unresolved";
          if(observed.status==="present"){sha256=observed.sha256;identity=observed.identity;status=classifyCreationSourceBytes({identity:source.source_identity,digest:source.resource.digest,byte_count:source.byte_count},{identity:observed.identity,digest:sha256,byte_count:observed.byte_count});}}
        }
      }catch(error){signal.throwIfAborted();status="unresolved";transitions.length=0;path=source.relative_path;}
    }
    const current=await this.#owners.get(id),latest=await this.#journal.readHead(id),work=await this.#sessions.get(id);
    if(hash(current)!==hash(owner)||latest?.revision!==head.revision||work?.revision!==state.revision)throw Error("source_refresh_authority_changed");
    if(this.options.now()>=Date.parse(workspaceActionExpiresAt(execution,start,action as Action,events,head,"execute",this.options.now())))throw Error("source_refresh_action_stale");
    return creationSourceRefreshSchema.parse({schema_version:1,adoption_id:saved.id,revision:input.expected_revision+1,receipt_digest:hash(saved.receipt),task_session_id:id,work_id:state.document.id,document_revision:state.document.revision,action_id:action.event_id,action_digest:hash(action),request_digest:hash(input),grant_revision:owner.revision,checked_at:new Date(this.options.now()).toISOString(),affected_shots:creationSourceAffectedShots(state.document,saved.receipt.artifact),status,path,transitions,...(sha256?{sha256}:{}),...(identity?{identity}:{})});
  }
  /** Only typed user controls may call this; no Agent command exposes it. */
  async updateGrant(session_id: string, expectedRevision: number, writable_prefixes: string[], revoked: boolean, source_read_revoked?:boolean, path_permissions?:WorkspacePathPermissionV1[]) {
    await this.#prepareOwner(taskSessionIdSchema.parse(session_id),true,false);
    await this.#owners.updateGrant(session_id, expectedRevision, { writable_prefixes, revoked, ...(source_read_revoked === undefined ? {} : {source_read_revoked}), ...(path_permissions === undefined ? {} : { path_permissions }) });
    return this.viewGrant(session_id);
  }
}
