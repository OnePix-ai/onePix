import { createHash } from "node:crypto";
import { canonicalCreationValue } from "@onepix/application";
import { workspaceCommandSchema, workspaceDirectoryGrantSchema, workspaceGrantAllows, workspaceMutationReceiptSchema, type WorkspaceCommandV1, type WorkspaceDirectoryGrantV1, type WorkspaceMutationReceiptV1 } from "@onepix/agent-contracts";
import type { FileWorkspaceOperationStore, TaskResourceStore } from "@onepix/persistence";
import type { WorkspaceFileScopeV1 } from "@onepix/contracts";
import type { ProjectFileService } from "./project-file-service.js";

export interface WorkspaceHostRequest {
  readonly session_id: string;
  readonly action_id: string;
  readonly command: unknown;
}
/** Loaded from original app-owned session/action/task/grant JSON, never Utility-authored. */
export interface WorkspaceHostBinding {
  readonly scope: WorkspaceFileScopeV1;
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
export interface NativeWorkspaceMutation extends NativeWorkspaceBinding {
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
  mutate(input: NativeWorkspaceMutation, admit: () => Promise<void>, signal: AbortSignal): Promise<WorkspaceMutationReceiptV1>;
  lookup(input: NativeWorkspaceBinding, signal: AbortSignal): Promise<NativeWorkspaceObservation>;
  reconcile(input:NativeWorkspaceBinding,admit:()=>Promise<void>,signal:AbortSignal):Promise<WorkspaceMutationReceiptV1>;
  digest(input: NativeWorkspaceBinding & { path: string; source_kind: "directory"; max_bytes: number }, signal: AbortSignal): Promise<{ sha256: string; byte_count: number }>;
}
interface Dependencies {
  readonly authenticate: (request: WorkspaceHostRequest, phase: "execute" | "commit" | "lookup", signal: AbortSignal) => Promise<WorkspaceHostBinding>;
  readonly resources?: Pick<TaskResourceStore, "withStream">;
  readonly evidence: Pick<FileWorkspaceOperationStore, "get" | "create" | "getCompletion" | "finishCompletion"> & Partial<Pick<FileWorkspaceOperationStore, "getImport" | "reserveImport" | "finishImport">>;
  readonly files: ProjectFileService;
  readonly native: NativeWorkspacePort;
  readonly changed?: (scope: WorkspaceFileScopeV1, paths: readonly string[]) => void;
  readonly now: () => number;
}
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");

export class WorkspaceHost {
  constructor(private readonly dependencies: Dependencies) {}

