import { z } from "zod";
import { canonicalCreationValue, compositionAdmissionSchema, compositionExecutionBudgetSchema, compositionExecutionIntentSchema, snapshotResourceOwnerInput, type ArtifactStore, type CompositionExecutionIntent } from "@onepix/application";
import { creationVisibleTitle, resourceRefSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import type { CompositionScene } from "@onepix/media";
import type { TaskResourceStore } from "@onepix/persistence";
import { compositionDigest, verifiedCompositionBytes } from "./creation-composition-authority.js";
import type { DesktopCreationCompositionSources } from "./creation-composition-service.js";
import type { AuthorizedCompositionExecution, CompositionExecutionAuthority } from "./composition-execution-service.js";
import type { CreationStyleSceneOwner } from "./creation-style-scene-owner.js";
import type { StyleSceneRenderService } from "./style-scene-render-service.js";

const manifestsSchema = z.array(z.object({ shot_id: z.string().min(1).max(128), ref: resourceRefSchema }).strict()).max(64)
  .refine(values => new Set(values.map(value => value.shot_id)).size === values.length, "Scene manifests must have unique shots");
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

export function creationCompositionExecutionIntent(rawAdmissionId: string): CompositionExecutionIntent {
  const id = compositionAdmissionSchema.shape.id.parse(rawAdmissionId);
  // The child ID exists before the original PipelineRequest; hashing the later full child would be circular.
  return { execution_id: `creation_composition_${compositionDigest({ admission_id: id, policy: "composition-v1" })}`, owner: { kind: "creation", admission_id: id } };
}

export interface CreationCompositionExecutionAuthorityOptions {
  readonly owner: CreationStyleSceneOwner;
  readonly sources: Pick<DesktopCreationCompositionSources, "resolveBytes">;
  readonly artifacts: ArtifactStore;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  /** Required for styled scenes, which must already have original render receipts. */
  readonly scene?: StyleSceneRenderService;
  readonly scene_manifests: z.infer<typeof manifestsSchema>;
}

/** Common execution reads authenticated private work and original scene/source publications only. */
export class CreationCompositionExecutionAuthority implements CompositionExecutionAuthority {
  readonly #options: CreationCompositionExecutionAuthorityOptions;
  constructor(options: CreationCompositionExecutionAuthorityOptions) {
    this.#options = { ...options, scene_manifests: snapshotResourceOwnerInput(options.scene_manifests, manifestsSchema) };
  }
  async resolve(rawIntent: CompositionExecutionIntent, signal: AbortSignal): Promise<AuthorizedCompositionExecution> {
    signal.throwIfAborted();
    const intent = snapshotResourceOwnerInput(rawIntent, compositionExecutionIntentSchema), options = this.#options;
    if (intent.owner.kind !== "creation") throw new Error("Creation execution requires its original creation identity");
    const prepared = await options.owner.ensure(intent.owner.admission_id, signal), { admission } = prepared;
    if (!same(intent, creationCompositionExecutionIntent(admission.id))) throw new Error("Creation execution identity differs from its original admission");
    const digest = compositionDigest(admission);
    const sourceReceipts: ResourceRef[] = [];
    for (const source of prepared.sources) sourceReceipts.push(await options.resources.putJson(admission.task_id, {
      schema_version: 1, kind: "creation-composition-source", admission_id: admission.id, admission_digest: digest,
      publication: source.publication, probe: source.receipt,
    }, signal));
    const scenes: CompositionScene[] = [], sceneReceipts: ResourceRef[] = [];
    const rasterGrants: Array<{ plane: Extract<CompositionScene["layers"][number], { kind: "raster"|"image" }>; record: Awaited<ReturnType<StyleSceneRenderService["verify"]>>["render_receipts"][number]["record"] }> = [];
    const usedManifests = new Set<string>();
    for (const shot of admission.document.shots) {
      const styled = admission.styles.some(pin => pin.target_shot_id === undefined || pin.target_shot_id === shot.id);
      if (styled) {
        const manifest = options.scene_manifests.find(value => value.shot_id === shot.id);
        if (!manifest || !options.scene) throw new Error("Creation styled scene requires its original rendered manifest");
        const verified = await options.scene.verify({ budget_id: prepared.budget.id, shot_id: shot.id }, manifest.ref, signal);
        scenes.push(verified.scene); sceneReceipts.push(verified.manifest_ref); usedManifests.add(shot.id);
        for (const plane of verified.scene.layers) if (plane.kind === "raster"||plane.kind==="image") {
          const receipt = (plane.kind==="image"?verified.image_receipts??[]:verified.render_receipts).find(receipt => receipt.id === plane.id);
          if (!receipt) throw new Error("Creation raster is missing its original host publication");
          rasterGrants.push({ plane: structuredClone(plane), record: structuredClone(receipt.record) });
        }
      } else {
        if (shot.caption || creationVisibleTitle(shot)) throw new Error("Creation text requires an explicitly admitted and rendered style");
        const scene: CompositionScene = { shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width: admission.output.width, height: admission.output.height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] };
        scenes.push(scene);
        sceneReceipts.push(await options.resources.putJson(admission.task_id, { schema_version: 1, kind: "creation-unstyled-scene", policy_version: "composition-v1", admission_id: admission.id, admission_digest: digest, scene }, signal));
      }
    }
    if (options.scene_manifests.some(value => !usedManifests.has(value.shot_id))) throw new Error("Creation execution has an unselected scene manifest");
    const sourceGrants = prepared.sources.map(source => structuredClone(source.artifact));
    const resolveBytes = async (ref: ArtifactRef | ResourceRef, readSignal: AbortSignal): Promise<Uint8Array | undefined> => {
      readSignal.throwIfAborted();
      const original = sourceGrants.find(source => same(source, ref));
      if (original) return options.sources.resolveBytes(admission.id, original, readSignal);
      for (const { plane, record } of rasterGrants) {
        if (same(plane.artifact, ref)) return verifiedCompositionBytes(options.artifacts, plane.artifact, record, readSignal);
        if (plane.kind==="raster"&&plane.text && same(plane.text.measurement_ref, ref)) return (await options.resources.resolve(plane.text.measurement_ref, readSignal)).bytes;
      }
      return undefined;
    };
    const { path, ...output } = admission.output_artifact;
    if (path !== `media/${output.id}.mp4`) throw new Error("Creation output path differs from its admitted artifact");
    const scale = Math.min(1, 640 / Math.max(admission.output.width, admission.output.height));
    const budget = compositionExecutionBudgetSchema.parse({
      schema_version: 1, id: `creation_media_${digest}`, parent: { id: admission.id, digest }, policy_version: "composition-v1:media-1",
      composition: { max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 600_000 },
      thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 },
    });
    signal.throwIfAborted();
    return {
      owner: { kind: "creation", id: admission.id, digest }, task_id: admission.task_id, scope: admission.scope,
      document: admission.document, document_digest: admission.document_digest, work_ref: prepared.document_ref,
      variant: { id: admission.variant.id, revision: admission.variant.revision, purpose: admission.variant.purpose, policy_version: admission.variant.policy_version },
      sources: prepared.sources.map(({ original, artifact, evidence }) => ({ original, artifact, evidence })), source_receipts: sourceReceipts,
      scenes, scene_receipts: sceneReceipts, styles: admission.styles.map(pin => pin.ref), output,
      thumbnail: { frame: 0, width: Math.max(2, Math.floor(admission.output.width * scale / 2) * 2), height: Math.max(2, Math.floor(admission.output.height * scale / 2) * 2), fit: "contain", output: { schema_version: 1, id: `art_${compositionDigest([admission.id, digest, "thumbnail"]).slice(0, 26)}`, task_id: admission.task_id, kind: "image" } },
      budget, resolveBytes,
    };
  }
}
