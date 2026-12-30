import { z } from "zod";
import { nativeFileIdentitySchema } from "@onepix/domain";
import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { workspaceCommandSchema, workspaceDirectoryGrantSchema, workspaceGrantAllows, workspacePathAllows, workspacePathCanTraverse, workspaceSubtreeAllows, workspaceMutationReceiptSchema, type WorkspaceCommandV1, type WorkspaceDirectoryGrantV1, type WorkspaceMutationReceiptV1 } from "@onepix/agent-contracts";
import type { FileWorkspaceOperationStore, TaskResourceStore } from "@onepix/persistence";
import type { WorkspaceFileScopeV1 } from "@onepix/contracts";
import type { ProjectFileService } from "./project-file-service.js";
import { isWorkspaceRead, workspaceReadFailureCode } from "../shared/workspace-bridge.js";

export interface WorkspaceHostRequest {
  readonly session_id: string;
  readonly action_id: string;
  readonly command: unknown;
  readonly reconcile_import?: true | undefined;
}
/** Loaded from original app-owned session/action/task/grant JSON, never Utility-authored. */
export interface WorkspaceHostBinding {
  readonly scope: WorkspaceFileScopeV1;
  readonly trial_setup?:NativeWorkspaceSetupDescriptor;
  readonly trial_setup_guard?:NativeWorkspaceSetupGuard;
  readonly operation_id: string;
  readonly lease_id: string;
  readonly grant: WorkspaceDirectoryGrantV1;
}
export interface NativeWorkspaceBinding {
  readonly project_root: string;
  readonly root_identity: string;
  readonly lease_id: string;
  readonly operation_id: string;
  readonly binding_sha256: string;
}
/** Internal native custody DTOs. Public workspace receipts never carry this authority. */
const historyDigest=z.string().regex(/^[a-f0-9]{64}$/u);
export const nativeWorkspaceHistoryOwnerSchema=z.object({session_id:z.string().min(1).max(128),task_id:z.string().min(1).max(128),action_id:z.string().min(1).max(128),command_sha256:historyDigest}).strict();
export const nativeWorkspaceHistoryWitnessSchema=z.object({schema_version:z.literal(1),custody_root_identity:nativeFileIdentitySchema,custody_namespace_identity:nativeFileIdentitySchema,record_identity:nativeFileIdentitySchema,record_sha256:historyDigest,operation_id:historyDigest,binding_sha256:historyDigest}).strict();
export type NativeWorkspaceHistoryWitness=z.infer<typeof nativeWorkspaceHistoryWitnessSchema>;
const setupId=z.string().min(1).max(128).refine(value=>!/[\u0000-\u001f\u007f]/u.test(value));
export const nativeWorkspaceSetupDescriptorSchema=z.object({schema_version:z.literal(1),kind:z.literal("trial-directory-setup"),owner:nativeWorkspaceHistoryOwnerSchema,trial_id:setupId,original_owner_digest:historyDigest,trial_action_id:setupId,trial_operation_id:setupId,candidate_sha256:historyDigest,page_sha256:historyDigest,path:z.string().min(1).max(4096)}).strict();
export const nativeWorkspaceSetupWitnessSchema=z.object({schema_version:z.literal(1),kind:z.literal("directory-setup-witness"),custody:nativeWorkspaceHistoryWitnessSchema,root_identity:nativeFileIdentitySchema,path:z.string().min(1).max(4096),target_identity:nativeFileIdentitySchema,parents:z.array(nativeFileIdentitySchema).max(32),parent_identity:nativeFileIdentitySchema}).strict();
export const nativeWorkspaceSetupGuardSchema=z.object({schema_version:z.literal(1),kind:z.literal("trial-directory-setup-guard"),setup:nativeWorkspaceSetupDescriptorSchema,witness:nativeWorkspaceSetupWitnessSchema}).strict();
export const nativeWorkspaceSetupProofSchema=z.object({schema_version:z.literal(1),kind:z.literal("historical-directory-setup-proof"),guard:nativeWorkspaceSetupGuardSchema,receipt:workspaceMutationReceiptSchema.extend({status:z.literal("committed"),sha256:z.null(),byte_count:z.literal(0)})}).strict();
export type NativeWorkspaceSetupDescriptor=z.infer<typeof nativeWorkspaceSetupDescriptorSchema>;
export type NativeWorkspaceSetupWitness=z.infer<typeof nativeWorkspaceSetupWitnessSchema>;
export type NativeWorkspaceSetupGuard=z.infer<typeof nativeWorkspaceSetupGuardSchema>;
export type NativeWorkspaceSetupProof=z.infer<typeof nativeWorkspaceSetupProofSchema>;
export interface NativeWorkspaceSetupInput {readonly project_root:string;readonly root_identity:string;readonly lease_id:string;readonly guard:NativeWorkspaceSetupGuard;}

