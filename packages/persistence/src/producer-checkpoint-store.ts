import { z } from "zod";
import { createHash } from "node:crypto";
import { producerCheckpointCaptureSchema, type ProducerCheckpointCapture, type ProducerCheckpointCaptureStore } from "@onepix/application";
import { taskIdSchema, sha256Schema } from "@onepix/domain";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "producer-checkpoints-v1";
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const key = (taskId: string, checkpointDigest: string) => JSON.stringify([taskIdSchema.parse(taskId), sha256Schema.parse(checkpointDigest)]);
function validate(raw: unknown) {
  const value = producerCheckpointCaptureSchema.parse(raw);
  if (digest(value.checkpoint) !== value.checkpoint_digest) throw Error("producer_checkpoint_digest_mismatch");
  return value;
}
/** Protected immutable publication with existing record guards and JSON byte limits. */
export class FileProducerCheckpointStore implements ProducerCheckpointCaptureStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(taskId: string, checkpointDigest: string) {
    return readAgentRecord(this.root, namespace, key(taskId, checkpointDigest), validate, value => key(value.producer.task_id, value.checkpoint_digest));
  }
  async getFinal(taskId: string) {
    const id=taskIdSchema.parse(taskId);
    const pointer=await readAgentRecord(this.root,"producer-final-checkpoints-v1",id,value=>z.object({task_id:taskIdSchema,checkpoint_digest:sha256Schema}).strict().parse(value),value=>value.task_id);
    if(!pointer)return undefined;
    const capture=await this.get(id,pointer.checkpoint_digest);
    if(!capture||capture.checkpoint.completed_stage!=="finalize")throw Error("producer_final_checkpoint_missing");
    return capture;
  }
  async save(raw: ProducerCheckpointCapture) {
    const value = validate(raw), id = key(value.producer.task_id, value.checkpoint_digest);
    const result=await withAgentRecordLease(this.root, namespace, id, async () => {
      const previous = await this.get(value.producer.task_id, value.checkpoint_digest);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("producer_checkpoint_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, id, value);
      return value;
    });
    if(value.checkpoint.completed_stage==="finalize")await withAgentRecordLease(this.root,"producer-final-checkpoints-v1",value.producer.task_id,async()=>{
      const existing=await this.getFinal(value.producer.task_id);
      if(existing&&existing.checkpoint_digest!==value.checkpoint_digest)throw Error("producer_final_checkpoint_conflict");
      if(!existing)await writeAgentRecord(this.root,"producer-final-checkpoints-v1",value.producer.task_id,{task_id:value.producer.task_id,checkpoint_digest:value.checkpoint_digest});
    });
    return result;
  }
}
