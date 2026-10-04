import { createHash } from "node:crypto";
import { compositionPreparationSchema, compositionPreparedScenesSchema, type CompositionPreparation, type CompositionPreparedScenes, type CompositionPreparationStore } from "@onepix/application";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "composition-preparations-v1";
const idSchema = compositionPreparedScenesSchema.shape.id;
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
export class FileCompositionPreparationStore implements CompositionPreparationStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  get(id: string) { return readAgentRecord(this.root, namespace, idSchema.parse(id), value => compositionPreparationSchema.parse(value), value => value.id); }
  getScenes(id: string) { return readAgentRecord(this.root, namespace, `scenes:${idSchema.parse(id)}`, value => compositionPreparedScenesSchema.parse(value), value => `scenes:${value.id}`); }
  async save(raw: CompositionPreparation) {
    const value = compositionPreparationSchema.parse(raw);
    return withAgentRecordLease(this.root, namespace, value.id, async () => {
      const previous = await this.get(value.id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("composition_preparation_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.id, value); return value;
    });
  }
  async saveScenes(raw: CompositionPreparedScenes) {
    const value = compositionPreparedScenesSchema.parse(raw), key = `scenes:${value.id}`;
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const parent = await this.get(value.id);
      if (!parent || digest(parent) !== value.preparation_digest || value.manifests.some(scene => scene.ref.task_id !== parent.origin.task_id)) throw Error("composition_prepared_scenes_parent_mismatch");
      const previous = await this.getScenes(value.id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("composition_prepared_scenes_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, key, value); return value;
    });
  }
}
