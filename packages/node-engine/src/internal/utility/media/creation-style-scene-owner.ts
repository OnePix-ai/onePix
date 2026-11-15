import {createHash} from "node:crypto";
import {creationVisibleTitle} from "@onepix/domain";
import {resolveStyleScenePresentation} from "@onepix/application";
import { creationSceneBudget, creationSceneText } from "./creation-scene-policy.js";
import type { PipelineRecipeOwner } from "../composition/pipeline-recipe-owner.js";
import { z } from "zod";
import { canonicalCreationValue, compositionAdmissionSchema, compositionProbeReceiptSchema, compositionPublicationSchema, readStyleSceneSources, snapshotResourceOwnerInput, unwrapResource, type CreationCompositionAuthority, type CreationCompositionStore, type ResourceOwnerRepository } from "@onepix/application";
import { resourceRevisionMetadataSchema, sameResourceRevision, styleSourceBodySchema, type StyleSourceBody } from "@onepix/domain";
import { compositionSourceEvidenceSchema } from "@onepix/media";
import type { TaskResourceStore } from "@onepix/persistence";
import { styleSceneInputSchema } from "@onepix/resources/node";
import { compositionDigest } from "./creation-composition-authority.js";
import type { DesktopCreationCompositionSources } from "./creation-composition-service.js";
import type { StyleSceneRenderServiceOptions } from "./style-scene-render-service.js";

const idSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const profileSchema = z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict();
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);

export interface CreationStyleSceneOwnerOptions {
  readonly recipes?: Pick<PipelineRecipeOwner, "verify">;
  readonly store: CreationCompositionStore;
  readonly authority: CreationCompositionAuthority;
  readonly styles: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision">;
  readonly sources: Pick<DesktopCreationCompositionSources, "restore">;
  readonly resources: Pick<TaskResourceStore, "putJson">;
}

