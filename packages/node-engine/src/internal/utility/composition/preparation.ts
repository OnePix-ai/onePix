import { compositionOriginSchema, compositionPreparationRequestSchema, compositionPreparationSchema, type CompositionPreparationStore } from "@onepix/application";
import { creationCompositionInputSchema } from "@onepix/pipelines/creation-composition";
import { compositionDigest } from "../media/creation-composition-authority.js";
import { creationCompositionExecutionIntent } from "../media/creation-composition-execution.js";

/** Preallocated IDs and immutable choices only. The original entry still must admit the request. */
export class DesktopCompositionPreparation {
  readonly store: CompositionPreparationStore;
  constructor(store: CompositionPreparationStore) { this.store = store; }
  async prepare(raw: unknown) {
    const request = compositionPreparationRequestSchema.parse(raw);
    const { id, task_id, task_session_id, operation_id, scope, document, variant, styles, origins } = request;
    const origin = compositionOriginSchema.parse({ schema_version: 1, kind: "creation.compose.origin", task_id, task_session_id, operation_id, scope,
      work: { id: document.id, revision: document.revision, digest: compositionDigest(document) }, pipeline: { id: "creation.compose", version: "1.0.0" }, intent: creationCompositionExecutionIntent(id) });
    await this.store.save({ schema_version: 1, id, origin, variant, styles, origins });
    return this.get(id);
  }
  async get(id: string) {
    const preparation = compositionPreparationSchema.parse(await this.store.get(id));
    if (preparation.id !== id || compositionDigest(preparation.origin.intent) !== compositionDigest(creationCompositionExecutionIntent(id))) throw Error("composition_preparation_intent_mismatch");
    const input = creationCompositionInputSchema.parse({ schema_version: 1, intent: preparation.origin.intent, expected_owner_digest: compositionDigest(preparation.origin) });
    return { preparation, input };
  }
}
