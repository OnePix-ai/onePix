import { createHash } from "node:crypto";
import { canonicalCreationValue, compositionExecutionBudgetSchema, compositionExecutionIntentSchema, snapshotResourceAccessContext, snapshotResourceOwnerInput, type ArtifactStore, type CompositionExecutionIntent, type ResourceMutationContext } from "@onepix/application";
import { artifactRefSchema, resourceRefSchema, resourceRevisionRefSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import { stylePreviewTaskAdmissionSchema, type StylePreviewTaskAdmission } from "@onepix/library-management";
import { compositionSourceEvidenceSchema } from "@onepix/media";
import type { TaskResourceStore } from "@onepix/persistence";
import type { AuthorizedCompositionExecution, CompositionExecutionAuthority } from "./composition-execution-service.js";
import { verifiedCompositionBytes } from "./creation-composition-authority.js";
import type { StyleRepresentativeSceneOwner } from "./style-representative-owner.js";
import type { StyleSceneRenderService } from "./style-scene-render-service.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

export function representativeCompositionIntent(rawAdmission: StylePreviewTaskAdmission): CompositionExecutionIntent {
  const admission = stylePreviewTaskAdmissionSchema.parse(rawAdmission);
  return { execution_id: `style_composition_${hash(admission)}`, owner: { kind: "representative", admission_id: admission.operation_id } };
}

export interface StyleRepresentativeCompositionOptions {
  readonly owner: Pick<StyleRepresentativeSceneOwner, "ensure">;
  readonly context: ResourceMutationContext;
  readonly style: unknown;
  readonly scene: StyleSceneRenderService;
  readonly scene_manifest: ResourceRef;
  readonly artifacts: ArtifactStore;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
}

/** Joins the real preview owner and original renderer receipts to the shared media kernel. */
export class StyleRepresentativeCompositionAuthority implements CompositionExecutionAuthority {
  readonly #options: StyleRepresentativeCompositionOptions;
  constructor(options: StyleRepresentativeCompositionOptions) {
    this.#options = { ...options, context: { ...snapshotResourceAccessContext(options.context), operation_id: options.context.operation_id, timestamp: options.context.timestamp }, style: snapshotResourceOwnerInput(options.style, resourceRevisionRefSchema), scene_manifest: resourceRefSchema.parse(options.scene_manifest) };
  }
  async resolve(rawIntent: CompositionExecutionIntent, signal: AbortSignal): Promise<AuthorizedCompositionExecution> {
    signal.throwIfAborted();
    const intent = compositionExecutionIntentSchema.parse(rawIntent), options = this.#options;
    const value = await options.owner.ensure(options.context, options.style, signal);
    if (!same(intent, representativeCompositionIntent(value.admission))) throw new Error("Representative composition identity differs from its original owner");
    const scene = await options.scene.verify({ budget_id: value.budget.id, shot_id: value.scene.shot_id }, options.scene_manifest, signal);
    const source = artifactRefSchema.parse(value.scene.media);
    await verifiedCompositionBytes(options.artifacts, source, value.source_record, signal);
    const evidence = compositionSourceEvidenceSchema.parse(value.source_policy.source.expectation);
    const admissionDigest = hash(value.admission);
    // This pins expected packaged pixels, not a newly observed source probe.
    // Fresh decode/probe and comparison happen inside the common kernel budget.
    const sourceReceipt = await options.resources.putJson(value.admission.task_id, {
      schema_version: 1, kind: "packaged_source_expectation", policy: value.source_policy.id,
      owner_digest: admissionDigest, source, record: value.source_record, expected: evidence,
    }, signal);
    const outputId = (kind: string) => `art_${hash([intent.execution_id, kind]).slice(0, 26)}`;
    const mediaBudget = value.admission.request.media_budget;
    const budget = compositionExecutionBudgetSchema.parse({
      schema_version: 1, id: `style_media_${admissionDigest}`, parent: { id: value.admission.operation_id, digest: admissionDigest },
      policy_version: `${value.source_policy.id}:media-${mediaBudget.policy_version}`, composition: mediaBudget.composition, thumbnail: mediaBudget.thumbnail,
    });
    const selected = value.document.artifacts[0]!;
    const rasterInputs = scene.scene.layers.flatMap(plane => {
      if (plane.kind !== "raster"&&plane.kind!=="image") return [];
      const receipt = (plane.kind==="image"?scene.image_receipts??[]:scene.render_receipts).find(receipt => receipt.id === plane.id);
      if (!receipt) throw new Error("Representative raster has no original scene receipt");
      return [{ plane: structuredClone(plane), record: structuredClone(receipt.record) }];
    });
    const resolveBytes = async (rawReference: ArtifactRef | ResourceRef, readSignal: AbortSignal): Promise<Uint8Array | undefined> => {
      readSignal.throwIfAborted();
      if (same(rawReference, source)) return verifiedCompositionBytes(options.artifacts, source, value.source_record, readSignal);
      for (const { plane, record } of rasterInputs) {
        if (same(rawReference, plane.artifact)) return verifiedCompositionBytes(options.artifacts, plane.artifact, record, readSignal);
        if (plane.kind==="raster"&&plane.text && same(rawReference, plane.text.measurement_ref)) return (await options.resources.resolve(plane.text.measurement_ref, readSignal)).bytes;
      }
      return undefined;
    };
    signal.throwIfAborted();
    return {
      owner: { kind: "representative", id: value.admission.operation_id, digest: admissionDigest }, task_id: value.admission.task_id, scope: value.admission.scope,
      document: value.document, document_digest: hash(value.document), work_ref: value.document_ref,
      variant: { id: "representative", revision: 0, purpose: "preview", policy_version: value.source_policy.id },
      sources: [{ original: { id: selected.id, revision: selected.revision, digest: selected.digest }, artifact: structuredClone(source), evidence }], source_receipts: [sourceReceipt],
      scenes: [scene.scene], scene_receipts: [scene.manifest_ref], styles: [value.profile.metadata.ref],
      output: { schema_version: 1, id: outputId("video"), task_id: value.admission.task_id, kind: "video" },
      thumbnail: { ...value.source_policy.thumbnail, output: { schema_version: 1, id: outputId("thumbnail"), task_id: value.admission.task_id, kind: "image" } },
      budget, resolveBytes,
      representative_admission:value.admission,
      representative_style:{source:structuredClone(value.profile),components:structuredClone(value.scene.style_sources??[])},
    };
  }
}
