import { supportsQwenVisionVideo, videoSourceImportPolicy, type ResourceRef, assertCreationContinuityGraph,requireVideoCreationDocument } from "@onepix/domain";
import {materializeProducedSource} from "./pipeline-produced-source.js";
import {copyContinuityResource,verifyContinuityResource} from "./continuity-resource.js";
import {createHash} from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { assertContinuityAuthoring, creationWorkSourceSelectorSchema, assertOriginalCreationSourceTarget, productionPhasePolicySchema, assetBasedInputSchema, canonicalCreationValue, pipelineRunCompositionIdentitySchema, pipelineSourceMaterializationSchema, pipelineSourceSelectionSchema, standardInputSchema } from "@onepix/application";
import { artifactRefSchema, historyJsonValueSchema, pipelineRequestSchema, relativeArtifactPathSchema } from "@onepix/domain";
import { normalizedProbeSchema } from "@onepix/media";
import { FfmpegMediaExecutor } from "@onepix/media/node";
import { FilePipelineSourceStore, MAX_TASK_RESOURCE_BYTES } from "@onepix/persistence";
import type { FullPipelineMaterializeRequest, FullPipelineMaterializedSource } from "@onepix/pipelines";
import { compositionDigest, verifiedCompositionBytes } from "../media/creation-composition-authority.js";
import type { DesktopPipelineRunCompositionPortOptions } from "./full-pipeline-port.js";
import { readSealedProductionPlan } from "./production-plan-owner.js";
import { DesktopPipelineTerminalOwner } from "./pipeline-terminal-owner.js";
import {readCompletedSourceReceiptProof} from "./completed-source-proof.js";
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
export class DesktopPipelineSourceOwner {
  readonly #store: FilePipelineSourceStore;
  constructor(readonly options: DesktopPipelineRunCompositionPortOptions) { this.#store = new FilePipelineSourceStore(options.root); }
  async #largeVisionVideo(input: ReturnType<typeof standardInputSchema.parse> | ReturnType<typeof assetBasedInputSchema.parse>, ref: ResourceRef, kind: string, signal: AbortSignal) {
    if (kind !== "video" || !("assets" in input) || !supportsQwenVisionVideo(input.analysis_selection) ||
        !input.assets.some(asset => asset.kind === "video" && same(asset.resource, ref)) ||
        !this.options.resources.snapshotStream) return undefined;
    const stream = await this.options.resources.snapshotStream(ref, signal);
    if (stream.size <= MAX_TASK_RESOURCE_BYTES) return undefined;
    const policy = videoSourceImportPolicy("qwen-vision", "video")!;
    if (stream.sha256 !== ref.digest || stream.size > policy.maxBytes || !policy.mediaTypes.some(mime => mime === stream.mediaType)) {
      throw Error("pipeline_source_media_type_unsupported");
    }
    return stream;
  }

