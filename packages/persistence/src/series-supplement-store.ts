import { resourceRefSchema, taskIdSchema, type ResourceRef } from "@onepix/domain";
import { z } from "zod";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";

const namespace = "series-runs-v1";
const key = (taskId: string) => `series_supplement_result_${taskId}`;
const recordSchema = z.object({
  schema_version: z.literal(1),
  original_task_id: taskIdSchema,
  result: resourceRefSchema,
}).strict().refine(value => value.result.task_id === value.original_task_id);

/** The result is an independent, create-only reference under the original series namespace. */
export class FileSeriesSupplementStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  load(taskId: string) {
    const id = taskIdSchema.parse(taskId);
    return readCreationContextEvidence(this.root, namespace, key(id), value => recordSchema.parse(value), value => key(value.original_task_id));
  }

  async retain(taskId: string, result: ResourceRef, authorize: () => Promise<void>) {
    const value = recordSchema.parse({ schema_version: 1, original_task_id: taskId, result });
    const id = key(value.original_task_id);
    await withAgentRecordLease(this.root, namespace, id, async () => {
      await authorize();
      const existing = await this.load(taskId);
      if (existing) {
        if (canonicalAgentJson(existing) !== canonicalAgentJson(value)) throw Error("series_supplement_result_conflict");
        return;
      }
      await writeAgentRecord(this.root, namespace, id, value, {
        check: authorize,
        assertActive: () => undefined,
      }, { createOnly: true });
    });
  }
}