/** Resolves private scenes from the real composition child and its original creation operation. */
export class CreationStyleSceneOwner {
  readonly #options: CreationStyleSceneOwnerOptions;
  constructor(options: CreationStyleSceneOwnerOptions) { this.#options = { ...options }; }

  /** Resolves only original JSON authority; layout preflight must not publish or restore media. */
  async resolve(rawId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = idSchema.parse(rawId), options = this.#options;
    const stored = await options.store.get(id);
    if (!stored) throw new Error("Creation scene admission is missing");
    const admission = snapshotResourceOwnerInput(stored, compositionAdmissionSchema);
    if (admission.id !== id) throw new Error("Creation scene admission identity differs");
    await options.authority.verify(admission, signal);
    const digest = compositionDigest(admission);
    const sources = [];
    for (const pin of admission.sources) {
      signal.throwIfAborted();
      const rawPublication = await options.store.getPublication(id, pin.original), rawProbe = await options.store.getProbe(id, pin.original);
      if (!rawPublication || !rawProbe) throw new Error("Creation scene needs its original source publication and probe");
      const publication = compositionPublicationSchema.parse(rawPublication), probe = compositionProbeReceiptSchema.parse(rawProbe);
      const { path: _path, ...intended } = pin.intended;
      const tuple = { id: pin.original.id, revision: pin.original.revision };
      if (publication.admission_id !== id || publication.admission_digest !== digest || !same(publication.source, tuple) || !same(publication.artifact, intended) || publication.record.path !== pin.intended.path || probe.admission_id !== id || probe.admission_digest !== digest || !same(probe.source, tuple) || probe.publication_digest !== compositionDigest(publication) || probe.evidence_digest !== compositionDigest(probe.evidence)) {
        throw new Error("Creation scene source publication differs from original admission");
      }
      const evidence = compositionSourceEvidenceSchema.parse(probe.evidence);
      sources.push({ original: pin.original, artifact: publication.artifact, evidence, publication, receipt: probe });
    }
    const titleShot = admission.document.shots.find(shot=>creationVisibleTitle(shot))?.id;
    for (const shot of admission.document.shots) {
      if (!shot.recipe) continue;
      if (!options.recipes) throw new Error("creation_original_recipe_service_missing");
      await options.recipes.verify(shot.recipe, signal);
    }
    const budget = creationSceneBudget(admission);
    signal.throwIfAborted();
    return { admission, sources, budget, title_shot_id: titleShot };
  }
  async ensure(rawId:string,signal:AbortSignal){
    const prepared=await this.resolve(rawId,signal);
    for(const source of prepared.sources)await this.#options.sources.restore(prepared.admission,source.publication,signal);
    // Only execution preparation publishes the work JSON; scene authority remains read-only.
    const document_ref=await this.#options.resources.putJson(prepared.admission.task_id,prepared.admission.document,signal);
    return {...prepared,document_ref};
  }

  sceneAuthority(rawId: string): StyleSceneRenderServiceOptions["authority"] {
    const id = idSchema.parse(rawId);
    return { resolve: async (intent, signal) => {
      const prepared = await this.resolve(id, signal), { admission } = prepared;
      if (intent.budget_id !== prepared.budget.id) throw new Error("Creation scene budget belongs to another original operation");
      const shot = admission.document.shots.find(shot => shot.id === intent.shot_id);
      if (!shot) throw new Error("Creation scene shot is not part of the admitted work");
      const pin = admission.styles.find(pin => pin.target_shot_id === shot.id) ?? admission.styles.find(pin => pin.target_shot_id === undefined);
      if (!pin) throw new Error("Creation scene requires an explicitly admitted style binding");
      const context = { actor: "system" as const, task_scope: admission.scope, allow_global: true };
      const saved = unwrapResource(await this.#options.styles.readRevision(context, pin.ref));
      if (!saved) throw new Error("Creation scene style revision is unavailable");
      const profile = snapshotResourceOwnerInput(saved, profileSchema);
      if (!sameResourceRevision(profile.metadata.ref, pin.ref)) throw new Error("Creation scene style revision differs from the original pin");
      const clip = [...admission.document.timeline.clips].filter(clip => clip.shot_id === shot.id).sort((a, b) => a.start_frame - b.start_frame)[0];
      const publication = clip && prepared.sources.find(source => same(source.publication.source, clip.artifact))?.publication;
      if (!publication || !["image", "video"].includes(publication.artifact.kind)) throw new Error("Creation scene has no original selected visual publication");
      const { title, caption, text } = creationSceneText(admission.document, shot);
      const titleFont = admission.document.style_selection?.title_font;
      const slots = profile.body.schema_version === 2 ? admission.document.style_selection?.shots?.find(value => value.shot_id === shot.id)?.components ?? admission.document.style_selection?.components : undefined;
      const components = await readStyleSceneSources(context, profile, slots, this.#options.styles);
      const pipelineId = admission.document.production?.recipe.id === "short-drama" ? "short-drama" : admission.parent.pipeline_id;
      const presentation = resolveStyleScenePresentation(pipelineId, shot.recipe, profile.body, components.map(source => ({ ref: source.metadata.ref, body: source.body })));
      const scene = styleSceneInputSchema.parse({
        schema_version: 1, task_id: admission.task_id, shot_id: shot.id,
        output: { width: admission.output.width, height: admission.output.height }, media: publication.artifact,
        title, caption, ...presentation,
        ...(titleFont ? { title_font: titleFont } : {}),
        ...(components.length ? { style_sources: components } : {}),
        ...(slots ? { components: slots } : {}),
      });
      const timings = {
        ...(title ? { title: { start_frame: 0, duration_frames: shot.duration_frames } } : {}),
        ...(caption ? { caption: shot.caption_timing ?? { start_frame: 0, duration_frames: shot.duration_frames } } : {}),
      };
      signal.throwIfAborted();
      return { budget: prepared.budget, context, profile, scene, work: { id: admission.document.id, revision: admission.document.revision, digest: createHash("sha256").update(`${canonicalCreationValue(admission.document)}\n`).digest("hex") }, text, timings };
    } };
  }
}
