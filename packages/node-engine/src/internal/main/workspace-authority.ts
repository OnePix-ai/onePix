import { createHash, randomBytes } from "node:crypto";
import { classifyCreationSourceBytes, creationSourceAffectedShots, creationSourceRefreshInputSchema, creationSourceRefreshSchema, creationSourceAdoptInputSchema, creationSourceAdmissionSchema, canonicalCreationValue, type CreationStateV1 } from "@onepix/application";
import { taskSessionIdSchema, taskIdSchema, type TaskSessionId } from "@onepix/domain";
import { creationInitializationSchema, creationAdmissionSchema, workspaceCommandSchema, workspaceMutationReceiptSchema, workspacePrefixContains, type CreationJournalEventV1, type CreationJournalHeadV1, type CreationInitializationV1, type CreationAdmissionV1, type WorkspaceOperation, type WorkspaceCommandV1 } from "@onepix/agent-contracts";
import { FileCreationSourceAdoptionStore, FileWorkspaceOperationStore, FileSkillEvaluationTrialStore, FileCreationInitializationStore, FileCreationAdmissionStore, FileCreationJournalStore, FileCreationSessionStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FsTaskStore, FsTaskWorkspaceStore, type WorkspaceOwnerV1 } from "@onepix/persistence";
import type { ProjectFileService } from "./project-file-service.js";
import type { WorkspaceHostBinding, WorkspaceHostRequest } from "./workspace-host.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
type Phase = "execute" | "commit" | "lookup";
type Action = CreationJournalEventV1 & { payload: Extract<CreationJournalEventV1["payload"], { type: "action.intent" }> };
export function assertWorkspaceJournalAction(request: Pick<WorkspaceHostRequest, "action_id" | "command">, events: readonly CreationJournalEventV1[], state: CreationStateV1, head: CreationJournalHeadV1 | undefined, phase: Phase): Action {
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
  if (phase !== "lookup") {
    const active = head?.continuation;
    if (active?.status !== "active" || active.active_action?.event_id !== action.event_id || active.active_action.operation_id !== action.payload.operation_id || active.active_decision?.event_id !== decision.event_id ||
        events.some(event => (event.payload.type === "user.message" || event.payload.type === "control.notice") && event.sequence > start.sequence) ||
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
  constructor(private readonly options: { root: string; tasksRoot: string; files: ProjectFileService; now: () => number; lookupOriginalMutation?: (request: WorkspaceHostRequest, signal: AbortSignal) => Promise<unknown>; readOriginalMutationBinding?: (request: WorkspaceHostRequest, signal: AbortSignal) => Promise<{operation_id:string;binding_sha256:string}> }) {
    this.#sessions = new FileCreationSessionStore(options.root); this.#metadata = new FileTaskSessionStore(options.root);
    this.#initializations = new FileCreationInitializationStore(options.root); this.#admissions = new FileCreationAdmissionStore(options.root);
    this.#journal = new FileCreationJournalStore(options.root); this.#owners = new FileWorkspaceOwnerStore(options.root);
    this.#tasks = new FsTaskStore(options.tasksRoot); this.#workspaces = new FsTaskWorkspaceStore(options.tasksRoot);
  }
  async #original(id: TaskSessionId) {
    const state = await this.#sessions.get(id), metadata = await this.#metadata.get(id);
    if (!state || !metadata) throw Error("workspace_owner_missing");
    let original: CreationInitializationV1 | CreationAdmissionV1 | undefined = await this.#initializations.get(id);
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
  async #owner(id: TaskSessionId): Promise<WorkspaceOwnerV1> {
    const pending = this.#opening.get(id); if (pending) return pending;
    const operation = this.#prepareOwner(id); this.#opening.set(id, operation);
    try { return await operation; } finally { if (this.#opening.get(id) === operation) this.#opening.delete(id); }
  }
  async #prepareOwner(id: TaskSessionId, allowCreation = true, requireSource = true): Promise<WorkspaceOwnerV1> {
    const { original, source, metadata } = await this.#original(id);
    const scope = original.project_id ? { kind: "project" as const, project_id: original.project_id } : { kind: "global" as const };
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
      try { await this.#workspaces.create({ schema_version: 1, task_id: owner.task_id, created_at: owner.created_at, updated_at: owner.created_at, display_title: metadata.display_title, output_policy: scope.kind, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}) }); }
      catch (error) { if (!(await this.#workspaces.load(owner.task_id))) throw error; }
    }
    const savedWorkspace = await readWorkspace();
    if (!savedWorkspace || savedWorkspace.project_id !== original.project_id || savedWorkspace.output_policy !== scope.kind) throw Error("workspace_task_mismatch");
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
    return { schema_version: 1 as const, root_id: owner.root_id, task_id: owner.task_id, output_prefix: `onepix-output/${owner.task_id}`, writable_prefixes: owner.writable_prefixes, revoked: owner.revoked, ...(owner.source_read_revoked === undefined ? {} : {source_read_revoked:owner.source_read_revoked}), revision: owner.revision };
  }
  /** Read-only original owner snapshot for Skill availability. Every workspace action reauthenticates separately. */
  async skillGrant(session_id: string) {
    const id = taskSessionIdSchema.parse(session_id), owner = await this.#prepareOwner(id,true,false);
    const { original } = await this.#original(id);
    const output_prefix = `onepix-output/${owner.task_id}`;
    return { schema_version: 1 as const, root_id: owner.root_id, grant_id: `grant_${hash({ id, original: original.identity_digest }).slice(0, 32)}`,
      output_prefix, readable_prefixes: owner.source_read_revoked ? [] : [""], writable_prefixes: [output_prefix, ...owner.writable_prefixes],
      protected_prefixes: owner.writable_prefixes.some(prefix => workspacePrefixContains(prefix, `${output_prefix}/media`)) ? [] : [`${output_prefix}/media`],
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
    const { original, state } = await this.#original(id);
    const head = await this.#journal.readHead(id);
    const events: CreationJournalEventV1[] = [];
    await this.#journal.visit(id, event => { if (events.length >= 10000) throw Error("workspace_journal_limit"); events.push(event); });
    const action = assertWorkspaceJournalAction(request, events, state, head, phase);
    const decision = events.find(event => action.payload.type === "action.intent" && event.event_id === action.payload.decision_event_id);
    const requestId=decision?.payload.type === "model.decision" ? decision.payload.request_event_id : undefined;
    const requestEvent = events.find(event => event.event_id === requestId);
    if (requestEvent?.payload.type !== "model.request") throw Error("workspace_action_mismatch");
    const protectedPrefixes = owner.writable_prefixes.some(prefix => workspacePrefixContains(prefix, `onepix-output/${owner.task_id}/media`)) ? [] : [`onepix-output/${owner.task_id}/media`];
    for (const proof of requestEvent.payload.applied_resources.filter(page => page.trial_id !== undefined)) {
      const trial = await new FileSkillEvaluationTrialStore(this.options.root).read(proof.trial_id!);
      const admission = trial && events.find(event => event.event_id === trial.action_event_id);
      const observation = trial && events.findLast(event => event.payload.type === "action.observation" && event.payload.action_event_id === trial.action_event_id && event.payload.operation_id === trial.action_operation_id);
      if (!trial || trial.task_session_id !== id || trial.original_owner_digest !== original.identity_digest || trial.continuation_id !== action.payload.continuation_id ||
          trial.document_revision !== action.document_revision || canonicalCreationValue(trial.scope) !== canonicalCreationValue(owner.scope) ||
          canonicalCreationValue(trial.candidate_ref) !== canonicalCreationValue(proof.ref) || trial.page_digest !== proof.page_digest || proof.source.kind !== "skill_file" || proof.source.path !== "SKILL.md" || proof.offset !== 0 ||
          admission?.payload.type !== "action.intent" || admission.payload.operation_id !== trial.action_operation_id || admission.sequence >= requestEvent.sequence ||
          observation?.payload.type !== "action.observation" || observation.payload.status !== "succeeded" || observation.sequence >= requestEvent.sequence || (observation.payload.output as {trial_id?:unknown})?.trial_id !== trial.trial_id ||
          phase !== "lookup" && this.options.now() >= Date.parse(trial.deadline_at)) throw Error("skill_trial_workspace_original_mismatch");
      const command=workspaceCommandSchema.parse(request.command),scratch=`onepix-output/${owner.task_id}/skill-trials/${trial.trial_id}`;
      assertSkillTrialWorkspaceSafety(command,scratch,protectedPrefixes);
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
        if(setup?.payload.type!=="action.intent"||setupObservation?.payload.type!=="action.observation"||setupObservation.payload.status!=="succeeded"||setupObservation.sequence>=action.sequence||!this.options.lookupOriginalMutation)throw Error("skill_trial_workspace_setup_missing");
        const setupIntent=setup.payload;
        const setupDecision=events.find(event=>event.event_id===setupIntent.decision_event_id);
        if(setupDecision?.payload.type!=="model.decision"||setupDecision.payload.decision.type!=="command")throw Error("skill_trial_workspace_setup_missing");
        const observedReceipt=workspaceMutationReceiptSchema.safeParse(setupObservation.payload.output);
        if(!observedReceipt.success||observedReceipt.data.status!=="committed")throw Error("skill_trial_workspace_setup_missing");
        // The original Host lookup reauthenticates journal/operation/root binding and
        // verifies the retained native receipt before effects. Commit only rereads the
        // binding under the already held native lease; mkdir is the recursion base.
        const setupRequest={session_id:id,action_id:setup.event_id,command:setupDecision.payload.decision.input};
        if(phase==="commit"){
          if(!this.options.readOriginalMutationBinding)throw Error("skill_trial_workspace_setup_missing");
          const binding=await this.options.readOriginalMutationBinding(setupRequest,signal);
          if(binding.operation_id!==observedReceipt.data.operation_id||binding.binding_sha256!==observedReceipt.data.binding_sha256)throw Error("skill_trial_workspace_setup_mismatch");
        }else{
          const retained=workspaceMutationReceiptSchema.parse(await this.options.lookupOriginalMutation(setupRequest,signal));
          if(retained.status!=="committed"||canonicalCreationValue(retained)!==canonicalCreationValue(observedReceipt.data))throw Error("skill_trial_workspace_setup_mismatch");
        }
      }
    }
    const start = events.find(event => event.payload.type === "continuation.start" && event.payload.continuation_id === action.payload.continuation_id);
    if (start?.payload.type !== "continuation.start") throw Error("workspace_action_mismatch");
    const maxOperations = Math.min(start.payload.tool_call_limit, original.local_tool_policy?.max_tool_calls ?? 8);
    const calls = events.filter(event => event.payload.type === "action.intent" && event.payload.continuation_id === action.payload.continuation_id && event.sequence <= action.sequence).length;
    if (owner.revoked || phase !== "lookup" && (owner.source_read_revoked || calls > maxOperations)) throw Error("workspace_not_authorized");
    const latest = await this.#journal.readHead(id);
    if (phase !== "lookup" && latest?.revision !== head?.revision) throw Error("workspace_action_stale");
    signal.throwIfAborted();
    const operations: WorkspaceOperation[] = ["list", "stat", "search", "read", ...(original.local_tool_policy?.workspace_mutations ?? []).map(ref => ref.id.slice("workspace.".length) as WorkspaceOperation)];
    return { scope: owner.scope, lease_id: owner.scope.kind === "project" ? owner.scope.project_id : "project_00000000000000000000000000",
      operation_id: hash({ task_session_id: id, operation_id: action.payload.operation_id }),
      grant: { schema_version: 1, grant_id: `grant_${hash({ id, original: original.identity_digest }).slice(0, 32)}`, root_id: owner.root_id,
        root_identity: owner.root_identity, root_revision: owner.root_revision, task_id: owner.task_id, session_id: id,
        readable_prefixes: owner.source_read_revoked ? [] : [""], writable_prefixes: [`onepix-output/${owner.task_id}`, ...owner.writable_prefixes],
        protected_prefixes: owner.writable_prefixes.some(prefix => workspacePrefixContains(prefix, `onepix-output/${owner.task_id}/media`)) ? [] : [`onepix-output/${owner.task_id}/media`],
        operations, expires_at: new Date(Date.parse(start.timestamp) + (original.local_tool_policy?.max_time_ms ?? 300000)).toISOString(),
        revision: owner.revision, max_operations: Math.max(1, maxOperations), max_bytes: 1073741824 } };
  }
  /** Publication callbacks must not reenter the task mutation lock held by ArtifactStore. */
  async #sourceOwner(id:TaskSessionId) {
    const {original,source}=await this.#original(id),owner=await this.#owners.get(id);
    const scope=original.project_id?{kind:"project" as const,project_id:original.project_id}:{kind:"global" as const};
    if(!owner||owner.original_sha256!==original.identity_digest||owner.source_operation_id!==original.operation_id||owner.source!==source||canonicalCreationValue(owner.scope)!==canonicalCreationValue(scope))throw Error("workspace_owner_mismatch");
    const root=await this.options.files.workspaceRoot(scope),workspace=await this.#workspaces.loadSnapshot(owner.task_id);
    if(owner.root_identity!==root!.root_identity||owner.root_revision!==root.revision||!workspace||workspace.project_id!==original.project_id||workspace.output_policy!==scope.kind)throw Error("workspace_owner_mismatch");
    return owner;
  }
  /** A new keyed adoption action may inspect only the historical import's exact locator. */
  async sourceAdmission(request:{session_id:string;action_id:string;import_operation_id:string},signal:AbortSignal){
    signal.throwIfAborted();
    const id=taskSessionIdSchema.parse(request.session_id),owner=await this.#sourceOwner(id);
    const {original,state}=await this.#original(id),head=await this.#journal.readHead(id);
    if(owner.revoked||owner.source_read_revoked||!original.local_tool_policy?.source_mutations?.some(v=>v.id==="creation.source.adopt"))throw Error("source_adoption_not_authorized");
    const events:CreationJournalEventV1[]=[];await this.#journal.visit(id,e=>{if(events.length>=10000)throw Error("workspace_journal_limit");events.push(e);});
    const action=events.find(e=>e.event_id===request.action_id);
    if(action?.payload.type!=="action.intent")throw Error("source_adoption_action_mismatch");
    const actionPayload=action.payload,decision=events.find(e=>e.event_id===actionPayload.decision_event_id);
    const input=creationSourceAdoptInputSchema.parse({schema_version:1,import_operation_id:request.import_operation_id});
    if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.adopt"||decision.payload.decision.tool.version!=="1.0.0"||hash(decision.payload.decision.input)!==hash(input))throw Error("source_adoption_action_mismatch");
    const decisionPayload=decision.payload,start=events.find(e=>e.payload.type==="continuation.start"&&e.payload.continuation_id===actionPayload.continuation_id),modelRequest=events.find(e=>e.event_id===decisionPayload.request_event_id);
    if(!start||!modelRequest||head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||head.continuation.active_decision?.event_id!==decision.event_id||state.session.phase!=="working"||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage||events.some(e=>(e.payload.type==="user.message"||e.payload.type==="control.notice")&&e.sequence>modelRequest.sequence)||this.options.now()>=Date.parse(start.timestamp)+(original.local_tool_policy.max_time_ms))throw Error("source_adoption_action_stale");
    if(events.filter(e=>e.payload.type==="action.intent"&&e.payload.continuation_id===actionPayload.continuation_id).length>original.local_tool_policy.max_tool_calls)throw Error("workspace_not_authorized");
    const imports=new FileWorkspaceOperationStore(this.options.root),operation=await imports.get(input.import_operation_id),receipt=await imports.getImport(input.import_operation_id);
    const importAction=events.find(e=>e.event_id===operation?.action_id),importDecision=importAction?.payload.type==="action.intent"?events.find(e=>e.event_id===(importAction.payload as typeof actionPayload).decision_event_id):undefined;
    if(!operation||!receipt||receipt.status!=="committed"||!receipt.resource||operation.session_id!==id||operation.task_id!==owner.task_id||operation.root_id!==owner.root_id||operation.root_identity!==owner.root_identity||operation.root_revision!==owner.root_revision||receipt.binding_sha256!==operation.binding_sha256||receipt.resource.task_id!==owner.task_id||receipt.sha256!==receipt.resource.digest||importAction?.payload.type!=="action.intent"||operation.operation_id!==hash({task_session_id:id,operation_id:importAction.payload.operation_id})||importDecision?.payload.type!=="model.decision"||importDecision.payload.decision.type!=="command"||importDecision.payload.decision.tool.id!=="workspace.import"||importDecision.payload.decision.tool.version!=="1.0.0")throw Error("source_adoption_import_mismatch");
    const command=workspaceCommandSchema.parse(importDecision.payload.decision.input);
    if(command.operation!=="import"||command.root_id!==owner.root_id||hash(command)!==operation.command_sha256||command.expected_sha256!==receipt.resource.digest)throw Error("source_adoption_import_mismatch");
    const stat=await this.options.files.sourceStatus({scope:owner.scope,relative_path:command.path,signal});
    if(stat.status!=="present"||stat.sha256!==receipt.sha256||stat.byte_count!==receipt.byte_count)throw Error("source_adoption_source_changed");
    const current=await this.#sourceOwner(id),latest=await this.#journal.readHead(id),currentWork=await this.#sessions.get(id);
    signal.throwIfAborted();
    if(hash(current)!==hash(owner)||latest?.revision!==head.revision||currentWork?.revision!==state.revision)throw Error("source_adoption_authority_changed");
    return creationSourceAdmissionSchema.parse({schema_version:1,task_session_id:id,work_id:state.document.id,scope:owner.scope,task_id:owner.task_id,original_owner_digest:owner.original_sha256,action_id:action.event_id,action_digest:hash(action),request_digest:hash(input),grant_revision:owner.revision,import_operation_id:operation.operation_id,import_action_id:operation.action_id,import_command_digest:operation.command_sha256,import_binding_digest:operation.binding_sha256,root_id:owner.root_id,root_identity:owner.root_identity,root_revision:owner.root_revision,relative_path:command.path,resource:receipt.resource,byte_count:receipt.byte_count,source_identity:stat.identity});
  }
  /** A new current action inspects only the exact original source; no imported snapshot is replaced. */
  async sourceRefresh(request:{session_id:string;action_id:string;adoption_id:string;expected_revision:number},signal:AbortSignal){
    signal.throwIfAborted();
    const id=taskSessionIdSchema.parse(request.session_id),owner=await this.#prepareOwner(id,false,false),{original,state}=await this.#original(id),head=await this.#journal.readHead(id);
    if(owner.revoked||!original.local_tool_policy?.source_mutations?.some(v=>v.id==="creation.source.refresh"))throw Error("source_refresh_not_authorized");
    const input=creationSourceRefreshInputSchema.parse({schema_version:1,adoption_id:request.adoption_id,expected_revision:request.expected_revision});
    const events:CreationJournalEventV1[]=[];await this.#journal.visit(id,e=>{if(events.length>=10000)throw Error("workspace_journal_limit");events.push(e);});
    const action=events.find(e=>e.event_id===request.action_id);
    if(action?.payload.type!=="action.intent")throw Error("source_refresh_action_mismatch");
    const actionPayload=action.payload,decision=events.find(e=>e.event_id===actionPayload.decision_event_id);
    if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||decision.payload.decision.tool.id!=="creation.source.refresh"||decision.payload.decision.tool.version!=="1.0.0"||hash(decision.payload.decision.input)!==hash(input))throw Error("source_refresh_action_mismatch");
    const decisionPayload=decision.payload,start=events.find(e=>e.payload.type==="continuation.start"&&e.payload.continuation_id===actionPayload.continuation_id),modelRequest=events.find(e=>e.event_id===decisionPayload.request_event_id);
    if(!start||!modelRequest||head?.continuation?.status!=="active"||head.continuation.active_action?.event_id!==action.event_id||head.continuation.active_decision?.event_id!==decision.event_id||state.session.phase!=="working"||action.document_revision!==state.document.revision||action.stage!==state.session.current_stage||events.some(e=>(e.payload.type==="user.message"||e.payload.type==="control.notice")&&e.sequence>modelRequest.sequence)||this.options.now()>=Date.parse(start.timestamp)+original.local_tool_policy.max_time_ms||events.filter(e=>e.payload.type==="action.intent"&&e.payload.continuation_id===actionPayload.continuation_id).length>original.local_tool_policy.max_tool_calls)throw Error("source_refresh_action_stale");
    const saved=await new FileCreationSourceAdoptionStore(this.options.root).get(input.adoption_id,signal),source=saved?.source;
    if(!saved?.receipt||!source||source.task_session_id!==id||source.task_id!==owner.task_id||source.work_id!==state.document.id||source.original_owner_digest!==owner.original_sha256||hash(source.scope)!==hash(owner.scope)||(saved.refresh_head?.revision??saved.refresh_history?.length??0)!==input.expected_revision)throw Error("source_refresh_original_mismatch");
    const imports=new FileWorkspaceOperationStore(this.options.root),operation=await imports.get(source.import_operation_id),imported=await imports.getImport(source.import_operation_id),importAction=events.find(e=>e.event_id===source.import_action_id);
    const importDecision=importAction?.payload.type==="action.intent"?events.find(e=>e.event_id===(importAction.payload as typeof actionPayload).decision_event_id):undefined;
    if(!operation||!imported?.resource||imported.status!=="committed"||operation.action_id!==source.import_action_id||operation.session_id!==id||operation.task_id!==source.task_id||operation.root_id!==source.root_id||operation.root_identity!==source.root_identity||operation.root_revision!==source.root_revision||operation.command_sha256!==source.import_command_digest||operation.binding_sha256!==source.import_binding_digest||imported.binding_sha256!==operation.binding_sha256||hash(imported.resource)!==hash(source.resource)||imported.sha256!==source.resource.digest||imported.byte_count!==source.byte_count||importAction?.payload.type!=="action.intent"||hash({task_session_id:id,operation_id:importAction.payload.operation_id})!==source.import_operation_id||importDecision?.payload.type!=="model.decision"||importDecision.payload.decision.type!=="command"||importDecision.payload.decision.tool.id!=="workspace.import")throw Error("source_refresh_import_mismatch");
    const importedCommand=workspaceCommandSchema.parse(importDecision.payload.decision.input);
    if(importedCommand.operation!=="import"||importedCommand.path!==source.relative_path||importedCommand.root_id!==source.root_id||importedCommand.expected_sha256!==source.resource.digest||hash(importedCommand)!==source.import_command_digest)throw Error("source_refresh_import_mismatch");
    let path=source.relative_path,status:"unchanged"|"changed"|"missing"|"unresolved"|"permission-revoked"="unresolved",sha256:string|undefined,identity:unknown;
    const transitions:unknown[]=[];let trash:string|undefined;
    if(owner.source_read_revoked)status="permission-revoked";
    else if(owner.root_id===source.root_id&&owner.root_identity===source.root_identity&&owner.root_revision===source.root_revision){
      try {
        const root=await this.options.files.workspaceRoot(owner.scope);
        if(root.root_identity!==source.root_identity||root.revision!==source.root_revision)throw Error("source_refresh_root_changed");
        for(const event of events){
          if(event.sequence<=importAction.sequence||event.payload.type!=="action.intent")continue;
          const eventPayload=event.payload,decision=events.find(e=>e.event_id===eventPayload.decision_event_id);
          if(decision?.payload.type!=="model.decision"||decision.payload.decision.type!=="command"||!["workspace.move","workspace.trash","workspace.restore"].includes(decision.payload.decision.tool.id))continue;
          const command=workspaceCommandSchema.parse(decision.payload.decision.input);
          if(!["move","trash","restore"].includes(command.operation)||command.root_id!==source.root_id||command.path!==path)continue;
          if(command.operation!=="move"&&command.operation!=="trash"&&command.operation!=="restore")continue;
          if(command.source_kind!=="file"||command.expected_sha256!==source.resource.digest||command.operation==="restore"&&command.trash_operation_id!==trash||command.operation!=="restore"&&trash)throw Error("source_refresh_transition_unresolved");
          if(!this.options.lookupOriginalMutation)throw Error("source_refresh_native_lookup_unavailable");
          const receipt=workspaceMutationReceiptSchema.parse(await this.options.lookupOriginalMutation({session_id:id,action_id:event.event_id,command},signal)),binding=await imports.get(receipt.operation_id);
          if(receipt.status==="conflict"||receipt.status==="denied"||receipt.status==="missing")continue;
          if(receipt.status!=="committed"||receipt.sha256!==source.resource.digest||receipt.byte_count!==source.byte_count||receipt.operation_id!==hash({task_session_id:id,operation_id:eventPayload.operation_id})||!binding||binding.action_id!==event.event_id||binding.session_id!==id||binding.task_id!==source.task_id||binding.root_identity!==source.root_identity||binding.root_revision!==source.root_revision||binding.command_sha256!==hash(command)||binding.binding_sha256!==receipt.binding_sha256||transitions.length>=32)throw Error("source_refresh_transition_unresolved");
          const next=command.operation==="move"?command.destination:path;
          transitions.push({operation:command.operation,operation_id:receipt.operation_id,binding_digest:receipt.binding_sha256,command_digest:hash(command),from:path,to:next,receipt_digest:hash(receipt)});path=next;
          trash=command.operation==="trash"?receipt.operation_id:undefined;
        }
        if(trash)status="missing";
        else {const observed=await this.options.files.sourceStatus({scope:owner.scope,relative_path:path,signal});status=observed.status==="missing"?"missing":"unresolved";
          if(observed.status==="present"){sha256=observed.sha256;identity=observed.identity;status=classifyCreationSourceBytes({identity:source.source_identity,digest:source.resource.digest,byte_count:source.byte_count},{identity:observed.identity,digest:sha256,byte_count:observed.byte_count});}}
      }catch(error){signal.throwIfAborted();status="unresolved";}
    }
    const current=await this.#owners.get(id),latest=await this.#journal.readHead(id),work=await this.#sessions.get(id);
    if(hash(current)!==hash(owner)||latest?.revision!==head.revision||work?.revision!==state.revision)throw Error("source_refresh_authority_changed");
    return creationSourceRefreshSchema.parse({schema_version:1,adoption_id:saved.id,revision:input.expected_revision+1,receipt_digest:hash(saved.receipt),task_session_id:id,work_id:state.document.id,document_revision:state.document.revision,action_id:action.event_id,action_digest:hash(action),request_digest:hash(input),grant_revision:owner.revision,checked_at:new Date(this.options.now()).toISOString(),affected_shots:creationSourceAffectedShots(state.document,saved.receipt.artifact),status,path,transitions,...(sha256?{sha256}:{}),...(identity?{identity}:{})});
  }
  /** Only typed user controls may call this; no Agent command exposes it. */
  async updateGrant(session_id: string, expectedRevision: number, writable_prefixes: string[], revoked: boolean, source_read_revoked?:boolean) {
    await this.#prepareOwner(taskSessionIdSchema.parse(session_id),true,false);
    await this.#owners.updateGrant(session_id, expectedRevision, { writable_prefixes, revoked, ...(source_read_revoked === undefined ? {} : {source_read_revoked}) });
    return this.viewGrant(session_id);
  }
}