export type NativeWorkspaceCompletion=WorkspaceMutationReceiptV1 & {readonly history_witness?:NativeWorkspaceHistoryWitness;readonly setup_witness?:NativeWorkspaceSetupWitness};
export const nativeWorkspaceHistoryProofSchema=z.object({operation_id:historyDigest,binding_sha256:historyDigest,owner:nativeWorkspaceHistoryOwnerSchema,source_identity:nativeFileIdentitySchema,target_identity:nativeFileIdentitySchema,operation:z.enum(["move","trash","restore"]),path:z.string().min(1).max(4096),destination:z.string().min(1).max(4096).nullable(),trash_operation_id:historyDigest.nullable(),receipt:workspaceMutationReceiptSchema.extend({status:z.literal("committed")}),witness:nativeWorkspaceHistoryWitnessSchema,current_trash:z.boolean()}).strict();
export type NativeWorkspaceHistoryProof=z.infer<typeof nativeWorkspaceHistoryProofSchema>;
export interface NativeWorkspaceHistoryEntry {readonly operation_id:string;readonly binding_sha256:string;readonly owner:z.infer<typeof nativeWorkspaceHistoryOwnerSchema>;readonly witness:NativeWorkspaceHistoryWitness;readonly current_trash:boolean;}
export interface NativeWorkspaceHistoryInput {readonly project_root:string;readonly root_identity:string;readonly lease_id:string;readonly entries:readonly NativeWorkspaceHistoryEntry[];}
export interface NativeWorkspaceMutation extends NativeWorkspaceBinding {
  readonly history_owner?: z.infer<typeof nativeWorkspaceHistoryOwnerSchema>;
  readonly trial_setup?:NativeWorkspaceSetupDescriptor;
  readonly trial_setup_guard?:NativeWorkspaceSetupGuard;
  readonly operation: "write" | "mkdir" | "copy" | "move" | "trash" | "restore";
  readonly path: string;
  readonly source_kind: "file" | "directory";
  readonly expected_sha256: string | null;
  readonly max_bytes?: number;
  readonly destination?: string;
  readonly text?: string;
  readonly content?: { readonly byte_count: number; readonly sha256: string; chunks(): AsyncIterable<Uint8Array> };
  readonly trash_operation_id?: string;
}
export type NativeWorkspaceObservation=WorkspaceMutationReceiptV1 | (Omit<WorkspaceMutationReceiptV1,"status"> & {readonly status:"exact-effect-proof"});
export interface NativeWorkspacePort {
  mutate(input: NativeWorkspaceMutation, admit: () => Promise<void>, signal: AbortSignal): Promise<NativeWorkspaceCompletion>;
  history?(input:NativeWorkspaceHistoryInput,signal:AbortSignal):Promise<readonly NativeWorkspaceHistoryProof[]>;
  trialSetup?(input:NativeWorkspaceSetupInput,signal:AbortSignal):Promise<NativeWorkspaceSetupProof>;
  lookup(input: NativeWorkspaceBinding, signal: AbortSignal): Promise<NativeWorkspaceObservation>;
  reconcile(input:NativeWorkspaceBinding,admit:()=>Promise<void>,signal:AbortSignal):Promise<NativeWorkspaceCompletion>;
  digest(input: NativeWorkspaceBinding & { path: string; source_kind: "directory"; max_bytes: number }, signal: AbortSignal): Promise<{ sha256: string; byte_count: number }>;
}
interface Dependencies {
  readonly authenticate: (request: WorkspaceHostRequest, phase: "execute" | "commit" | "lookup" | "resume-import", signal: AbortSignal) => Promise<WorkspaceHostBinding>;
  readonly resources?: Pick<TaskResourceStore, "withStream">;
  readonly evidence: Pick<FileWorkspaceOperationStore, "get" | "create" | "getCompletion" | "finishCompletion"> & Partial<Pick<FileWorkspaceOperationStore, "getImport" | "denyPendingImport" | "hasPendingImport" | "reserveImport" | "rejectUnstartedImport" | "finishImport" | "getCompletionRecord">>;
  readonly files: ProjectFileService;
  readonly native: NativeWorkspacePort;
  readonly changed?: (scope: WorkspaceFileScopeV1, paths: readonly string[]) => void;
  readonly now: () => number;
}
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

