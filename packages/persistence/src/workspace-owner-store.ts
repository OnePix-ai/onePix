import { nativeFileIdentitySchema } from "@onepix/domain";
import { z } from "zod";
import { taskIdSchema, taskSessionIdSchema, projectIdSchema } from "@onepix/domain";
import { workspacePathPermissionsSchema, type WorkspacePathPermissionV1, workspaceMutationReceiptSchema, workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { canonicalAgentJson, readSourceAgentRecord, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const prefixes = z.array(z.union([z.literal(""), workspaceRelativePathSchema])).max(32);
export const workspaceOwnerSchema = z.object({
  schema_version: z.literal(2), session_id: taskSessionIdSchema,
  original_sha256: z.string().regex(/^[a-f0-9]{64}$/u), source: z.enum(["initialization", "admission"]),
  source_operation_id: z.string().min(1).max(128), task_id: taskIdSchema,
  root_id: z.string().regex(/^[a-z][a-z0-9_]{1,127}$/u), root_identity: nativeFileIdentitySchema, root_revision: z.number().int().nonnegative(),
  scope: z.discriminatedUnion("kind", [z.object({ kind: z.literal("global") }).strict(), z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict()]),
  created_at: z.iso.datetime(), writable_prefixes: prefixes, revision: z.number().int().nonnegative(), revoked: z.boolean(), source_read_revoked: z.boolean().optional(), path_permissions: workspacePathPermissionsSchema.optional(),
}).strict();
export type WorkspaceOwnerV1 = z.infer<typeof workspaceOwnerSchema>;
const namespace = "workspace-owners-v2";
export class FileWorkspaceOwnerStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(id: string): Promise<WorkspaceOwnerV1 | undefined> {
    const session = taskSessionIdSchema.parse(id);
    return readSourceAgentRecord(this.root, namespace, session, value => workspaceOwnerSchema.parse(value), value => value.session_id);
  }
  async create(raw: unknown): Promise<WorkspaceOwnerV1> {
    const value = workspaceOwnerSchema.parse(raw);
    if (value.revision !== 0 || value.revoked || value.source_read_revoked) throw Error("workspace_owner_conflict");
    return withAgentRecordLease(this.root, namespace, value.session_id, async () => {
      const previous = await this.get(value.session_id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("workspace_owner_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.session_id, value);
      return value;
    });
  }
  async updateGrant(id: string, expectedRevision: number, update: { writable_prefixes: string[]; revoked: boolean; source_read_revoked?: boolean; path_permissions?: WorkspacePathPermissionV1[] }): Promise<WorkspaceOwnerV1> {
    const session = taskSessionIdSchema.parse(id);
    const parsed = z.object({ writable_prefixes: prefixes, revoked: z.boolean(), source_read_revoked: z.boolean().optional(), path_permissions: workspacePathPermissionsSchema.optional() }).strict().parse(update);
    return withAgentRecordLease(this.root, namespace, session, async () => {
      const previous = await this.get(session);
      if (!previous || previous.revision !== expectedRevision) throw Error("workspace_grant_conflict");
      const next = workspaceOwnerSchema.parse({ ...previous, ...parsed, revision: previous.revision + 1 });
      await writeAgentRecord(this.root, namespace, session, next);
      return next;
    });
  }
}

const historyWitnessSchema=z.object({schema_version:z.literal(1),custody_root_identity:nativeFileIdentitySchema,custody_namespace_identity:nativeFileIdentitySchema,record_identity:nativeFileIdentitySchema,record_sha256:z.string().regex(/^[a-f0-9]{64}$/u),operation_id:z.string().regex(/^[a-f0-9]{64}$/u),binding_sha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
const historyDigest=z.string().regex(/^[a-f0-9]{64}$/u);
const setupOwnerSchema=z.object({session_id:z.string().min(1).max(128),task_id:z.string().min(1).max(128),action_id:z.string().min(1).max(128),command_sha256:historyDigest}).strict();

const setupId=z.string().min(1).max(128).refine(value=>!/[\u0000-\u001f\u007f]/u.test(value));
const nativeWorkspaceSetupDescriptorSchema=z.object({schema_version:z.literal(1),kind:z.literal("trial-directory-setup"),owner:setupOwnerSchema,trial_id:setupId,original_owner_digest:historyDigest,trial_action_id:setupId,trial_operation_id:setupId,candidate_sha256:historyDigest,page_sha256:historyDigest,path:z.string().min(1).max(4096)}).strict();
const nativeWorkspaceSetupWitnessSchema=z.object({schema_version:z.literal(1),kind:z.literal("directory-setup-witness"),custody:historyWitnessSchema,root_identity:nativeFileIdentitySchema,path:z.string().min(1).max(4096),target_identity:nativeFileIdentitySchema,parents:z.array(nativeFileIdentitySchema).max(32),parent_identity:nativeFileIdentitySchema}).strict();
const nativeWorkspaceSetupGuardSchema=z.object({schema_version:z.literal(1),kind:z.literal("trial-directory-setup-guard"),setup:nativeWorkspaceSetupDescriptorSchema,witness:nativeWorkspaceSetupWitnessSchema}).strict();

const operationEvidenceSchema = z.object({
  schema_version: z.literal(2), operation_id: z.string().regex(/^[a-f0-9]{64}$/u), session_id: taskSessionIdSchema,
  action_id: z.string().min(1).max(128), command_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  task_id: taskIdSchema, root_id: z.string().min(1).max(128), root_identity: nativeFileIdentitySchema, root_revision: z.number().int().nonnegative(),
  binding_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  trial_setup:nativeWorkspaceSetupDescriptorSchema.optional(),trial_setup_guard:nativeWorkspaceSetupGuardSchema.optional(),
}).strict();
export type WorkspaceOperationEvidence = z.infer<typeof operationEvidenceSchema>;
const completionSchema=z.object({schema_version:z.literal(2),id:z.string().regex(/^[a-f0-9]{64}:completion$/u),original:operationEvidenceSchema,receipt:workspaceMutationReceiptSchema,history_witness:historyWitnessSchema.optional(),setup_witness:nativeWorkspaceSetupWitnessSchema.optional()}).strict();
const importEvidenceSchema = z.object({ operation_id: z.string().regex(/^[a-f0-9]{64}$/u), receipt: workspaceMutationReceiptSchema.nullable() }).strict();
/** Immutable original binding survives grant changes; this is evidence, not a second content store. */
export class FileWorkspaceOperationStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(operationId: string): Promise<WorkspaceOperationEvidence | undefined> {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    return readSourceAgentRecord(this.root, "workspace-operations-v2", id, value => operationEvidenceSchema.parse(value), value => value.operation_id);
  }
  async getCompletionRecord(operationId:string){
    const id=z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId)+":completion";
    const completion=await readSourceAgentRecord(this.root,"workspace-operations-v2",id,value=>completionSchema.parse(value),value=>value.id);
    if(!completion)return undefined;
    const original=await this.get(operationId);
    if(!original||canonicalAgentJson(original)!==canonicalAgentJson(completion.original))throw Error("workspace_completion_conflict");
    return completion;
  }
  async getCompletion(operationId:string){return (await this.getCompletionRecord(operationId))?.receipt;}
  async finishCompletion(operationId:string,raw:unknown,history?:unknown,setup?:unknown):Promise<void>{
    const receipt=workspaceMutationReceiptSchema.parse(raw),history_witness=history===undefined?undefined:historyWitnessSchema.parse(history),setup_witness=setup===undefined?undefined:nativeWorkspaceSetupWitnessSchema.parse(setup);
    if(setup_witness&&(history_witness||setup_witness.custody.operation_id!==operationId||setup_witness.custody.binding_sha256!==receipt.binding_sha256||receipt.sha256!==null||receipt.byte_count!==0))throw Error("workspace_completion_conflict");
    if(history_witness&&(history_witness.operation_id!==operationId||history_witness.binding_sha256!==receipt.binding_sha256))throw Error("workspace_completion_conflict");
    if(receipt.operation_id!==operationId||receipt.status!=="committed")throw Error("workspace_completion_conflict");
    await withAgentRecordLease(this.root,"workspace-operations-v2",operationId,async()=>{
      const original=await this.get(operationId);if(!original||original.binding_sha256!==receipt.binding_sha256)throw Error("workspace_completion_conflict");
      if(Boolean(original.trial_setup)!==Boolean(setup_witness))throw Error("workspace_completion_conflict");
      if(setup_witness){const descriptor=original.trial_setup;if(!descriptor||descriptor.path!==setup_witness.path||original.root_identity!==setup_witness.root_identity||descriptor.owner.session_id!==original.session_id||descriptor.owner.task_id!==original.task_id||descriptor.owner.action_id!==original.action_id||descriptor.owner.command_sha256!==original.command_sha256)throw Error("workspace_completion_conflict");}
      const previous=await this.getCompletionRecord(operationId);if(previous){if(canonicalAgentJson(previous.receipt)!==canonicalAgentJson(receipt)||canonicalAgentJson(previous.history_witness??null)!==canonicalAgentJson(history_witness??null)||canonicalAgentJson(previous.setup_witness??null)!==canonicalAgentJson(setup_witness??null))throw Error("workspace_completion_conflict");return;}
      const id=operationId+":completion";
      await writeAgentRecord(this.root,"workspace-operations-v2",id,completionSchema.parse({schema_version:2,id,original,receipt,...(history_witness?{history_witness}:{}),...(setup_witness?{setup_witness}:{})}),undefined,{createOnly:true});
    });
  }
  async getImport(operationId: string) {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    const value = await readSourceAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
    return value?.receipt ?? undefined;
  }
  async hasPendingImport(operationId: string): Promise<boolean> {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    const record = await readSourceAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
    return record?.receipt === null;
  }
  async reserveImport(operationId: string): Promise<boolean> {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    return withAgentRecordLease(this.root, "workspace-imports-v2", id, async () => {
      const previous = await readAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
      if (previous) return false;
      if (!await this.get(id)) throw Error("workspace_operation_missing");
      await writeAgentRecord(this.root, "workspace-imports-v2", id, { operation_id: id, receipt: null });
      return true;
    });
  }
  /** Record a preflight conflict atomically with respect to reservation. A pending import may already have effects. */
  async rejectUnstartedImport(operationId: string, bindingDigest: string) {
    const id = historyDigest.parse(operationId), binding = historyDigest.parse(bindingDigest);
    return withAgentRecordLease(this.root, "workspace-imports-v2", id, async () => {
      const original = await this.get(id);
      if (original?.binding_sha256 !== binding) throw Error("workspace_import_conflict");
      const slot = await readAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
      if (slot) return slot.receipt ?? undefined;
      const receipt = workspaceMutationReceiptSchema.parse({
        schema_version: 1, operation_id: id, binding_sha256: binding, status: "conflict", sha256: null, byte_count: 0,
      });
      await writeAgentRecord(this.root, "workspace-imports-v2", id, { operation_id: id, receipt }, undefined, { createOnly: true });
      return receipt;
    });
  }
  /** Close the exact expired reservation. A completion that won the race remains authoritative. */
  async denyPendingImport(operationId: string, bindingDigest: string) {
    const id = historyDigest.parse(operationId), binding = historyDigest.parse(bindingDigest);
    return withAgentRecordLease(this.root, "workspace-imports-v2", id, async () => {
      const original = await this.get(id);
      const slot = await readAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
      if (!slot || original?.binding_sha256 !== binding) throw Error("workspace_import_conflict");
      if (slot.receipt) return slot.receipt;
      const receipt = workspaceMutationReceiptSchema.parse({
        schema_version: 1, operation_id: id, binding_sha256: binding, status: "denied", sha256: null, byte_count: 0,
      });
      await writeAgentRecord(this.root, "workspace-imports-v2", id, { operation_id: id, receipt });
      return receipt;
    });
  }
  async finishImport(operationId: string, raw: unknown): Promise<void> {
    const value = importEvidenceSchema.parse({ operation_id: operationId, receipt: raw });
    if (value.receipt?.operation_id !== operationId || value.receipt.status !== "committed" || !value.receipt.resource) throw Error("workspace_import_conflict");
    await withAgentRecordLease(this.root, "workspace-imports-v2", operationId, async () => {
      const original = await this.get(operationId);
      if (!original || original.binding_sha256 !== value.receipt!.binding_sha256 || original.task_id !== value.receipt!.resource!.task_id) throw Error("workspace_import_conflict");
      const previous = await readAgentRecord(this.root, "workspace-imports-v2", operationId, value => importEvidenceSchema.parse(value), value => value.operation_id);
      if (!previous || (previous.receipt && canonicalAgentJson(previous) !== canonicalAgentJson(value))) throw Error("workspace_import_conflict");
      await writeAgentRecord(this.root, "workspace-imports-v2", operationId, value);
    });
  }
  async create(raw: WorkspaceOperationEvidence): Promise<WorkspaceOperationEvidence> {
    const value = operationEvidenceSchema.parse(raw);
    return withAgentRecordLease(this.root, "workspace-operations-v2", value.operation_id, async () => {
      const previous = await this.get(value.operation_id);
      if (previous) {
        const { binding_sha256: _before, ...original } = previous;
        const { binding_sha256: _after, ...candidate } = value;
        if (canonicalAgentJson(original) !== canonicalAgentJson(candidate)) throw Error("workspace_operation_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, "workspace-operations-v2", value.operation_id, value,undefined,{createOnly:true});
      return value;
    });
  }
}
