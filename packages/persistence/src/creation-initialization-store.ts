import { readCreationContextEvidence } from "./creation-context-evidence-file.js";
import { creationInitializationSchema, type CreationInitializationV1, type CreationInitializationStore } from "@onepix/agent-contracts";
import { canonicalAgentJson, writeAgentRecord, withAgentRecordLease } from "./agent-record-file.js";
const namespace = "creation-initializations-v1";
export class FileCreationInitializationStore implements CreationInitializationStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }
  get(id: string) {
    return readCreationContextEvidence(this.root, namespace, id, value => creationInitializationSchema.parse(value), value => value.task_session_id);
  }
  async save(raw: CreationInitializationV1) {
    const value = creationInitializationSchema.parse(raw);
    return withAgentRecordLease(this.root, namespace, value.task_session_id, async () => {
      const previous = await this.get(value.task_session_id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("initialization_identity_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.task_session_id, value);
      return value;
    });
  }
}