export class WorkspaceHost {
  constructor(private readonly dependencies: Dependencies) {}

  async #binding(request: WorkspaceHostRequest, phase: "execute" | "commit" | "lookup" | "resume-import", signal: AbortSignal) {
    signal.throwIfAborted();
    const command = workspaceCommandSchema.parse(request.command);
    const original = await this.dependencies.authenticate({ ...request, command }, phase, signal);
    const grant = workspaceDirectoryGrantSchema.parse(original.grant);
    if (grant.session_id !== request.session_id || grant.root_id !== command.root_id || !/^[a-f0-9]{64}$/u.test(original.operation_id)) throw Error("workspace_not_authorized");
    if (phase !== "lookup" && !workspaceGrantAllows(grant, command, this.dependencies.now())) throw Error("workspace_not_authorized");
    const root = await this.dependencies.files.workspaceRoot(original.scope);
    if (grant.root_identity !== root.root_identity || grant.root_revision !== root.revision) throw Error("workspace_root_changed");
    // Check on-disk spelling even for default grants so a filesystem alias cannot bypass protected paths.
    if (phase !== "lookup" && !["list", "stat", "search", "read", "import"].includes(command.operation)) {
      await this.dependencies.files.assertPermissionPathSpelling(original.scope, command.path, signal);
      if ("destination" in command) await this.dependencies.files.assertPermissionPathSpelling(original.scope, command.destination, signal);
    }
    const admission_sha256 = hash({ original, command });
    const proposed = { schema_version: 2 as const, operation_id: original.operation_id, session_id: request.session_id, action_id: request.action_id,
      command_sha256: hash(command), task_id: grant.task_id, root_id: grant.root_id, root_identity: grant.root_identity, root_revision: grant.root_revision, binding_sha256: admission_sha256, ...(original.trial_setup?{trial_setup:nativeWorkspaceSetupDescriptorSchema.parse(original.trial_setup)}:{}), ...(original.trial_setup_guard?{trial_setup_guard:nativeWorkspaceSetupGuardSchema.parse(original.trial_setup_guard)}:{}) };
    const evidence = phase === "execute" ? await this.dependencies.evidence.create(proposed) : await this.dependencies.evidence.get(original.operation_id);
    if (!evidence) throw Error("workspace_operation_missing");
    const { binding_sha256, ...saved } = evidence;
    if (phase === "resume-import" && (command.operation !== "import" || admission_sha256 !== binding_sha256)) throw Error("workspace_authority_changed");
    const { binding_sha256: _candidate, ...candidate } = proposed;
    if (canonicalCreationValue(saved) !== canonicalCreationValue(candidate)) throw Error("workspace_operation_conflict");
    const native: NativeWorkspaceBinding = { project_root: root.canonical, root_identity: root.root_identity,
      lease_id: original.lease_id, operation_id: original.operation_id, binding_sha256 };
    return { command, original, native, admission_sha256 };
  }

  /** Trusted Main-only commit recheck; never enters another native lease or admits an effect. */
  async readOriginalMutationBinding(request: WorkspaceHostRequest, signal: AbortSignal): Promise<Pick<NativeWorkspaceBinding,"operation_id"|"binding_sha256">> {
    const {native}=await this.#binding(request,"lookup",signal);
    return {operation_id:native.operation_id,binding_sha256:native.binding_sha256};
  }

  /** Main completion reads only: safe while Native already holds the mutation lease. */
  async readOriginalTrialSetup(request:WorkspaceHostRequest,signal:AbortSignal):Promise<NativeWorkspaceSetupProof>{
    if(!this.dependencies.evidence.getCompletionRecord)throw Error("workspace_setup_unavailable");
    const binding=await this.#binding(request,"lookup",signal),setup=binding.original.trial_setup;
    if(binding.command.operation!=="mkdir"||!setup||setup.path!==binding.command.path)throw Error("workspace_setup_unavailable");
    const saved=await this.dependencies.evidence.getCompletionRecord(binding.native.operation_id);
    if(!saved?.setup_witness||saved.history_witness||saved.receipt.status!=="committed")throw Error("workspace_setup_unavailable");
    const witness=nativeWorkspaceSetupWitnessSchema.parse(saved.setup_witness);
    if(witness.custody.operation_id!==binding.native.operation_id||witness.custody.binding_sha256!==binding.native.binding_sha256||witness.root_identity!==binding.native.root_identity||witness.path!==setup.path||hash(saved.original.trial_setup)!==hash(setup))throw Error("workspace_setup_mismatch");
    const again=await this.#binding(request,"lookup",signal),completion=await this.dependencies.evidence.getCompletionRecord(binding.native.operation_id);
    if(hash(again)!==hash(binding)||hash(completion)!==hash(saved))throw Error("workspace_setup_changed");
    return nativeWorkspaceSetupProofSchema.parse({schema_version:1,kind:"historical-directory-setup-proof",guard:{schema_version:1,kind:"trial-directory-setup-guard",setup,witness},receipt:saved.receipt});
  }
  /** Existing-only Native proof; never used from a commit callback. */
  async observeOriginalTrialSetup(request:WorkspaceHostRequest,signal:AbortSignal):Promise<NativeWorkspaceSetupProof>{
    if(!this.dependencies.native.trialSetup)throw Error("workspace_setup_unavailable");
    const saved=await this.readOriginalTrialSetup(request,signal),binding=await this.#binding(request,"lookup",signal);
    const proof=nativeWorkspaceSetupProofSchema.parse(await this.dependencies.native.trialSetup({...binding.native,guard:saved.guard},signal));
    if(hash(proof)!==hash(saved)||hash(await this.readOriginalTrialSetup(request,signal))!==hash(saved))throw Error("workspace_setup_changed");
    signal.throwIfAborted();return proof;
  }

  /** One existing native lease for the whole historical snapshot, never a mutation fallback. */
  async observeOriginalMutations(requests:readonly WorkspaceHostRequest[],currentTrash:string|undefined,signal:AbortSignal):Promise<readonly NativeWorkspaceHistoryProof[]> {
    if(requests.length===0||requests.length>32||!this.dependencies.native.history||!this.dependencies.evidence.getCompletionRecord)throw Error("workspace_history_unavailable");
    const originals=await Promise.all(requests.map(async request=>{
      const binding=await this.#binding(request,"lookup",signal),command=binding.command;
      if(!["move","trash","restore"].includes(command.operation)||!("source_kind" in command)||command.source_kind!=="file")throw Error("workspace_history_unavailable");
      const saved=await this.dependencies.evidence.getCompletionRecord!(binding.native.operation_id);
      if(!saved?.history_witness||saved.receipt.status!=="committed")throw Error("workspace_history_unavailable");
      const owner=nativeWorkspaceHistoryOwnerSchema.parse({session_id:request.session_id,task_id:binding.original.grant.task_id,action_id:request.action_id,command_sha256:hash(command)});
      return {request,binding,saved,owner};
    }));
    const first=originals[0]!;
    if(originals.some(v=>v.binding.native.project_root!==first.binding.native.project_root||v.binding.native.root_identity!==first.binding.native.root_identity||v.binding.native.lease_id!==first.binding.native.lease_id))throw Error("workspace_history_root_mismatch");
    const proofs=await this.dependencies.native.history({project_root:first.binding.native.project_root,root_identity:first.binding.native.root_identity,lease_id:first.binding.native.lease_id,entries:originals.map(({binding,saved,owner})=>({operation_id:binding.native.operation_id,binding_sha256:binding.native.binding_sha256,owner,witness:saved.history_witness!,current_trash:binding.native.operation_id===currentTrash}))},signal);
    if(proofs.length!==originals.length)throw Error("workspace_history_mismatch");
    for(let index=0;index<originals.length;index++){
      const {request,binding,saved,owner}=originals[index]!,proof=nativeWorkspaceHistoryProofSchema.parse(proofs[index]),command=binding.command;
      if(proof.operation_id!==binding.native.operation_id||proof.binding_sha256!==binding.native.binding_sha256||hash(proof.owner)!==hash(owner)||hash(proof.witness)!==hash(saved.history_witness)||hash(proof.receipt)!==hash(saved.receipt)||proof.operation!==command.operation||proof.path!==command.path||proof.destination!==("destination" in command?command.destination:command.operation==="restore"?command.path:null)||proof.trash_operation_id!==("trash_operation_id" in command?command.trash_operation_id:null)||proof.current_trash!==(binding.native.operation_id===currentTrash))throw Error("workspace_history_mismatch");
      const again=await this.#binding(request,"lookup",signal),completion=await this.dependencies.evidence.getCompletionRecord!(binding.native.operation_id);
      if(hash(again)!==hash(binding)||hash(completion)!==hash(saved))throw Error("workspace_history_changed");
    }
    return proofs;
  }

  async lookup(request: WorkspaceHostRequest, signal: AbortSignal): Promise<WorkspaceMutationReceiptV1> {
    const { command, native } = await this.#binding(request, "lookup", signal);
    if (command.operation === "import") {
      const saved = await this.dependencies.evidence.getImport?.(native.operation_id);
      return saved ? this.#receipt(saved, native) : this.#retained(native);
    }
    const observation=await this.dependencies.native.lookup(native,signal);
    if(observation.status!=="exact-effect-proof")return this.#receipt(observation,native);
    const completed=await this.dependencies.evidence.getCompletion(native.operation_id);
    if(!completed)return this.#retained(native);
    const expected=this.#receipt({...observation,status:"committed"},native);
    return canonicalCreationValue(completed)===canonicalCreationValue(expected)?expected:this.#retained(native);
  }

  async execute(request: WorkspaceHostRequest, signal: AbortSignal): Promise<unknown> {
    const recoveringImport = request.reconcile_import === true;
    if (recoveringImport) {
      const prior = await this.#binding(request, "lookup", signal);
      if (prior.command.operation !== "import") throw Error("workspace_operation_conflict");
      const saved = await this.dependencies.evidence.getImport?.(prior.native.operation_id);
      if (saved) return this.#receipt(saved, prior.native);
      if (!await this.dependencies.evidence.hasPendingImport?.(prior.native.operation_id)) return this.#retained(prior.native);
      if (this.dependencies.now() >= Date.parse(prior.original.grant.expires_at)) {
        const denied = await this.dependencies.evidence.denyPendingImport?.(prior.native.operation_id, prior.native.binding_sha256);
        return denied ? this.#receipt(denied, prior.native) : this.#retained(prior.native);
      }
    }
    const { command, original, native, admission_sha256 } = await this.#binding(request, recoveringImport ? "resume-import" : "execute", signal);
    const files = this.dependencies.files;
    const scoped = { scope: original.scope, relative_path: command.path, max_bytes: original.grant.max_bytes, signal };
    const revalidate = async () => {
      try {
        const current = await this.#binding(request, recoveringImport ? "resume-import" : "commit", signal);
        if (current.admission_sha256 !== admission_sha256 || canonicalCreationValue(current.native) !== canonicalCreationValue(native)) throw Error("changed");
      } catch (error) {
        if (isWorkspaceRead(command)) {
          const code = workspaceReadFailureCode(error);
          if (code !== "workspace_operation_outcome_unknown") throw Error(code);
        }
        throw Error("workspace_authority_changed");
      }
    };
    if(!["list","stat","read","search","import"].includes(command.operation)){
      const previous=await this.dependencies.native.lookup(native,signal);
      if(previous.status!=="missing"){
        if(previous.status==="conflict"||previous.status==="denied")return this.#receipt(previous,native);
        const receipt=await this.#complete(await this.dependencies.native.reconcile(native,revalidate,signal),native,command,revalidate,original.trial_setup);
        if(receipt.status==="committed")this.#invalidate(original.scope,command);
        return receipt;
      }
    }
    switch (command.operation) {
      case "list": {
        const parent = command.path === "" ? null : (await files.statRelative(scoped)).node.node_id;
        const page = await files.list({ scope: original.scope, parent_node_id: command.cursor === null ? parent : null, cursor: command.cursor }, { parent_path: command.path, allowsPath: path => workspacePathAllows(original.grant, path, "read") });
        await revalidate(); return page;
      }
      case "stat": {
        const stat = await files.statRelative(scoped);
        if (stat.node.kind === "directory" && !workspaceSubtreeAllows(original.grant, command.path, "read")) throw Error("workspace_not_authorized");
        const directory = stat.node.kind === "directory" ? await this.dependencies.native.digest({ ...native, path: command.path, source_kind: "directory", max_bytes: original.grant.max_bytes }, signal) : undefined;
        await revalidate(); return directory ? { ...stat, sha256: directory.sha256, byte_count: directory.byte_count } : stat;
      }
      case "read": {
        if (command.length > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
        const result = await files.readRelativeText({ ...scoped, offset: command.offset, length: command.length });
        await revalidate(); return result;
      }
      case "search": {
        const result = await files.searchRelative({ ...scoped, query: command.query, max_entries: command.max_entries, max_results: command.max_results, allowsPath: path => workspacePathAllows(original.grant, path, "read"), canTraverse: path => workspacePathCanTraverse(original.grant, path) });
        await revalidate(); return result;
      }
      case "import": {
        const evidence = this.dependencies.evidence;
        if (!evidence.getImport || !evidence.reserveImport || !evidence.finishImport) throw Error("workspace_import_unavailable");
        const saved = await evidence.getImport(native.operation_id);
        if (saved) return this.#receipt(saved, native);
        const stat = await files.statRelative(scoped);
        if (stat.sha256 !== command.expected_sha256 || stat.node.kind !== "file") {
          if (recoveringImport || !evidence.rejectUnstartedImport) throw Error("workspace_digest_conflict");
          await revalidate();
          signal.throwIfAborted();
          const receipt = await evidence.rejectUnstartedImport(native.operation_id, admission_sha256);
          return receipt ? this.#receipt(receipt, native) : this.#retained(native);
        }
        if (stat.node.size === undefined || stat.node.size > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
        await revalidate();
        if (!recoveringImport && !await evidence.reserveImport(native.operation_id)) return this.#retained(native);
        const reference=/\.(json|txt|md|srt)$/iu.test(command.path)?files.referenceJson.bind(files):/\.(pdf|docx)$/iu.test(command.path)?files.referenceDocument.bind(files):files.reference.bind(files);
        const value = await reference({ scope: original.scope, node_id: stat.node.node_id, task_id: original.grant.task_id }, { expectedSha256: command.expected_sha256, maxBytes: original.grant.max_bytes, admit: revalidate });
        if (value.resource.digest !== command.expected_sha256 || value.resource.task_id !== original.grant.task_id) throw Error("workspace_digest_conflict");
        await revalidate();
        const receipt = this.#receipt({ schema_version: 1, operation_id: native.operation_id, binding_sha256: native.binding_sha256,
          status: "committed", sha256: value.resource.digest, byte_count: stat.node.size, ...value }, native);
        await evidence.finishImport(native.operation_id, receipt);
        return receipt;
      }
      case "export": {
        if (!this.dependencies.resources || command.resource.task_id !== original.grant.task_id) throw Error("workspace_resource_not_owned");
        await this.#ensureDefaultOutput(command, original, native, revalidate, signal);
        const receipt = await this.dependencies.resources.withStream(command.resource, async source => {
          if (source.size > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
          return this.#receipt(await this.dependencies.native.mutate({ ...native, operation: "write", path: command.path, source_kind: "file", expected_sha256: null,
            max_bytes: original.grant.max_bytes, content: { byte_count: source.size, sha256: source.sha256, chunks: () => source.chunks } }, revalidate, signal), native);
        }, signal);
        if(receipt.status==="committed"){await revalidate();await this.dependencies.evidence.finishCompletion(native.operation_id,receipt);}
    if (receipt.status === "committed" || receipt.status === "retained") { this.#invalidate(original.scope, command); }
        return receipt;
      }
      default: break;
    }
    await this.#ensureDefaultOutput(command, original, native, revalidate, signal);
    let text: string | undefined;
    if (command.operation === "patch") {
      const before = await files.readRelativeText({ ...scoped, offset: 0, length: 262144 });
      if (before.sha256 !== command.expected_sha256 || before.total_bytes !== before.byte_length) throw Error("workspace_digest_conflict");
      text = applyWorkspaceTextPatch(before.text, command.edits);
    } else if (command.operation === "write") text = command.text;
    if (text !== undefined && Buffer.byteLength(text) > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
    const mutation: NativeWorkspaceMutation = { ...native,
      ...(original.trial_setup?{trial_setup:original.trial_setup}:{}),...(original.trial_setup_guard?{trial_setup_guard:original.trial_setup_guard}:{}),
      ...(["move","trash","restore"].includes(command.operation)&&"source_kind" in command&&command.source_kind==="file"?{history_owner:{session_id:request.session_id,task_id:original.grant.task_id,action_id:request.action_id,command_sha256:hash(command)}}:{}), operation: command.operation === "patch" ? "write" : command.operation,
      max_bytes: original.grant.max_bytes, path: command.path, source_kind: "source_kind" in command ? command.source_kind : command.operation === "mkdir" ? "directory" : "file",
      expected_sha256: "expected_sha256" in command ? command.expected_sha256 : null,
      ...("destination" in command ? { destination: command.destination } : {}),
      ...("trash_operation_id" in command ? { trash_operation_id: command.trash_operation_id, destination: command.path } : {}), ...(text === undefined ? {} : { text }) };
    const receipt = await this.#complete(await this.dependencies.native.mutate(mutation, revalidate, signal),native,command,revalidate,original.trial_setup);
    if (receipt.status === "committed" || receipt.status === "retained") { this.#invalidate(original.scope, command); }
    return receipt;
  }
  async #ensureDefaultOutput(command: WorkspaceCommandV1, owner: WorkspaceHostBinding, binding: NativeWorkspaceBinding, admit: () => Promise<void>, signal: AbortSignal) {
    const prefix = `onepix-output/${owner.grant.task_id}`;
    const target = "destination" in command ? command.destination : command.path;
    if (!target.startsWith(`${prefix}/`)) return;
    for (const path of ["onepix-output", prefix]) {
      const kind = await this.dependencies.files.workspacePathKind(owner.scope, path, signal);
      if (kind === "directory") continue;
      if (kind !== "missing") throw Error("workspace_output_conflict");
      const operation_id = hash({ operation_id: binding.operation_id, infrastructure_directory: path });
      const binding_sha256 = hash({ original_binding: binding.binding_sha256, infrastructure_directory: path });
      const input = { ...binding, operation_id, binding_sha256, operation: "mkdir" as const, source_kind: "directory" as const, path, expected_sha256: null, max_bytes: 0 };
      const receipt = this.#receipt(await this.dependencies.native.mutate(input, admit, signal), input);
      if (receipt.status !== "committed" && receipt.status !== "conflict") throw Error("workspace_output_unavailable");
      this.dependencies.files.invalidatePaths(owner.scope, [path]);
      this.dependencies.changed?.(owner.scope, [path]);
      if (await this.dependencies.files.workspacePathKind(owner.scope, path, signal) !== "directory") throw Error("workspace_output_conflict");
    }
  }
  async #complete(value:NativeWorkspaceCompletion,native:NativeWorkspaceBinding,command:WorkspaceCommandV1,admit:()=>Promise<void>,setup?:NativeWorkspaceSetupDescriptor) {
    const {history_witness,setup_witness,...publicValue}=value,receipt=this.#receipt(publicValue,native);
    if(setup_witness&&(!setup||history_witness||receipt.status!=="committed"))throw Error("workspace_native_outcome_unknown");
    if(receipt.status==="committed"){
      const historical=["move","trash","restore"].includes(command.operation)&&"source_kind" in command&&command.source_kind==="file";
      if(historical&&!history_witness)throw Error("workspace_native_outcome_unknown");
      if(history_witness){const witness=nativeWorkspaceHistoryWitnessSchema.parse(history_witness);if(witness.operation_id!==native.operation_id||witness.binding_sha256!==native.binding_sha256)throw Error("workspace_native_outcome_unknown");}
      if(setup){
        const witness=nativeWorkspaceSetupWitnessSchema.parse(setup_witness);
        if(command.operation!=="mkdir"||witness.path!==setup.path||witness.root_identity!==native.root_identity||witness.custody.operation_id!==native.operation_id||witness.custody.binding_sha256!==native.binding_sha256||receipt.sha256!==null||receipt.byte_count!==0)throw Error("workspace_native_outcome_unknown");
      }
      await admit();await this.dependencies.evidence.finishCompletion(native.operation_id,receipt,history_witness,setup_witness);
    }
    return receipt;
  }
  #invalidate(scope: WorkspaceFileScopeV1, command: WorkspaceCommandV1): void {
    const paths = command.operation === "copy" ? [command.destination] : "destination" in command ? [command.path, command.destination] : [command.path];
    this.dependencies.files.invalidatePaths(scope, paths);
    this.dependencies.changed?.(scope, paths);
  }
  #retained(binding: NativeWorkspaceBinding): WorkspaceMutationReceiptV1 {
    return { schema_version: 1, operation_id: binding.operation_id, binding_sha256: binding.binding_sha256, status: "retained", sha256: null, byte_count: 0 };
  }
  #receipt(value: unknown, binding: NativeWorkspaceBinding): WorkspaceMutationReceiptV1 {
    const receipt = workspaceMutationReceiptSchema.parse(value);
    if (receipt.operation_id !== binding.operation_id || receipt.binding_sha256 !== binding.binding_sha256) throw Error("workspace_receipt_mismatch");
    return receipt;
  }
}

