import { z } from "zod";
import { taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";
import { creationAdmissionSchema, type CreationAdmissionStore, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "creation-admissions-v2";
const taskNamespace = "creation-task-admissions-v2";
const taskBindingSchema = z.object({schema_version:z.literal(1),task_id:taskIdSchema,
  task_session_id:taskSessionIdSchema,operation_id:z.string().min(1).max(128),identity_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();
export class FileCreationAdmissionStore implements CreationAdmissionStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(id: string) {
    return readCreationContextEvidence(this.root, namespace, id, value => creationAdmissionSchema.parse(value), value => value.operation_id);
  }
  private binding(taskId: string) {
    return readAgentRecord(this.root,taskNamespace,taskId,value=>taskBindingSchema.parse(value),value=>value.task_id);
  }
  async getForTask(taskId: string) {
    const binding = await this.binding(taskId);
    if (!binding) return undefined;
    const admission = await this.get(binding.operation_id);
    if (!admission || !["stage","series_child"].includes(admission.source.kind) || admission.task_id !== binding.task_id ||
        admission.task_session_id !== binding.task_session_id || admission.identity_digest !== binding.identity_digest) throw Error("admission_task_binding_incomplete");
    return admission;
  }
  async save(raw: CreationAdmissionV2) {
    const value = creationAdmissionSchema.parse(raw);
    const saveRecord = () => withAgentRecordLease(this.root, namespace, value.operation_id, async () => {
      const previous = await this.get(value.operation_id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("admission_identity_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.operation_id, value);
      return value;
    });
    if (!["stage","series_child"].includes(value.source.kind)) return saveRecord();
    return withAgentRecordLease(this.root, taskNamespace, value.task_id, async () => {
      const binding = taskBindingSchema.parse({schema_version:1,task_id:value.task_id,task_session_id:value.task_session_id,
        operation_id:value.operation_id,identity_digest:value.identity_digest});
      const previous = await this.binding(value.task_id);
      if (previous && canonicalAgentJson(previous) !== canonicalAgentJson(binding)) throw Error("admission_task_identity_conflict");
      // The immutable record precedes its index; a partial write cannot resolve.
      // Replaying that exact record repairs the index before metadata is exposed.
      const result = await saveRecord();
      if (!previous) await writeAgentRecord(this.root,taskNamespace,value.task_id,binding);
      return result;
    });
  }
}
