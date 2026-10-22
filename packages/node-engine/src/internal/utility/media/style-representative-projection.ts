import { z } from "zod";
import { canonicalCreationValue, resourceOwnerResult, snapshotResourceOwnerInput, unwrapResource, type ArtifactStore, type ResourceMutationContext, type ResourceOwnedRevision, type ResourceProjectionOutcome, type ResourceResult } from "@onepix/application";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRefSchema, resourceRevisionMetadataSchema, resourceScopeSchema, styleSourceBodySchema, type StylePreviewCase,type ResourceRef, type StyleSourceBody } from "@onepix/domain";
import { styleRepresentativeManifestSchema, type StyleRepresentativeProjectionPort } from "@onepix/library-management";
import type { FileStylePreviewTaskOwner, TaskResourceStore } from "@onepix/persistence";
import type { VerifiedFfmpegRuntime } from "@onepix/media/node";
import { CompositionExecutionService, type CompositionExecutionServiceOptions } from "./composition-execution-service.js";
import { StyleRepresentativeCompositionAuthority, representativeCompositionIntent } from "./style-representative-composition.js";
import type { StyleRepresentativeSceneOwner } from "./style-representative-owner.js";
import { StyleSceneRenderService, type StyleSceneRenderServiceOptions } from "./style-scene-render-service.js";