export function applyWorkspaceTextPatch(text: string, edits: Extract<WorkspaceCommandV1, { operation: "patch" }>["edits"]): string {
  // Patch offsets address the original JS string, unlike workspace.read byte offsets.
  // Keep mixed-ending files literal and preserve CRLF conventions in Windows files.
  const crlf = text.includes("\r\n") && !/(?<!\r)\n|\r(?!\n)/u.test(text);
  const boundary = (index: number) => Number.isSafeInteger(index) && index >= 0 && index <= text.length &&
    !(text[index - 1] === "\r" && text[index] === "\n") &&
    !(text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff);
  let cursor = 0;
  let bytes = 0;
  const parts: string[] = [];
  for (const edit of edits) {
    if (edit.start < cursor || edit.end < edit.start || !boundary(edit.start) || !boundary(edit.end) || !edit.text.isWellFormed()) {
      throw Error("workspace_patch_conflict");
    }
    const prefix = text.slice(cursor, edit.start);
    const replacement = crlf ? edit.text.replace(/(?<!\r)\n/gu, "\r\n") : edit.text;
    bytes += Buffer.byteLength(prefix) + Buffer.byteLength(replacement);
    if (bytes > 262144) throw Error("workspace_byte_budget_exhausted");
    parts.push(prefix, replacement);
    cursor = edit.end;
  }
  const suffix = text.slice(cursor);
  if (bytes + Buffer.byteLength(suffix) > 262144) throw Error("workspace_byte_budget_exhausted");
  parts.push(suffix);
  return parts.join("");
}