  async #binding(request: WorkspaceHostRequest, phase: "execute" | "commit" | "lookup", signal: AbortSignal) {
    signal.throwIfAborted();
    const command = workspaceCommandSchema.parse(request.command);
    const original = await this.dependencies.authenticate({ ...request, command }, phase, signal);
    const grant = workspaceDirectoryGrantSchema.parse(original.grant);
    if (grant.session_id !== request.session_id || grant.root_id !== command.root_id || !/^[a-f0-9]{64}$/u.test(original.operation_id)) throw Error("workspace_not_authorized");
    if (phase !== "lookup" && !workspaceGrantAllows(grant, command, this.dependencies.now())) throw Error("workspace_not_authorized");
    const root = await this.dependencies.files.workspaceRoot(original.scope);
    if (grant.root_identity !== root.root_identity || grant.root_revision !== root.revision) throw Error("workspace_root_changed");
    const admission_sha256 = hash({ original, command });
    const proposed = { schema_version: 2 as const, operation_id: original.operation_id, session_id: request.session_id, action_id: request.action_id,
      command_sha256: hash(command), task_id: grant.task_id, root_id: grant.root_id, root_identity: grant.root_identity, root_revision: grant.root_revision, binding_sha256: admission_sha256 };
    const evidence = phase === "execute" ? await this.dependencies.evidence.create(proposed) : await this.dependencies.evidence.get(original.operation_id);
    if (!evidence) throw Error("workspace_operation_missing");
    const { binding_sha256, ...saved } = evidence;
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
    const { command, original, native, admission_sha256 } = await this.#binding(request, "execute", signal);
    const files = this.dependencies.files;
    const scoped = { scope: original.scope, relative_path: command.path, max_bytes: original.grant.max_bytes, signal };
    const revalidate = async () => {
      try {
        const current = await this.#binding(request, "commit", signal);
        if (current.admission_sha256 !== admission_sha256 || canonicalCreationValue(current.native) !== canonicalCreationValue(native)) throw Error("changed");
      } catch { throw Error("workspace_authority_changed"); }
    };
    if(!["list","stat","read","search","import"].includes(command.operation)){
      const previous=await this.dependencies.native.lookup(native,signal);
      if(previous.status!=="missing"){
        if(previous.status==="conflict"||previous.status==="denied")return this.#receipt(previous,native);
        const receipt=this.#receipt(await this.dependencies.native.reconcile(native,revalidate,signal),native);
        if(receipt.status==="committed"){await revalidate();await this.dependencies.evidence.finishCompletion(native.operation_id,receipt);this.#invalidate(original.scope,command);}
        return receipt;
      }
    }
    switch (command.operation) {
      case "list": {
        const parent = command.path === "" ? null : (await files.statRelative(scoped)).node.node_id;
        const page = await files.list({ scope: original.scope, parent_node_id: command.cursor === null ? parent : null, cursor: command.cursor });
        await revalidate(); return page;
      }
      case "stat": {
        const stat = await files.statRelative(scoped);
        const directory = stat.node.kind === "directory" ? await this.dependencies.native.digest({ ...native, path: command.path, source_kind: "directory", max_bytes: original.grant.max_bytes }, signal) : undefined;
        await revalidate(); return directory ? { ...stat, sha256: directory.sha256, byte_count: directory.byte_count } : stat;
      }
      case "read": {
        if (command.length > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
        const result = await files.readRelativeText({ ...scoped, offset: command.offset, length: command.length });
        await revalidate(); return result;
      }
      case "search": {
        const result = await files.searchRelative({ ...scoped, query: command.query, max_entries: command.max_entries, max_results: command.max_results });
        await revalidate(); return result;
      }
      case "import": {
        const evidence = this.dependencies.evidence;
        if (!evidence.getImport || !evidence.reserveImport || !evidence.finishImport) throw Error("workspace_import_unavailable");
        const saved = await evidence.getImport(native.operation_id);
        if (saved) return this.#receipt(saved, native);
        const stat = await files.statRelative(scoped);
        if (stat.sha256 !== command.expected_sha256 || stat.node.kind !== "file") throw Error("workspace_digest_conflict");
        if (stat.node.size === undefined || stat.node.size > original.grant.max_bytes) throw Error("workspace_byte_budget_exhausted");
        await revalidate();
        if (!await evidence.reserveImport(native.operation_id)) return this.#retained(native);
        const reference=/\.(pdf|docx)$/iu.test(command.path)?files.referenceDocument.bind(files):files.reference.bind(files);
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
    const mutation: NativeWorkspaceMutation = { ...native, operation: command.operation === "patch" ? "write" : command.operation,
      max_bytes: original.grant.max_bytes, path: command.path, source_kind: "source_kind" in command ? command.source_kind : command.operation === "mkdir" ? "directory" : "file",
      expected_sha256: "expected_sha256" in command ? command.expected_sha256 : null,
      ...("destination" in command ? { destination: command.destination } : {}),
      ...("trash_operation_id" in command ? { trash_operation_id: command.trash_operation_id, destination: command.path } : {}), ...(text === undefined ? {} : { text }) };
    const receipt = this.#receipt(await this.dependencies.native.mutate(mutation, revalidate, signal), native);
    if(receipt.status==="committed"){await revalidate();await this.dependencies.evidence.finishCompletion(native.operation_id,receipt);}
    if (receipt.status === "committed" || receipt.status === "retained") { this.#invalidate(original.scope, command); }
    return receipt;
  }
  async #ensureDefaultOutput(command: WorkspaceCommandV1, owner: WorkspaceHostBinding, binding: NativeWorkspaceBinding, admit: () => Promise<void>, signal: AbortSignal) {
    const prefix = `onepix-output/${owner.grant.task_id}`;
    const target = "destination" in command ? command.destination : command.path;
    if (!target.startsWith(`${prefix}/`)) return;
    for (const path of ["onepix-output", prefix]) {
      try { const stat = await this.dependencies.files.statRelative({ scope: owner.scope, relative_path: path }); if (stat.node.kind !== "directory") throw Error("workspace_output_conflict"); continue; }
      catch (error) { if (error instanceof Error && error.message === "workspace_output_conflict") throw error; }
      const operation_id = hash({ operation_id: binding.operation_id, infrastructure_directory: path });
      const binding_sha256 = hash({ original_binding: binding.binding_sha256, infrastructure_directory: path });
      const input = { ...binding, operation_id, binding_sha256, operation: "mkdir" as const, source_kind: "directory" as const, path, expected_sha256: null, max_bytes: 0 };
      const receipt = this.#receipt(await this.dependencies.native.mutate(input, admit, signal), input);
      if (receipt.status !== "committed" && receipt.status !== "conflict") throw Error("workspace_output_unavailable");
      this.dependencies.files.invalidatePaths(owner.scope, [path]);
      this.dependencies.changed?.(owner.scope, [path]);
      const stat = await this.dependencies.files.statRelative({ scope: owner.scope, relative_path: path });
      if (stat.node.kind !== "directory") throw Error("workspace_output_conflict");
    }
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
  let cursor = 0;
  const parts: string[] = [];
  for (const edit of edits) {
    if (edit.start < cursor || edit.end < edit.start || edit.end > text.length) throw Error("workspace_patch_conflict");
    parts.push(text.slice(cursor, edit.start), edit.text); cursor = edit.end;
  }
  parts.push(text.slice(cursor));
  const result = parts.join("");
  if (Buffer.byteLength(result) > 262144) throw Error("workspace_byte_budget_exhausted");
  return result;
}
