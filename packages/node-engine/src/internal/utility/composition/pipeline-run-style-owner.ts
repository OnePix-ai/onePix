import {resolveStyleScenePresentation} from "@onepix/application";
import { shortDramaPipelineInputSchema,canonicalCreationValue, standardInputSchema, assetBasedInputSchema, readStyleSceneSources, snapshotResourceOwnerInput, unwrapResource, type PipelineRunCompositionRecord, type ResourceOwnerRepository } from "@onepix/application";
import { authoredSceneText, resourceRefSchema, resourceRevisionMetadataSchema, sameResourceRevision, styleSourceBodySchema, type ArtifactRef, type ResourceRef, type StyleSourceBody } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { compositionSceneSchema, mediaLimits, type CompositionScene } from "@onepix/media";
import { styleSceneInputSchema } from "@onepix/resources/node";
import { z } from "zod";
import { compositionDigest, verifiedCompositionBytes } from "../media/creation-composition-authority.js";
import { StyleSceneRenderService, type StyleSceneRenderServiceOptions } from "../media/style-scene-render-service.js";
import {assertCreationSceneCapacity} from "../media/creation-scene-policy.js";
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
export interface PipelineRunStyleScenesOptions extends Omit<StyleSceneRenderServiceOptions, "authority"> {
  readonly recipes?: import("./pipeline-recipe-owner.js").PipelineRecipeOwner;
  readonly styles: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision">;
}
/** Actual original-run style authority, sharing the existing scene and plane services. */
export class PipelineRunStyleScenes {
  constructor(readonly options: PipelineRunStyleScenesOptions) {}
  async prepare(owner: PipelineRunCompositionRecord, verify: (signal: AbortSignal) => Promise<void>, signal: AbortSignal, original?: { readonly scenes: readonly CompositionScene[]; readonly receipts: readonly ResourceRef[] }) {
    signal.throwIfAborted();
    const claimed = original === undefined ? undefined : snapshotResourceOwnerInput(original, z.object({ scenes: z.array(compositionSceneSchema), receipts: z.array(resourceRefSchema) }).strict());
    if (claimed && (claimed.scenes.length !== owner.document.shots.length || claimed.receipts.length !== owner.document.shots.length)) throw Error("pipeline_original_scene_count_mismatch");
    assertCreationSceneCapacity(owner.document);
    const count = owner.document.shots.reduce((count, shot) => count + authoredSceneText(shot).length, 0);
    const budget = styleRenderBudgetSchema.parse({ schema_version: 1, id: `pipeline_style_v3_${compositionDigest(owner)}`, task_id: owner.run.task_id, scope: owner.scope,
      parent: { kind: "pipeline-run", id: owner.id, digest: compositionDigest(owner) }, policy_version: 1, created_at: owner.run.created_at,
      max_attempts: Math.max(1, count), max_bytes: Math.max(1, count) * mediaLimits.maxPngBytes, max_duration_ms: Math.max(1, count) * mediaLimits.renderTimeoutMs });
    const scene = new StyleSceneRenderService({ ...this.options, authority: { resolve: async (intent, active) => {
      await verify(active);
      if (intent.budget_id !== budget.id) throw Error("pipeline_style_original_budget_mismatch");
      const shot = owner.document.shots.find(shot => shot.id === intent.shot_id);
      const pin = owner.document.resource_bindings.find(binding => binding.ref.kind === "style" && binding.target_shot_id === shot?.id) ?? owner.document.resource_bindings.find(binding => binding.ref.kind === "style" && binding.target_shot_id === undefined);
      if (!shot || !pin) throw Error("pipeline_style_original_binding_missing");
      const context = { actor: "system" as const, task_scope: owner.scope, allow_global: true };
      const saved = unwrapResource(await this.options.styles.readRevision(context, pin.ref));
      if (!saved) throw Error("pipeline_style_original_revision_missing");
      const profile = snapshotResourceOwnerInput(saved, z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict());
      if (!sameResourceRevision(profile.metadata.ref, pin.ref)) throw Error("pipeline_style_original_revision_mismatch");
      const selected = shot.selected_visual && owner.sources.find(source => same({ id: source.original.id, revision: source.original.revision }, shot.selected_visual));
      if (!selected || !["image", "video"].includes(selected.artifact.kind)) throw Error("pipeline_style_selected_source_missing");
      await verifiedCompositionBytes(this.options.artifacts, selected.artifact, selected.record, active);
      if (shot.recipe) {
        if (!this.options.recipes) throw Error("pipeline_original_recipe_service_missing");
        const authoring=owner.run.pipeline_id==="short-drama"?{recipe:{bundle:shortDramaPipelineInputSchema.parse(owner.request.input).template,parameters:{}}}:(owner.run.pipeline_id === "standard" ? standardInputSchema.parse(owner.request.input) : assetBasedInputSchema.parse(owner.request.input)).authoring;
        const original = await this.options.recipes.prepare(authoring, active);
        const expected = original.find(item => item.target_shot_id === shot.id)?.recipe ?? original.find(item => item.target_shot_id === null)?.recipe;
        if (!same(expected, shot.recipe)) throw Error("pipeline_original_recipe_binding_mismatch");
        await this.options.recipes.verify(shot.recipe, active);
      }
      const slots = profile.body.schema_version === 2 ? owner.document.style_selection?.shots?.find(value => value.shot_id === shot.id)?.components ?? owner.document.style_selection?.components : undefined;
      const components = await readStyleSceneSources(context, profile, slots, this.options.styles);
      const presentation = resolveStyleScenePresentation(owner.run.pipeline_id, shot.recipe, profile.body, components.map(source => ({ ref: source.metadata.ref, body: source.body })));
      const text=authoredSceneText(shot), title=text.find(cue=>cue.role==="title")?.content??null,caption=text.find(cue=>cue.role==="caption")?.content??null;
      const titleFont = owner.document.style_selection?.title_font;
      return { budget, context, profile,
        scene: styleSceneInputSchema.parse({ schema_version: 1, task_id: owner.run.task_id, shot_id: shot.id, output: { width: owner.document.brief.output.width, height: owner.document.brief.output.height }, media: selected.artifact, title, caption, ...(titleFont ? { title_font: titleFont } : {}), ...(slots ? { components: slots } : {}), ...(components.length ? { style_sources: components } : {}), ...presentation }),
        work: { id: owner.document.id, revision: owner.document.revision, digest: owner.document_digest },
        text, timings: { ...(title ? { title: { start_frame: 0, duration_frames: shot.duration_frames } } : {}), ...(caption ? { caption: shot.caption_timing ?? { start_frame: 0, duration_frames: shot.duration_frames } } : {}) },
      };
    } } });
    const styled=owner.document.shots.filter(shot=>owner.document.resource_bindings.some(pin=>pin.ref.kind==="style"&&(pin.target_shot_id===undefined||pin.target_shot_id===shot.id)));
    for(const shot of owner.document.shots)if(!styled.includes(shot)&&authoredSceneText(shot).length)throw Error("pipeline_style_required");
    if(!claimed)await scene.preflight(styled.map(shot=>({budget_id:budget.id,shot_id:shot.id})),owner.document,signal);
    const scenes: CompositionScene[] = [], receipts: ResourceRef[] = [];
    const rendered: Awaited<ReturnType<typeof scene.verify>>[] = [];
    for (const [index, shot] of owner.document.shots.entries()) {
      const pin = owner.document.resource_bindings.find(binding => binding.ref.kind === "style" && (binding.target_shot_id === undefined || binding.target_shot_id === shot.id));
      if (!pin) {
        if (authoredSceneText(shot).length) throw Error("pipeline_style_required");
        const unstyled: CompositionScene = { shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width: owner.document.brief.output.width, height: owner.document.brief.output.height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] };
        const body = { schema_version: 1, owner_id: owner.id, scene: unstyled };
        let receipt: ResourceRef;
        if (claimed) {
          receipt = claimed.receipts[index]!;
          await verify(signal);
          if (!same(claimed.scenes[index], unstyled) || receipt.task_id !== owner.run.task_id) throw Error("pipeline_original_scene_binding_mismatch");
          const resolved = await this.options.resources.resolve(receipt, signal);
          if (resolved.mediaType !== "application/json" || !same(resolved.reference, receipt) || !same(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(resolved.bytes)), body)) throw Error("pipeline_original_scene_receipt_mismatch");
          signal.throwIfAborted();
        } else receipt = await this.options.resources.putJson(owner.run.task_id, body, signal);
        scenes.push(unstyled); receipts.push(receipt);
        continue;
      }
      const intent = { budget_id: budget.id, shot_id: shot.id };
      const ready = claimed ? await scene.verify(intent, claimed.receipts[index]!, signal) : await scene.reconcile(intent, signal);
      if (ready.status !== "ready") throw Error(`pipeline_style_pending_${ready.reason}`);
      if (claimed && !same(ready.scene, claimed.scenes[index])) throw Error("pipeline_original_scene_binding_mismatch");
      // Reconcile has just verified the original planes and committed manifest. Recheck the owner after rendering.
      await verify(signal);
      signal.throwIfAborted();
      scenes.push(ready.scene); receipts.push(ready.manifest_ref); rendered.push(ready);
    }
    return { scenes, receipts, resolveBytes: async (ref: ArtifactRef | ResourceRef, active: AbortSignal): Promise<Uint8Array | undefined> => {
      for (const verified of rendered) for (const plane of verified.scene.layers) if (plane.kind === "raster"||plane.kind==="image") {
        const receipt = (plane.kind==="image"?verified.image_receipts??[]:verified.render_receipts).find(receipt => receipt.id === plane.id);
        if (!receipt) throw Error("pipeline_style_original_raster_receipt_missing");
        if (same(plane.artifact, ref)) return verifiedCompositionBytes(this.options.artifacts, plane.artifact, receipt.record, active);
        if (plane.kind==="raster"&&plane.text && same(plane.text.measurement_ref, ref)) return (await this.options.resources.resolve(plane.text.measurement_ref, active)).bytes;
      }
      return undefined;
    } };
  }
}
