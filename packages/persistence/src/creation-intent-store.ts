import { creationIntentGrantSchema, type CreationIntentGrantV2 } from "@onepix/agent-contracts";
import { canonicalAgentJson, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
import { readCreationContextEvidence } from "./creation-context-evidence-file.js";
const namespace = "creation-intents-v2";
/** New explicit scope is immutable evidence; initialization and old admissions remain untouched. */
export class FileCreationIntentStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(id: string) {
    return readCreationContextEvidence(this.root, namespace, id, value => creationIntentGrantSchema.parse(value), value => value.operation_id);
  }
  async save(raw: CreationIntentGrantV2) {
    const value = creationIntentGrantSchema.parse(raw);
    return withAgentRecordLease(this.root, namespace, value.operation_id, async () => {
      const previous = await this.get(value.operation_id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("creation_intent_identity_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.operation_id, value);
      return value;
    });
  }
}
