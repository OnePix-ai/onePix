import { nativeFileIdentitySchema } from "@onepix/domain";
import { z } from "zod";
import { taskIdSchema, taskSessionIdSchema, projectIdSchema } from "@onepix/domain";
import { workspaceMutationReceiptSchema, workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { canonicalAgentJson, readSourceAgentRecord, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const prefixes = z.array(z.union([z.literal(""), workspaceRelativePathSchema])).max(32);
export const workspaceOwnerSchema = z.object({
  schema_version: z.literal(2), session_id: taskSessionIdSchema,
  original_sha256: z.string().regex(/^[a-f0-9]{64}$/u), source: z.enum(["initialization", "admission"]),
  source_operation_id: z.string().min(1).max(128), task_id: taskIdSchema,
  root_id: z.string().regex(/^[a-z][a-z0-9_]{1,127}$/u), root_identity: nativeFileIdentitySchema, root_revision: z.number().int().nonnegative(),
  scope: z.discriminatedUnion("kind", [z.object({ kind: z.literal("global") }).strict(), z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict()]),
  created_at: z.iso.datetime(), writable_prefixes: prefixes, revision: z.number().int().nonnegative(), revoked: z.boolean(), source_read_revoked: z.boolean().optional(),
}).strict();
export type WorkspaceOwnerV1 = z.infer<typeof workspaceOwnerSchema>;
const namespace = "workspace-owners-v2";
export class FileWorkspaceOwnerStore {
  constructor(readonly root: string) {}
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
  async updateGrant(id: string, expectedRevision: number, update: { writable_prefixes: string[]; revoked: boolean; source_read_revoked?: boolean }): Promise<WorkspaceOwnerV1> {
    const session = taskSessionIdSchema.parse(id);
    const parsed = z.object({ writable_prefixes: prefixes, revoked: z.boolean(), source_read_revoked: z.boolean().optional() }).strict().parse(update);
    return withAgentRecordLease(this.root, namespace, session, async () => {
      const previous = await this.get(session);
      if (!previous || previous.revision !== expectedRevision) throw Error("workspace_grant_conflict");
      const next = workspaceOwnerSchema.parse({ ...previous, ...parsed, revision: previous.revision + 1 });
      await writeAgentRecord(this.root, namespace, session, next);
      return next;
    });
  }
}

const operationEvidenceSchema = z.object({
  schema_version: z.literal(2), operation_id: z.string().regex(/^[a-f0-9]{64}$/u), session_id: taskSessionIdSchema,
  action_id: z.string().min(1).max(128), command_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  task_id: taskIdSchema, root_id: z.string().min(1).max(128), root_identity: nativeFileIdentitySchema, root_revision: z.number().int().nonnegative(),
  binding_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type WorkspaceOperationEvidence = z.infer<typeof operationEvidenceSchema>;
const completionSchema=z.object({schema_version:z.literal(2),id:z.string().regex(/^[a-f0-9]{64}:completion$/u),original:operationEvidenceSchema,receipt:workspaceMutationReceiptSchema}).strict();
const importEvidenceSchema = z.object({ operation_id: z.string().regex(/^[a-f0-9]{64}$/u), receipt: workspaceMutationReceiptSchema.nullable() }).strict();
/** Immutable original binding survives grant changes; this is evidence, not a second content store. */
export class FileWorkspaceOperationStore {
  constructor(readonly root: string) {}
  get(operationId: string): Promise<WorkspaceOperationEvidence | undefined> {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    return readSourceAgentRecord(this.root, "workspace-operations-v2", id, value => operationEvidenceSchema.parse(value), value => value.operation_id);
  }
  async getCompletion(operationId:string){
    const id=z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId)+":completion";
    const completion=await readSourceAgentRecord(this.root,"workspace-operations-v2",id,value=>completionSchema.parse(value),value=>value.id);
    if(!completion)return undefined;
    const original=await this.get(operationId);
    if(!original||canonicalAgentJson(original)!==canonicalAgentJson(completion.original))throw Error("workspace_completion_conflict");
    return completion.receipt;
  }
  async finishCompletion(operationId:string,raw:unknown):Promise<void>{
    const receipt=workspaceMutationReceiptSchema.parse(raw);
    if(receipt.operation_id!==operationId||receipt.status!=="committed")throw Error("workspace_completion_conflict");
    await withAgentRecordLease(this.root,"workspace-operations-v2",operationId,async()=>{
      const original=await this.get(operationId);if(!original||original.binding_sha256!==receipt.binding_sha256)throw Error("workspace_completion_conflict");
      const previous=await this.getCompletion(operationId);if(previous){if(canonicalAgentJson(previous)!==canonicalAgentJson(receipt))throw Error("workspace_completion_conflict");return;}
      const id=operationId+":completion";
      await writeAgentRecord(this.root,"workspace-operations-v2",id,completionSchema.parse({schema_version:2,id,original,receipt}),undefined,{createOnly:true});
    });
  }
  async getImport(operationId: string) {
    const id = z.string().regex(/^[a-f0-9]{64}$/u).parse(operationId);
    const value = await readSourceAgentRecord(this.root, "workspace-imports-v2", id, value => importEvidenceSchema.parse(value), value => value.operation_id);
    return value?.receipt ?? undefined;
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