  /** Read only: reject unavailable original inputs before rendering or generation begins. */
  async preflight(taskId: string, request: import("@onepix/domain").PipelineRequestV1, signal: AbortSignal) {
    signal.throwIfAborted();
    const run = await this.options.tasks.loadRun(taskId), workspace = await this.options.workspaces.load(taskId);
    if (!run || run.status !== "running" || run.task_id !== taskId || run.pipeline_id !== request.pipeline_id || run.pipeline_version !== request.pipeline_version || !run.origin || !workspace) throw Error("pipeline_source_original_run_missing");
    let original: Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["creationAuthority"]>["resolveProducerOwner"]>> | undefined;
    if (run.origin.kind === "creation") {
      original = await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id, signal);
      if (!original || original.parent.task_id !== taskId || !same(original.parent.request, request)) throw Error("pipeline_source_original_creation_mismatch");
    }
    const input = request.pipeline_id === "standard" ? standardInputSchema.parse(request.input) : assetBasedInputSchema.parse(request.input);
    if(original){
      assertContinuityAuthoring(original.parent.document,input.authoring);
      const shots=input.authoring?.shots;
      if(shots?.length)assertCreationContinuityGraph(original.parent.document,shots.map(shot=>shot.id));
      else if("n_scenes" in input&&input.n_scenes>1&&!requireVideoCreationDocument(original.parent.document).continuity?.requirements)throw Error("creation_continuity_not_ready:declaration_required");
    }
    for(const locked of original?requireVideoCreationDocument(original.parent.document).shots.filter(shot=>shot.locked.visual):[]){
      const chosen=input.authoring?.shots?.find(shot=>shot.id===locked.id);
      const selected=original!.parent.document.artifacts.find(artifact=>same({id:artifact.id,revision:artifact.revision},locked.selected_visual));
      const explicitOriginal=chosen?.source_work&&same(chosen.source_work,locked.selected_visual);
      const exactArtifact=selected&&selected.kind!=="text"&&chosen?.source_artifact&&same(chosen.source_artifact,selected.content);
      const exactResource=selected&&selected.kind!=="text"&&chosen?.source&&chosen.source.digest===selected.digest&&chosen.visual_kind===selected.kind;
      if(!locked.selected_visual||!explicitOriginal&&!exactArtifact&&!exactResource)throw Error("pipeline_source_locked_source_strategy_conflict");
    }
    const local: { ref: import("@onepix/domain").ResourceRef; kind: "image" | "video" | "audio" }[] = [];
    for (const track of input.authoring?.effect_tracks ?? []) for (const clip of track.clips) local.push({ ref: clip.source, kind: "audio" });
    for (const shot of input.authoring?.shots ?? []) {
      if(shot.source_work){
        if(!original||!this.options.creationAuthority?.originalSourceSelection||!this.options.creationAuthority.readOriginalSource)throw Error("pipeline_source_logical_creation_required");
        if(request.pipeline_id!=="standard")throw Error("pipeline_source_asset_strategy_mismatch");
        const selection=await this.options.creationAuthority.originalSourceSelection(original.parent.operation_id,shot.source_work,{role:"visual",shot_id:shot.id},signal);
        if(selection.artifact.kind!==shot.visual_kind)throw Error("pipeline_source_original_kind_mismatch");
        assertOriginalCreationSourceTarget(selection,requireVideoCreationDocument(original.parent.document));
        await this.options.creationAuthority.readOriginalSource(selection,signal);
      }
      if (shot.source && shot.visual_kind !== "graphic") local.push({ ref: shot.source, kind: "assets" in input ? input.assets.find(asset => same(asset.resource, shot.source))?.kind ?? shot.visual_kind : shot.visual_kind });
      if (shot.source_artifact) {
        const source = await new DesktopPipelineTerminalOwner(this.options).readCompleted(shot.source_artifact, signal);
        if (source.owner.workspace.project_id !== undefined && source.owner.workspace.project_id !== workspace.project_id) throw Error("pipeline_source_scope_mismatch");
      }
    }
    if ("assets" in input) for (const asset of input.assets) local.push({ ref: asset.resource, kind: asset.kind });
    if (input.bgm.mode !== "none" && input.bgm.music) local.push({ ref: input.bgm.music, kind: "audio" });
    const supported = new Set(["image/png", "image/jpeg", "image/webp", "video/mp4", "video/quicktime", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4"]);
    for (const source of local) {
      signal.throwIfAborted();
      if (source.ref.task_id !== taskId) throw Error("pipeline_source_resource_task_mismatch");
      const stream = await this.#largeVisionVideo(input, source.ref, source.kind, signal);
      if (stream) {
        if (await this.options.temporaryVideoHostingEnabled?.() !== true) throw Error("pipeline_source_hosting_disabled");
        for await (const _chunk of stream.chunks) signal.throwIfAborted();
        continue;
      }
      const value = await this.options.resources.resolve(source.ref, signal);
      if (!value.mediaType.startsWith(`${source.kind}/`) || !supported.has(value.mediaType)) throw Error("pipeline_source_media_type_unsupported");
    }
  }
  materializeProduced(selection:Parameters<typeof materializeProducedSource>[1],signal:AbortSignal,readOnly=false){return materializeProducedSource(this.options,selection,this.verifyReceipt.bind(this),signal,readOnly);}
  async verifyGenerationSource(proof:import("@onepix/application").ContinuityGenerationSource,expected:{task_id:string;pipeline_id:string;request_digest:string},signal:AbortSignal){
    const owner=await this.verifyReceipt(proof.source_receipt,signal),publication=await this.#store.publication(owner.id);
    if(!publication||owner.phase!=="storyboard"||owner.run.task_id!==expected.task_id||owner.run.pipeline_id!==expected.pipeline_id||owner.request_digest!==expected.request_digest||!same(owner.logical_selection,proof.selection)||!same(owner.intended.artifact,proof.artifact)||!same(publication.artifact,proof.artifact)||!same(publication.source_receipt,proof.source_receipt)||!same(publication.generation_resource,proof.resource))throw Error("continuity_original_publication_mismatch");
  }
  async verifyReceipt(ref: import("@onepix/domain").ResourceRef, signal: AbortSignal) {
    const resolved = await this.options.resources.resolve(ref, signal);
    const receipt: unknown = JSON.parse(new TextDecoder().decode(resolved.bytes));
    if (!receipt || typeof receipt !== "object" || !("id" in receipt) || typeof receipt.id !== "string") throw Error("pipeline_source_receipt_invalid");
    const owner = await this.#store.get(receipt.id), publication = await this.#store.publication(receipt.id);
    if (!owner || !publication || !same(publication.source_receipt, ref) || !same(receipt, { schema_version: 1, kind: "pipeline-source", id: owner.id, owner_digest: compositionDigest(owner) })) throw Error("pipeline_source_receipt_binding_mismatch");
    if(owner.selection.kind==="current-produced"){const result=await this.materializeProduced(owner.selection,signal,true);if(!same(result.artifact,publication.artifact))throw Error("pipeline_source_receipt_artifact_mismatch");return owner;}
    if(owner.run.pipeline_id==="short-drama")throw Error("drama_source_requires_native_adoption");
    const verified = await this.materialize({ task_id: owner.run.task_id, pipeline_id: owner.run.pipeline_id, context: owner.checkpoint.context, phase: owner.phase, ...(owner.production_plan?{production_plan:owner.production_plan}:{}), ...(owner.feedback_derivation?{feedback_derivation:owner.feedback_derivation}:{}), kind: owner.intended.artifact.kind as "image" | "video" | "audio", source: owner.logical_selection ?? owner.selection }, signal, "read");
    if (!same(verified.artifact, publication.artifact)) throw Error("pipeline_source_receipt_artifact_mismatch");
    return owner;
  }
  /** Closed native-video receipts are evidence reads only; never replay materialization. */
  async verifyCompletedReceipt(ref:import("@onepix/domain").ResourceRef,expected:import("@onepix/application").PipelineRunCompositionRecord["run"],signal:AbortSignal){
    signal.throwIfAborted();
    const {owner,publication}=await readCompletedSourceReceiptProof({resources:this.options.resources,store:this.#store},ref,expected,signal);
    // The shared proof reader deliberately grants no current authority or bytes.
    if(owner.selection.kind!=="task-resource"||owner.source.kind!=="task-resource")throw Error("pipeline_source_completed_receipt_mismatch");
    const selection=owner.selection;
    const revalidate=async()=>{
      const [run,workspace]=await Promise.all([this.options.tasks.loadRun(owner.run.task_id),this.options.workspaces.load(owner.run.task_id)]);
      signal.throwIfAborted();
      if(!run||run.status!=="completed"||!same(pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin}),owner.run)||!same(workspace,owner.workspace))throw Error("pipeline_source_completed_owner_mismatch");
      const path=join(await realpath(this.options.tasksRoot),owner.run.task_id),[resolvedPath,stat]=await Promise.all([realpath(path),lstat(path)]);
      if(resolvedPath!==path||!stat.isDirectory()||stat.isSymbolicLink()||compositionDigest({path:resolvedPath,dev:stat.dev,ino:stat.ino})!==owner.workspace_root_digest)throw Error("pipeline_source_workspace_missing");
      const origin=owner.run.origin;if(origin.kind!=="creation")throw Error("pipeline_source_completed_owner_mismatch");
      const original=await this.options.creationAuthority?.resolveProducerOwner(origin.operation_id,signal,true);
      if(!original||original.run.status!=="completed"||original.parent.task_id!==owner.run.task_id||original.parent.task_session_id!==origin.task_session_id||
        !same(original.parent.request,owner.request)||original.parent.input_digest!==owner.request_digest||!same(owner.creation_proof,{operation_id:origin.operation_id,admission_digest:compositionDigest(original.parent)})||
        (workspace!.project_id?"project":"global")!==original.parent.scope||workspace!.project_id!==original.parent.project_id)throw Error("pipeline_source_original_creation_mismatch");
    };
    await revalidate();
    const input = owner.run.pipeline_id === "asset-based" ? assetBasedInputSchema.parse(owner.request.input) : standardInputSchema.parse(owner.request.input);
    const stream = await this.#largeVisionVideo(input, selection.ref, "video", signal);
    const source = stream ?? await this.options.resources.resolve(selection.ref, signal);
    const extension = owner.source.media_type === "video/mp4" ? "mp4" : owner.source.media_type === "video/quicktime" ? "mov" : undefined;
    if (!extension || source.mediaType !== owner.source.media_type || source.displayName !== owner.source.display_name || source.size !== owner.source.size ||
        owner.intended.path !== `assets/${owner.intended.artifact.id}.${extension}`) throw Error("pipeline_source_completed_bytes_mismatch");
    if ("chunks" in source) {
      for await (const _chunk of source.chunks) signal.throwIfAborted();
    } else if (!same(source.reference,selection.ref) || source.bytes.length !== source.size ||
        createHash("sha256").update(source.bytes).digest("hex") !== selection.ref.digest) throw Error("pipeline_source_completed_bytes_mismatch");
    await verifiedCompositionBytes(this.options.artifacts,publication.artifact,publication.record,signal);
    await revalidate();
    const current=await this.#store.get(owner.id),published=await this.#store.publication(owner.id);
    if(!same(current,owner)||!same(published,publication))throw Error("pipeline_source_completed_receipt_changed");
    signal.throwIfAborted();return owner;
  }
  async materialize(raw: FullPipelineMaterializeRequest, signal: AbortSignal, mode:import("@onepix/application").PhaseFeedbackAuthorityMode="fresh_effect"): Promise<FullPipelineMaterializedSource> {
    signal.throwIfAborted();
    const logical_selection = raw.source.kind === "creation-work" ? creationWorkSourceSelectorSchema.parse(raw.source) : undefined;
    const runValue = await this.options.tasks.loadRun(raw.task_id);
    if (!runValue || runValue.status !== "running" && !(raw.feedback_derivation && (runValue.status === "awaiting_review" || mode === "read" && runValue.status === "completed")) || runValue.pipeline_id !== raw.pipeline_id) throw Error("pipeline_source_original_run_missing");
    let feedback:Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["feedbackAuthority"]>["verify"]>>|undefined;
    if(raw.feedback_derivation){
      if(raw.phase!=="storyboard"||raw.production_plan||!this.options.feedbackAuthority)throw Error("pipeline_source_feedback_authority_required");
      feedback=await this.options.feedbackAuthority.verify(raw.feedback_derivation,mode,signal);
      if(feedback.parent.task_id!==runValue.task_id)throw Error("pipeline_source_feedback_run_mismatch");
    }
    if(logical_selection && (runValue.origin?.kind !== "creation" || !this.options.creationAuthority?.originalSourceSelection)) throw Error("pipeline_source_logical_creation_required");
    const selection = pipelineSourceSelectionSchema.parse(logical_selection && runValue.origin?.kind === "creation" ? await this.options.creationAuthority!.originalSourceSelection!(runValue.origin.operation_id,logical_selection.original,logical_selection.target,signal) : raw.source);
    if (selection.kind === "creation-artifact" && (runValue.origin?.kind !== "creation" || runValue.origin.operation_id !== selection.parent_operation_id || selection.artifact.kind !== raw.kind)) throw Error("pipeline_source_creation_origin_mismatch");
    const run = pipelineRunCompositionIdentitySchema.parse({ task_id: runValue.task_id, created_at: runValue.created_at, pipeline_id: runValue.pipeline_id, pipeline_version: runValue.pipeline_version, provider_invocation_scope: runValue.provider_invocation_scope, origin: runValue.origin });
    const phase = raw.phase ?? "production";
    const id = `source_${compositionDigest([run, phase, selection, raw.kind,...(logical_selection?[logical_selection]:[]),...(raw.feedback_derivation?[raw.feedback_derivation]:[])])}`, previous = await this.#store.get(id);
    const sealed = raw.production_plan ? await readSealedProductionPlan(this.options, run.task_id, signal) : undefined;
    if (sealed && (!same(sealed.plan, raw.production_plan) || !same(sealed.owner.run, run))) throw Error("pipeline_source_production_plan_mismatch");
    if (phase === "production" && selection.kind === "creation-artifact" && !sealed) throw Error("pipeline_source_production_plan_required");
    const checkpoint = previous?.checkpoint ?? feedback?.checkpoint ?? sealed?.checkpoint ?? await this.options.checkpoints.load(run.task_id);
    if (!checkpoint || !same(checkpoint.context, raw.context)) throw Error("pipeline_source_original_checkpoint_missing");
    const request = pipelineRequestSchema.parse(checkpoint.original_request ?? { schema_version: 1, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, input: checkpoint.context.input });
    if (compositionDigest(request) !== checkpoint.request_sha256 || !same(request.input, checkpoint.context.input)) throw Error("pipeline_source_original_request_mismatch");
    const input = raw.pipeline_id === "standard" ? standardInputSchema.parse(request.input) : assetBasedInputSchema.parse(request.input);
    const policy = productionPhasePolicySchema.parse(input.production_phase);
    const selected = input.authoring?.shots?.some(shot => selection.kind === "task-resource" ? same(shot.source, selection.ref) && shot.visual_kind === raw.kind : selection.kind === "specialized-output" && same(shot.source_artifact, selection.artifact) && raw.kind === "video") || ("assets" in input && selection.kind === "task-resource" && input.assets.some(asset => same(asset.resource, selection.ref) && asset.kind === raw.kind));
    const selectedEffect = selection.kind === "task-resource" && raw.kind === "audio" && input.authoring?.effect_tracks?.some(track => track.clips.some(clip => same(clip.source, selection.ref)));
    const selectedMusic = selection.kind === "task-resource" && raw.kind === "audio" && input.bgm.mode !== "none" && same(input.bgm.music, selection.ref);
    if (selection.kind !== "creation-artifact" && !selected && !selectedMusic && !selectedEffect) throw Error("pipeline_source_not_originally_selected");
    const path = join(await realpath(this.options.tasksRoot), run.task_id), [resolved, stat, workspace] = await Promise.all([realpath(path), lstat(path), this.options.workspaces.load(run.task_id)]);
    if (!workspace || !stat.isDirectory() || stat.isSymbolicLink() || resolved !== path) throw Error("pipeline_source_workspace_missing");
    const workspace_root_digest = compositionDigest({ path: resolved, dev: stat.dev, ino: stat.ino });
    let creation_proof: import("@onepix/application").PipelineSourceMaterialization["creation_proof"];
    let originalAdmission: Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["creationAuthority"]>["resolveProducerOwner"]>> | undefined;
    if (run.origin.kind === "creation") {
      const admission = await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id, signal);
      if (!admission || admission.parent.task_id !== run.task_id || admission.run.created_at !== run.created_at || !same(admission.parent.request, request)) throw Error("pipeline_source_original_creation_mismatch");
      originalAdmission = admission;
      creation_proof = { operation_id: admission.parent.operation_id, admission_digest: compositionDigest(admission.parent) };
    }
    const revalidate = async () => {
      signal.throwIfAborted();
      const active = await this.options.tasks.loadRun(run.task_id);
      if (!active || active.status !== "running" && !(feedback && (active.status === "awaiting_review" || mode === "read" && active.status === "completed")) || !same(pipelineRunCompositionIdentitySchema.parse({task_id:active.task_id,created_at:active.created_at,pipeline_id:active.pipeline_id,pipeline_version:active.pipeline_version,provider_invocation_scope:active.provider_invocation_scope,origin:active.origin}), run)) throw Error("pipeline_source_original_run_changed");
      if(feedback){
        const current=await this.options.feedbackAuthority!.verify(raw.feedback_derivation!,mode,signal);
        if(!same(current.document,feedback.document)||!same(current.checkpoint,feedback.checkpoint))throw Error("pipeline_source_feedback_changed");
      }
      if (originalAdmission) {
        const current = await this.options.creationAuthority!.resolveProducerOwner(originalAdmission.parent.operation_id, signal);
        if (!same(current.parent, originalAdmission.parent)) throw Error("pipeline_source_original_creation_mismatch");
      }
      if (sealed) {
        const current = await readSealedProductionPlan(this.options, run.task_id, signal);
        if (!same(current.plan, sealed.plan) || current.creation && (!same(current.creation.state.document, sealed.plan.document) || current.creation.state.session.pending_review)) throw Error("pipeline_source_current_production_mismatch");
      }
      if (selection.kind === "creation-artifact") {
        if (!originalAdmission || !same(creation_proof, {operation_id:selection.parent_operation_id,admission_digest:selection.admission_digest})) throw Error("pipeline_source_original_creation_mismatch");
        if (sealed && !sealed.creation) throw Error("pipeline_source_creation_phase_required");
        if(selection.target.role==="visual") {
          const target=selection.target,shot=input.authoring?.shots?.find(row=>row.id===target.shot_id);
          if(shot && shot.visual_kind!==raw.kind)throw Error("pipeline_source_original_kind_mismatch");
          if(raw.pipeline_id==="asset-based")throw Error("pipeline_source_asset_strategy_mismatch");
          const override=(sealed?.plan??feedback?.projection)?.source_overrides.some(row=>row.shot_id===target.shot_id&&same(row.artifact,selection.original));
          if(phase==="production"&&!override&&!same(shot?.source_work,selection.original))throw Error("pipeline_source_final_strategy_mismatch");
          if(logical_selection&&!override&&!same(shot?.source_work,logical_selection.original))throw Error("pipeline_source_logical_not_originally_selected");
        }
        const projection=sealed?.plan??feedback?.projection;
        assertOriginalCreationSourceTarget(selection, requireVideoCreationDocument(originalAdmission.parent.document), projection ? {projection,allowSourceSelection:policy.automatic_repair.remedies.includes("source-selection")} : undefined);
      }
    };
    await revalidate();
    if(mode!=="fresh_effect"&&raw.feedback_derivation){
      const published=previous&&await this.#store.publication(id);
      if(!previous||!published)throw Error("pipeline_source_materialization_unknown");
      if(!same(previous.feedback_derivation,raw.feedback_derivation)||published.owner_digest!==compositionDigest(previous)||!same(previous.checkpoint,checkpoint)||!same(previous.selection,selection)||!same(previous.workspace,workspace)||previous.workspace_root_digest!==workspace_root_digest||!same(previous.intended.artifact,published.artifact))throw Error("pipeline_source_publication_owner_mismatch");
      if(selection.kind==="creation-artifact"){
        const original=await this.options.creationAuthority!.readOriginalSource!(selection,signal);
        if(previous.source.kind!=="creation-artifact"||!same(previous.source.record,original.record)||!same(previous.source.provenance,original.provenance))throw Error("pipeline_source_original_proof_changed");
      }
      await verifiedCompositionBytes(this.options.artifacts,published.artifact,published.record,signal);
      if(selection.kind==="creation-artifact"&&selection.target.role==="continuity"){
        if(!published.generation_resource)throw Error("pipeline_source_generation_binding_missing");
        await verifyContinuityResource(this.options.resources,published.artifact,published.generation_resource,signal);
      }
      return {artifact:published.artifact,path:published.record.path,size:published.record.size,source_receipt:published.source_receipt,...(published.generation_resource?{generation_resource:published.generation_resource}:{}),probe:published.probe===null?null:normalizedProbeSchema.parse(published.probe)};
    }
    let bytes: Uint8Array | undefined, extension: string, source;
    let videoStream: Awaited<ReturnType<NonNullable<typeof this.options.resources.snapshotStream>>> | undefined;
    if (selection.kind === "task-resource") {
      if (selection.ref.task_id !== run.task_id) throw Error("pipeline_source_resource_task_mismatch");
      videoStream = await this.#largeVisionVideo(input, selection.ref, raw.kind, signal);
      if (videoStream && !previous && await this.options.temporaryVideoHostingEnabled?.() !== true) throw Error("pipeline_source_hosting_disabled");
      const value = videoStream ?? await this.options.resources.resolve(selection.ref, signal);
      const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a" };
      if (!value.mediaType.startsWith(`${raw.kind}/`) || !extensions[value.mediaType]) throw Error("pipeline_source_media_type_unsupported");
      if ("bytes" in value) bytes = value.bytes;
      extension = extensions[value.mediaType]!;
      source = { kind: "task-resource" as const, ref: selection.ref, display_name: value.displayName, media_type: value.mediaType, size: value.size };
    } else if (selection.kind === "creation-artifact") {
      if (!this.options.creationAuthority?.readOriginalSource) throw Error("pipeline_source_creation_reader_required");
      const original = await this.options.creationAuthority.readOriginalSource(selection, signal);
      bytes = original.bytes; extension = extname(original.record.path).slice(1).toLowerCase();
      if (!/^[a-z0-9]{1,8}$/u.test(extension)) throw Error("pipeline_source_media_extension_invalid");
      source = {kind:"creation-artifact" as const,artifact:selection.artifact,selection,record:original.record,...(original.provenance?{provenance:original.provenance}:{})};
    } else {
      const terminal = await new DesktopPipelineTerminalOwner(this.options).readCompleted(selection.artifact, signal);
      if (terminal.owner.workspace.project_id !== undefined && terminal.owner.workspace.project_id !== workspace.project_id) throw Error("pipeline_source_scope_mismatch");
      bytes = await verifiedCompositionBytes(this.options.artifacts, selection.artifact, terminal.record, signal); extension = "mp4";
      source = { kind: "specialized-output" as const, artifact: selection.artifact, terminal_id: terminal.owner.id, terminal_digest: compositionDigest(terminal.owner), record: terminal.record };
    }
    const digest = selection.kind === "task-resource" ? selection.ref.digest : selection.artifact.digest;
    const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${compositionDigest(id).slice(0, 26)}`, task_id: run.task_id, kind: raw.kind, digest });
    const intended = { artifact, path: relativeArtifactPathSchema.parse(`assets/${artifact.id}.${extension}`) };
    const owner = pipelineSourceMaterializationSchema.parse({ schema_version: 1, id, phase, run, request, request_digest: checkpoint.request_sha256, checkpoint, checkpoint_digest: compositionDigest(checkpoint), ...(sealed?{production_plan:sealed.plan}:{}), ...(raw.feedback_derivation?{feedback_derivation:raw.feedback_derivation}:{}), workspace, workspace_root_digest, selection, ...(logical_selection?{logical_selection}:{}), source, intended, ...(creation_proof ? { creation_proof } : {}) });
    await revalidate();
    if (mode === "read" && (!previous || !await this.#store.publication(id))) throw Error("pipeline_source_materialization_unknown");
    const admitted = await this.#store.admit(owner), published = await this.#store.publication(id);
    if (published) {
      if (published.owner_digest !== compositionDigest(owner)) throw Error("pipeline_source_publication_owner_mismatch");
      await verifiedCompositionBytes(this.options.artifacts, artifact, published.record, signal);
      if(selection.kind==="creation-artifact"&&selection.target.role==="continuity"){
        if(!published.generation_resource)throw Error("pipeline_source_generation_binding_missing");
        await verifyContinuityResource(this.options.resources,artifact,published.generation_resource,signal);
      }
      return { artifact, path: published.record.path, size: published.record.size, source_receipt: published.source_receipt, ...(published.generation_resource?{generation_resource:published.generation_resource}:{}), probe: published.probe === null ? null : normalizedProbeSchema.parse(published.probe) };
    }
    let copied;
    if (!admitted.created) {
      copied = (await this.options.artifacts.list(run.task_id)).find(record => record.path === intended.path);
      if (!copied) throw Error("pipeline_source_materialization_unknown");
      if (videoStream) {
        if (copied.size !== videoStream.size) throw Error("pipeline_source_original_proof_changed");
        for await (const _chunk of videoStream.chunks) signal.throwIfAborted();
      } else if (!bytes || copied.size !== bytes.byteLength || createHash("sha256").update(bytes).digest("hex") !== artifact.digest) {
        throw Error("pipeline_source_original_proof_changed");
      }
      await verifiedCompositionBytes(this.options.artifacts, artifact, copied, signal);
    }
    await revalidate();
    // An existing immutable artifact is verified in place and only its matching pending marker is settled.
    const publish = { task_id: run.task_id, kind: raw.kind, path: intended.path };
    const record = videoStream && this.options.artifacts.putStream
      ? await this.options.artifacts.putStream({ ...publish, size: videoStream.size, sha256: videoStream.sha256, chunks: videoStream.chunks, admit: async () => signal.throwIfAborted() })
      : bytes && await this.options.artifacts.put({ ...publish, bytes });
    if (!record) throw Error("pipeline_source_stream_unavailable");
    if (videoStream) await revalidate();
    if (copied && !same(record, copied)) throw Error("pipeline_source_publication_owner_mismatch");
    await verifiedCompositionBytes(this.options.artifacts, artifact, record, signal);
    const executor = new FfmpegMediaExecutor({ artifactStore: this.options.artifacts, runtime: this.options.runtime, utilityRoot: this.options.utilityRoot, inputBytes: { resolve: async ref => same(ref, artifact) ? verifiedCompositionBytes(this.options.artifacts, artifact, record, signal) : undefined } });
    const result = await executor.execute({ kind: "probe", operation: "collect_stable_probe", ...(raw.kind === "image" ? { inspection: "composition" as const } : {}), media: artifact }, { taskId: run.task_id, correlationId: `correlation_${compositionDigest(id).slice(0, 26)}`, signal });
    if (raw.kind === "image" ? result.kind !== "composition-source" : result.kind !== "probe") throw Error("pipeline_source_probe_mismatch");
    const probe = result.kind === "probe" ? normalizedProbeSchema.parse(result.probe) : null;
    await revalidate();
    if(selection.kind === "creation-artifact") {
      const original=await this.options.creationAuthority!.readOriginalSource!(selection,signal);
      if(source.kind!=="creation-artifact"||!same(original.record,source.record)||!same(original.provenance,source.provenance))throw Error("pipeline_source_original_proof_changed");
    }
    const generation_resource=selection.kind==="creation-artifact"&&selection.target.role==="continuity"?await copyContinuityResource(this.options.resources,artifact,bytes!,extension,revalidate,signal):undefined;
    await revalidate();
    const source_receipt = await this.options.resources.putJson(run.task_id, { schema_version: 1, kind: "pipeline-source", id, owner_digest: compositionDigest(owner) }, signal);
    await this.#store.publish({ schema_version: 1, id, owner_digest: compositionDigest(owner), artifact, record, source_receipt, ...(generation_resource?{generation_resource}:{}), probe: probe === null ? null : historyJsonValueSchema.parse(probe) });
    return { artifact, path: record.path, size: record.size, probe, source_receipt, ...(generation_resource?{generation_resource}:{}) };
  }
}
