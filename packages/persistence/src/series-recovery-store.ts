import { resourceRefSchema, taskIdSchema, type ResourceRef } from "@onepix/domain";
import { z } from "zod";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";

const namespace = "series-runs-v1";
const key = (taskId: string) => `series_recovery_${taskId}`;
const recordSchema = z.object({
  original_task_id: taskIdSchema,
  approval: resourceRefSchema,
}).strict().refine(value => value.approval.task_id === value.original_task_id);

/** Only the native resume entry can reserve a successor for a terminal series. */
export class FileSeriesRecoveryStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  load(originalTaskId: string) {
    const id = taskIdSchema.parse(originalTaskId);
    return readCreationContextEvidence(this.root, namespace, key(id), value => recordSchema.parse(value), value => key(value.original_task_id));
  }

  async retain(originalTaskId: string, approval: ResourceRef, authorize: () => Promise<void>) {
    const record = recordSchema.parse({ original_task_id: originalTaskId, approval });
    const id = key(record.original_task_id);
    await withAgentRecordLease(this.root, namespace, id, async () => {
      await authorize();
      const current = await this.load(originalTaskId);
      if (current) {
        if (canonicalAgentJson(current) !== canonicalAgentJson(record)) throw Error("series_recovery_approval_conflict");
        return;
      }
      await writeAgentRecord(this.root, namespace, id, record, {
        check: authorize,
        assertActive: () => undefined,
      }, { createOnly: true });
    });
  }
}