const same = (a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
const contextSchema = z.object({ actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema, allow_global: z.boolean(), allow_global_write: z.boolean().optional(), operation_id: resourceOperationIdSchema, timestamp: isoDateTimeSchema }).strict();
const sourceSchema = z.object({ metadata: resourceRevisionMetadataSchema, body: styleSourceBodySchema }).strict();

export interface StyleRepresentativeProjectionOptions {
  readonly owner: StyleRepresentativeSceneOwner;
  readonly taskOwner: Pick<FileStylePreviewTaskOwner, "complete">;
  readonly artifacts: ArtifactStore;
  readonly resources: Pick<TaskResourceStore, "putJson" | "resolve">;
  readonly scene: Omit<StyleSceneRenderServiceOptions, "authority" | "artifacts" | "resources">;
  readonly execution: Pick<CompositionExecutionServiceOptions, "utilityRoot"> & { readonly store: CompositionExecutionServiceOptions["store"] & { lookup?: import("@onepix/persistence").FileCompositionExecutionStore["lookup"] } } & { readonly runtime: VerifiedFfmpegRuntime | (() => Promise<VerifiedFfmpegRuntime>) };
  readonly clock: { now(): Date };
}

/** Settles the existing style resource only after original scene, video and thumbnail publication. */
export class StyleRepresentativeProjectionService implements StyleRepresentativeProjectionPort {
  readonly #options: StyleRepresentativeProjectionOptions;
  constructor(options: StyleRepresentativeProjectionOptions) {
    this.#options = { ...options, scene: { ...options.scene }, execution: { ...options.execution } };
  }
  /** Authenticate all original scene/media evidence without publishing or retrying an effect. */
  async verify(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleSourceBody>, rawManifest: ResourceRef, signal: AbortSignal) {
    const options = this.#options;
    const decode = async (ref:ResourceRef) => { const value=await options.resources.resolve(ref,signal); if(value.mediaType!=="application/json")throw Error("style_original_json_required"); return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(value.bytes)); };
    const manifest = styleRepresentativeManifestSchema.parse(await decode(rawManifest));
    if (!same(manifest.admission.request.style,source.metadata.ref)) throw Error("style_original_manifest_source_mismatch");
    const intent=representativeCompositionIntent(manifest.admission);
    if(!options.execution.store.lookup)throw Error("style_original_media_lookup_unavailable");
    const journal=await options.execution.store.lookup(intent);
    if(!journal)throw Error("style_original_media_owner_missing");
    const binding=journal.binding;
    const sourceRecords=await options.artifacts.list(manifest.admission.task_id);
    const records=sourceRecords.filter(record=>record.path.startsWith("style-preview/source-"));
    if(records.length!==1)throw Error("style_original_source_record_missing");
    const prepared=await options.owner.readOriginal(context,source.metadata.ref,manifest.admission,records[0]!,manifest.work_ref,signal);
    if(!same(prepared.profile,source)||manifest.source_policy!==prepared.source_policy.id)throw Error("style_original_source_policy_mismatch");
    const readonlyResources = { resolve: options.resources.resolve.bind(options.resources), putJson: async (taskId:string,value:unknown) => {
      for (const ref of [binding.work_ref,binding.job_ref,...binding.source_receipts,...binding.scene_receipts,...binding.inputs.flatMap(input=>{const parsed=resourceRefSchema.safeParse(input);return parsed.success?[parsed.data]:[];})]) {
        if(ref.task_id===taskId && same(await decode(ref),value))return ref;
      }
      throw Error("style_original_publication_missing");
    } };
    const scene=new StyleSceneRenderService({...options.scene,artifacts:options.artifacts,resources:readonlyResources,authority:{resolve:async(sceneIntent,readSignal)=>{
      readSignal.throwIfAborted();
      if(sceneIntent.budget_id!==prepared.budget.id||sceneIntent.shot_id!==prepared.scene.shot_id)throw Error("style_original_scene_identity_mismatch");
      const timing={start_frame:0,duration_frames:prepared.document.brief.output.duration_frames};
      return {budget:prepared.budget,context,profile:prepared.profile,scene:prepared.scene,work:{id:prepared.document.id,revision:prepared.document.revision,digest:prepared.document_ref.digest},timings:{title:timing,caption:timing}};
    }}});
    const runtime=typeof options.execution.runtime==="function"?await options.execution.runtime():options.execution.runtime;
    const service=new CompositionExecutionService({...options.execution,runtime,artifacts:options.artifacts,resources:readonlyResources,authority:new StyleRepresentativeCompositionAuthority({owner:{ensure:async()=>prepared},context,style:source.metadata.ref,scene,scene_manifest:manifest.scene_manifest,artifacts:options.artifacts,resources:readonlyResources})});
    const publication=await service.verifyOriginal(intent,binding,manifest.execution_receipt,signal);
    if(!same(manifest.video,{artifact:publication.video.artifact,record:publication.video.record})||!same(manifest.thumbnail,{artifact:publication.thumbnail.artifact,record:publication.thumbnail.record,width:publication.thumbnail.image.width,height:publication.thumbnail.image.height}))throw Error("style_original_media_manifest_mismatch");
    signal.throwIfAborted();
    return prepared.admission;
  }
  forCase(sample:StylePreviewCase,taskOwner:Pick<FileStylePreviewTaskOwner,"ensure"|"complete">){
    return new StyleRepresentativeProjectionService({...this.#options,owner:this.#options.owner.forCase(sample,taskOwner),taskOwner});
  }
  reconcile(context: ResourceMutationContext, source: ResourceOwnedRevision<StyleSourceBody>, signal = new AbortController().signal): Promise<ResourceResult<ResourceProjectionOutcome>> {
    return resourceOwnerResult(async () => {
      // Snapshot before asynchronous owner reads; never grant from caller-mutated source data.
      const originalContext = snapshotResourceOwnerInput(context, contextSchema), originalSource = snapshotResourceOwnerInput(source, sourceSchema);
      const options = this.#options;
      const prepared = await options.owner.ensure(originalContext, originalSource.metadata.ref, signal);
      if (canonicalCreationValue(prepared.profile) !== canonicalCreationValue(originalSource)) throw new Error("Representative projection requires the exact committed source");
      const scene = new StyleSceneRenderService({ ...options.scene, artifacts: options.artifacts, resources: options.resources, authority: options.owner.sceneAuthority(originalContext, prepared.profile.metadata.ref) });
      const rendered = await scene.reconcile({ budget_id: prepared.budget.id, shot_id: prepared.scene.shot_id }, signal);
      const pending = (issue: string): ResourceProjectionOutcome => ({ ref: prepared.profile.metadata.ref, state: "pending", issues: [issue] });
      if (rendered.status !== "ready") return pending(`Style text rendering needs reconciliation: ${rendered.reason}`);
      const runtime = typeof options.execution.runtime === "function" ? await options.execution.runtime() : options.execution.runtime;
      const service = new CompositionExecutionService({
        ...options.execution, runtime, artifacts: options.artifacts, resources: options.resources,
        authority: new StyleRepresentativeCompositionAuthority({ owner: options.owner, context: originalContext, style: prepared.profile.metadata.ref, scene, scene_manifest: rendered.manifest_ref, artifacts: options.artifacts, resources: options.resources }),
      });
      const composed = await service.reconcile(representativeCompositionIntent(prepared.admission), signal);
      if (composed.status !== "ready") return pending(`Style preview ${composed.stage} needs reconciliation: ${composed.reason}`);
      const manifest = styleRepresentativeManifestSchema.parse({
        schema_version: 1, kind: "style-representative", admission: prepared.admission, source_policy: prepared.source_policy.id,
        work_ref: prepared.document_ref, scene_manifest: rendered.manifest_ref, execution_receipt: composed.receipt_ref,
        video: { artifact: composed.video.artifact, record: composed.video.record },
        thumbnail: { artifact: composed.thumbnail.artifact, record: composed.thumbnail.record, width: composed.thumbnail.image.width, height: composed.thumbnail.image.height },
      });
      const manifestRef = await options.resources.putJson(prepared.admission.task_id, manifest, signal);
      signal.throwIfAborted();
      unwrapResource(await options.taskOwner.complete(originalContext, prepared.admission, manifestRef, options.clock.now().toISOString()));
      signal.throwIfAborted();
      return { ref: prepared.profile.metadata.ref, state: "ready", issues: [], manifest_ref: manifestRef };
    });
  }
}
