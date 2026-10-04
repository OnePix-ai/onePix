import {retainedAudioSource,retainedAudioTargets} from "./retained-audio-sources.js";
import {readSealedProductionPlan} from "./production-plan-owner.js";
import {verifyFeedbackStoryboardSources} from "./phase-feedback-storyboard.js";
import {feedbackStoryboardOwnerId} from "./phase-feedback-authority.js";
import { DesktopPipelineSourceOwner } from "./pipeline-source-owner.js";
import type { FullPipelineMaterializeRequest } from "@onepix/pipelines";
import type { PipelineRunStyleScenes } from "./pipeline-run-style-owner.js";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalCreationValue, capabilitySelectionSchema, standardInputSchema, assetBasedInputSchema, pipelineRunCompositionIdentitySchema,
  pipelineRunCompositionRecordSchema, selectedCompositionArtifacts,
  type CheckpointStore, type PipelineRunCompositionRecord, type TaskStore,
} from "@onepix/application";
import { creationDocumentSchema, historyJsonValueSchema, pipelineRequestSchema, type ResourceRef } from "@onepix/domain";
import { compositionSourceEvidenceSchema, planComposition, type CompositionScene } from "@onepix/media";
import { FfmpegMediaExecutor } from "@onepix/media/node";
import { FileCompositionExecutionStore, FilePipelineRunCompositionStore, type TaskWorkspaceStore } from "@onepix/persistence";
import type { FullPipelineCompositionPort, FullPipelineCompositionRequest, FullPipelineCompositionPublication } from "@onepix/pipelines";
import { assetBasedArtifactInventoryItemSchema, standardArtifactInventoryItemSchema } from "@onepix/pipelines/composition-sources";
import { compositionDigest, verifiedCompositionBytes, type DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
import { CompositionExecutionService, type CompositionExecutionServiceOptions, type AuthorizedCompositionExecution, type VerifiedCompositionPublication } from "../media/composition-execution-service.js";

const materializedFacts = (item: { artifact: unknown; path: unknown; size_bytes: unknown; probe?: unknown; source_receipt?: unknown }) => [item.artifact, item.path, item.size_bytes, item.probe ?? null, item.source_receipt ?? null];
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
export function requiresPipelineSourceReceipt(operation: string, shot: { source?: unknown; source_artifact?: unknown; source_work?: unknown } | undefined) {
  return operation === "materialized" || operation === "music" || operation === "effect" || operation === "visual" && Boolean(shot?.source || shot?.source_artifact || shot?.source_work);
}
export async function verifyPipelineSourceInventory(
  inventory: readonly { operation: string; frame_index: number | null; artifact: import("@onepix/domain").ArtifactRef; source_receipt?: ResourceRef | undefined; effect_source?: ResourceRef | undefined }[],
  input: ReturnType<typeof ownerSourceInput>,
  expected: Pick<import("@onepix/application").PipelineSourceMaterialization, "run" | "request" | "workspace" | "workspace_root_digest">,
  verify: (ref: ResourceRef) => Promise<import("@onepix/application").PipelineSourceMaterialization>,
  plan?: import("@onepix/application").ProductionPlan,
) {
  const materializations=new Map<string,import("@onepix/application").PipelineSourceMaterialization>();
  // Dependencies need their original proof even when only the generated result enters the timeline.
  for (const item of inventory) {
    const originalShot = item.frame_index === null ? undefined : input?.authoring?.shots?.[item.frame_index];
    const target=item.frame_index===null?undefined:plan?.effective.shots[item.frame_index]?.id??originalShot?.id;
    const override=plan?.source_overrides.find(value=>value.shot_id===target);
    const shot=override?{...originalShot,id:target,source:undefined,source_artifact:undefined,source_work:override.artifact}:originalShot;
    if (requiresPipelineSourceReceipt(item.operation, shot) && !item.source_receipt) throw Error("pipeline_composition_materialized_receipt_missing");
    if (!item.source_receipt) continue;
    const materialization = await verify(item.source_receipt);
    const selectedSource = item.operation === "effect" ? item.effect_source : item.operation === "music" ? input?.bgm.music : shot?.source;
    const selectedArtifact = item.operation === "visual" ? shot?.source_artifact : undefined;
    const logical=item.operation==="visual"||item.operation==="materialized"?shot?.source_work:undefined;
    if (logical&&!same(materialization.logical_selection,{kind:"creation-work",original:logical,target:{role:"visual",shot_id:target}})||plan&&!same(materialization.production_plan,plan)||materialization.phase !== "production" || !same(materialization.run, expected.run) || !same(materialization.request, expected.request) || !same(materialization.workspace, expected.workspace) || materialization.workspace_root_digest !== expected.workspace_root_digest || !same(materialization.intended.artifact, item.artifact) ||
        selectedSource && !same(materialization.selection, { kind: "task-resource", ref: selectedSource }) || selectedArtifact && !same(materialization.selection, { kind: "specialized-output", artifact: selectedArtifact })) throw Error("pipeline_composition_source_materialization_mismatch");
    materializations.set(canonicalCreationValue(item.source_receipt),materialization);
  }
  return materializations;
}

export interface DesktopPipelineRunCompositionPortOptions extends Omit<CompositionExecutionServiceOptions, "authority" | "store"> {
  readonly resources:CompositionExecutionServiceOptions["resources"] & Partial<Pick<import("@onepix/persistence").TaskResourceStore,"putDerivedMedia">>;
  readonly recipes?: import("./pipeline-recipe-owner.js").PipelineRecipeOwner;
  readonly styleScenes?: PipelineRunStyleScenes;
  readonly stylePreparation?: Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation, "prepare"> & Partial<Pick<import("../resources/system-style-preparation.js").DesktopSystemStylePreparation,"verifyChoice">>;
  readonly root: string;
  readonly tasksRoot: string;
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
  readonly checkpoints: CheckpointStore;
  /** Required only for a run with real creation provenance. */
  readonly creationAuthority?: Pick<DesktopCreationCompositionAuthority, "resolveProducerOwner"> & Partial<Pick<DesktopCreationCompositionAuthority, "readOriginalSource" | "originalSourceSelection" | "verifyProducerPhaseIntent">>;
  readonly sessions?: import("@onepix/application").CreationSessionStore;
  readonly feedbackAuthority?:Pick<import("./phase-feedback-authority.js").DesktopPhaseFeedbackAuthority,"verify">;
}
const intentOf = (owner: PipelineRunCompositionRecord) => ({
  execution_id: owner.execution_id,
  owner: { kind: "pipeline-run" as const, admission_id: owner.id, task_id: owner.run.task_id, run_created_at: owner.run.created_at, request_digest: owner.request_digest },
});
/** Trusted original-run adapter below scheduling and above the shared deterministic compiler. */
export class DesktopPipelineRunCompositionPort implements FullPipelineCompositionPort {
  readonly #owners: FilePipelineRunCompositionStore;
  readonly #executions: FileCompositionExecutionStore;
  constructor(readonly options: DesktopPipelineRunCompositionPortOptions) {
    this.#owners = new FilePipelineRunCompositionStore(options.root);
    this.#executions = new FileCompositionExecutionStore(options.root);
  }
  async prepare(taskId: string, signal: AbortSignal) {
    if (!this.options.stylePreparation) throw Error("pipeline_style_preparation_required");
    const checkpoint = await this.options.checkpoints.load(taskId);
    if (!checkpoint?.original_request || compositionDigest(checkpoint.original_request) !== checkpoint.request_sha256) throw Error("pipeline_original_recipe_request_missing");
    const request = pipelineRequestSchema.parse(checkpoint.original_request), input = ownerSourceInput(request.input, request.pipeline_id);
    if (!input) throw Error("pipeline_original_recipe_request_invalid");
    if (!this.options.recipes && (input.authoring?.recipe || input.authoring?.shots?.some(shot => shot.recipe))) throw Error("pipeline_recipe_service_required");
    const recipes = await this.options.recipes?.prepare(input.authoring, signal);
    await new DesktopPipelineSourceOwner(this.options).preflight(taskId, request, signal);
    const style = await this.options.stylePreparation.prepare(taskId, signal);
    return { ...style, ...(recipes ? { recipes } : {}) };
  }
  materialize(request: FullPipelineMaterializeRequest, signal: AbortSignal) { return new DesktopPipelineSourceOwner(this.options).materialize(request, signal); }
  async #workspace(taskId: string) {
    const path = join(await realpath(this.options.tasksRoot), taskId), [resolved, stat, workspace] = await Promise.all([realpath(path), lstat(path), this.options.workspaces.load(taskId)]);
    if (!workspace || !stat.isDirectory() || stat.isSymbolicLink() || resolved !== path) throw Error("pipeline_composition_workspace_missing");
    return { workspace, root_digest: compositionDigest({ path: resolved, dev: stat.dev, ino: stat.ino }) };
  }
  async #original(request: FullPipelineCompositionRequest, signal: AbortSignal, mustExist = false, historical = false, freshDerivative = false) {
    signal.throwIfAborted();
    const run = await this.options.tasks.loadRun(request.task_id);
    if (!run || run.task_id !== request.task_id || run.pipeline_id !== request.pipeline_id || run.pipeline_version !== "1.0.0" || !run.origin) throw Error("pipeline_composition_original_run_mismatch");
    let feedback:Awaited<ReturnType<NonNullable<DesktopPipelineRunCompositionPortOptions["feedbackAuthority"]>["verify"]>>|undefined;
    if(request.feedback_derivation){
      if(request.phase!=="storyboard"||!this.options.feedbackAuthority)throw Error("pipeline_composition_feedback_authority_required");
      feedback=await this.options.feedbackAuthority.verify(request.feedback_derivation,mustExist&&!freshDerivative?"read":"fresh_effect",signal);
      if(feedback.parent.task_id!==run.task_id||!same(request.document,feedback.document)||!same(request.context,feedback.checkpoint.context))throw Error("pipeline_composition_feedback_binding_mismatch");
    }
    const identity = pipelineRunCompositionIdentitySchema.parse({ task_id: run.task_id, created_at: run.created_at, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, provider_invocation_scope: run.provider_invocation_scope, origin: run.origin });
    const id = request.feedback_derivation?feedbackStoryboardOwnerId(request.feedback_derivation):`pipeline_${compositionDigest(identity)}${request.phase === "storyboard" ? "_storyboard" : ""}`, existing = await this.#owners.get(id), workspace = await this.#workspace(run.task_id);
    const originalCreation = run.origin.kind === "creation"
      ? await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id, signal, historical)
      : undefined;
    if (run.origin.kind === "creation" && (!originalCreation || originalCreation.parent.task_session_id !== run.origin.task_session_id)) throw Error("pipeline_composition_original_creation_mismatch");
    const creation = originalCreation ? { operation_id: originalCreation.parent.operation_id, task_session_id: originalCreation.parent.task_session_id,
      admission_digest: compositionDigest(originalCreation.parent), identity_digest: originalCreation.parent.identity_digest,
      input_digest: originalCreation.parent.input_digest, source_kind: originalCreation.parent.source.kind } : undefined;
    if (existing) {
      if(!same(existing.phase.kind==="storyboard"?existing.phase.feedback_derivation:undefined,request.feedback_derivation))throw Error("pipeline_composition_feedback_binding_mismatch");
      if (!same(existing.snapshots.creation ?? null, creation ?? null)) throw Error("pipeline_composition_original_creation_mismatch");
      if (!same(existing.run, identity) || !same(existing.document, request.document) || !same(existing.checkpoint.context, request.context) || !same(existing.workspace, workspace.workspace) || existing.workspace_root_digest !== workspace.root_digest) throw Error("pipeline_composition_original_binding_conflict");
      if(freshDerivative&&existing.phase.kind==="final"&&existing.checkpoint.context.production_plan){
        const sealed=await readSealedProductionPlan(this.options,run.task_id,signal);
        if(!same(sealed.plan,existing.checkpoint.context.production_plan)||sealed.creation&&(!same(sealed.creation.state.document,sealed.plan.document)||sealed.creation.state.session.pending_review))throw Error("pipeline_composition_sealed_plan_mismatch");
        if(sealed.creation){
          if(!originalCreation||!this.options.creationAuthority?.verifyProducerPhaseIntent)throw Error("pipeline_composition_current_intent_authority_required");
          await this.options.creationAuthority.verifyProducerPhaseIntent(originalCreation.parent,sealed.creation.state,signal);
        }
      }
      if(feedback&&!freshDerivative)await verifyFeedbackStoryboardSources(this.options,feedback.owner,existing,request.feedback_derivation!,signal);
      return { owner: existing, run };
    }
    if (request.phase === "storyboard" || mustExist || run.status !== "running") throw Error("pipeline_composition_original_owner_missing");
    const checkpoint = await this.options.checkpoints.load(run.task_id);
    if (!checkpoint || !same(checkpoint.context, request.context)) throw Error("pipeline_composition_committed_checkpoint_missing");
    const originalRequest = pipelineRequestSchema.parse(checkpoint.original_request ?? { schema_version: 1, pipeline_id: run.pipeline_id, pipeline_version: run.pipeline_version, input: checkpoint.context.input });
    if (checkpoint.request_sha256 !== compositionDigest(originalRequest)) throw Error("pipeline_composition_original_request_mismatch");
    if (originalCreation && !same(originalCreation.parent.request, originalRequest)) throw Error("pipeline_composition_original_creation_mismatch");
    const trace = checkpoint.context.provider_snapshot;
    if (!trace || typeof trace !== "object" || Array.isArray(trace)) throw Error("pipeline_composition_provider_snapshot_missing");
    const document = creationDocumentSchema.parse(request.document), selected = selectedCompositionArtifacts(document);
    const inventorySchema = run.pipeline_id === "standard" ? standardArtifactInventoryItemSchema : assetBasedArtifactInventoryItemSchema;
    if (!Array.isArray(checkpoint.context.inventory)) throw Error("pipeline_composition_inventory_missing");
    const inventory = checkpoint.context.inventory.map(item => inventorySchema.parse(item));
    if (inventory.some((item, index) => item.artifact.task_id !== run.task_id || inventory.slice(0, index).some(previous => (previous.artifact.id === item.artifact.id || previous.path === item.path) && (!("source_receipt" in item && item.source_receipt) || !same(materializedFacts(previous), materializedFacts(item)))))) throw Error("pipeline_composition_inventory_identity_mismatch");
    const sealed=checkpoint.context.production_plan?await readSealedProductionPlan(this.options,run.task_id,signal):undefined;
    if(sealed&&!same(sealed.plan,checkpoint.context.production_plan))throw Error("pipeline_composition_sealed_plan_mismatch");
    const materializations=await verifyPipelineSourceInventory(inventory, ownerSourceInput(originalRequest.input, run.pipeline_id), { run: identity, request: originalRequest, workspace: workspace.workspace, workspace_root_digest: workspace.root_digest }, ref => new DesktopPipelineSourceOwner(this.options).verifyReceipt(ref, signal),sealed?.plan);
    const records = await this.options.artifacts.list(run.task_id), sources: PipelineRunCompositionRecord["sources"] = [];
    for (const source of selected) {
      const copied=inventory.filter(item=>{
        const proof=item.source_receipt&&materializations.get(canonicalCreationValue(item.source_receipt));
        return proof&&proof.selection.kind==="creation-artifact"&&same(proof.selection.original,{id:source.id,revision:source.revision})&&same(proof.selection.artifact,source.content)&&same(proof.intended.artifact,item.artifact);
      });
      const item = inventory.find(item => same(item.artifact, source.content))??copied[0];
      const retained=sealed&&!item&&retainedAudioTargets(sealed.plan.document,{id:source.id,revision:source.revision}).length?retainedAudioSource(document,source,sealed.owner):undefined;
      if(retained){
        if(retained.original.digest!==source.digest||item&&item.artifact.digest!==retained.artifact.digest)throw Error("pipeline_composition_retained_audio_conflict");
        const targets=retainedAudioTargets(document,{id:source.id,revision:source.revision}),proofs:import("@onepix/application").PipelineSourceMaterialization[]=[];
        for(const receipt of retained.materializations??[])proofs.push(await new DesktopPipelineSourceOwner(this.options).verifyReceipt(receipt,signal));
        if(targets.some(target=>!proofs.some(proof=>proof.selection.kind==="creation-artifact"&&same(proof.selection.original,{id:source.id,revision:source.revision})&&same(proof.selection.target,target)&&proof.intended.artifact.digest===source.digest))||!proofs.some(proof=>same(proof.intended.artifact,retained.artifact)))throw Error("pipeline_composition_retained_audio_proof_mismatch");
        await verifiedCompositionBytes(this.options.artifacts,retained.artifact,retained.record,signal);
        if(!item){sources.push(retained);continue;}
      }
      const matches = item && records.filter(record => record.path === item.path && record.task_id === run.task_id && record.kind === source.kind && record.sha256 === source.digest && record.size === item.size_bytes);
      if (!item || !matches || matches.length !== 1) throw Error("pipeline_composition_selected_source_unavailable");
      const record = matches[0]!;
      await verifiedCompositionBytes(this.options.artifacts, item.artifact, record, signal);
      const executor = new FfmpegMediaExecutor({ artifactStore: this.options.artifacts, runtime: this.options.runtime, utilityRoot: this.options.utilityRoot, inputBytes: { resolve: async ref => same(ref, item.artifact) ? verifiedCompositionBytes(this.options.artifacts, item.artifact, record, signal) : undefined } });
      const probed = await executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: item.artifact }, { taskId: run.task_id, correlationId: `correlation_${compositionDigest([id, source.id, source.revision, "probe"]).slice(0, 26)}`, signal });
      if (probed.kind !== "composition-source") throw Error("pipeline_composition_source_probe_mismatch");
      sources.push({ original: { id: source.id, revision: source.revision, digest: source.digest }, artifact: item.artifact, record,...(copied.length?{materializations:copied.map(item=>item.source_receipt!)}:{}), evidence: historyJsonValueSchema.parse(compositionSourceEvidenceSchema.parse(probed.evidence)) });
    }
    const models: import("@onepix/application").CapabilitySelection[] = [];
    const addModel = (value: unknown) => {
      const candidate = value && typeof value === "object" && !Array.isArray(value) && "selection" in value ? value.selection : value;
      const parsed = capabilitySelectionSchema.safeParse(candidate);
      if (parsed.success && !models.some(model => same(model, parsed.data))) models.push(parsed.data);
    };
    for (const field of ["text_selection", "visual", "speech", "analysis_selection", "animation"]) addModel(originalRequest.input[field]);
    const authoring = originalRequest.input.authoring;
    if (authoring && typeof authoring === "object" && !Array.isArray(authoring) && Array.isArray(authoring.shots)) {
      for (const shot of authoring.shots) if (shot && typeof shot === "object" && !Array.isArray(shot)) { addModel(shot.selection); if (shot.animation && typeof shot.animation === "object" && !Array.isArray(shot.animation)) addModel(shot.animation); }
    }
    const scope = workspace.workspace.output_policy === "global" ? { kind: "global" as const } : { kind: "project" as const, project_id: workspace.workspace.project_id! };
    const resources = [...(originalCreation?.parent.resources.map(proof => proof.ref) ?? []), ...document.resource_bindings.map(binding => binding.ref)]
      .filter((ref, index, all) => all.findIndex(candidate => same(candidate, ref)) === index);
    const parentDigest = compositionDigest({ identity, request: originalRequest, checkpoint, document, workspace, creation: creation ?? null });
    const owner = pipelineRunCompositionRecordSchema.parse({ phase: { kind: "final" }, schema_version: 1, id, execution_id: `pipeline_execution_${compositionDigest(id)}`, run: identity, request: originalRequest, request_digest: checkpoint.request_sha256,
      workspace: workspace.workspace, scope, workspace_root_digest: workspace.root_digest,
      snapshots: { provider: { id: trace.provider_snapshot_id, digest: trace.provider_snapshot_sha256 }, resources, models, ...(creation ? { creation } : {}) },
      checkpoint, checkpoint_digest: compositionDigest(checkpoint), sources, document, document_digest: compositionDigest(document),
      variant: { id: "final", revision: 0, purpose: "export", policy_version: "composition-v1" }, styles: document.resource_bindings.filter(binding => binding.ref.kind === "style").map(binding => binding.ref),
      budget: { schema_version: 1, id: `pipeline_media_${compositionDigest(id)}`, parent: { id, digest: parentDigest }, policy_version: "pipeline-composition-v1", composition: { max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 600000 }, thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30000 } },
    });
    await this.#owners.admit(owner);
    return { owner, run };
  }
  async #authorized(request: FullPipelineCompositionRequest, signal: AbortSignal): Promise<AuthorizedCompositionExecution> {
    const { owner, run } = await this.#original(request, signal);
    if (run.status !== "running" && !(run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation)) throw Error("pipeline_composition_execution_not_running");
    const styled = owner.styles.length > 0 || Boolean(owner.document.brief.title) || owner.document.shots.some(shot => shot.caption);
    if (styled && !this.options.styleScenes) throw Error("pipeline_composition_original_style_service_required");
    const preparedScenes = styled ? await this.options.styleScenes!.prepare(owner, async active => {
      const current = await this.#original(request, active);
      if (current.run.status !== "running" && !(current.run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation) || !same(current.owner, owner)) throw Error("pipeline_style_original_owner_mismatch");
    }, signal) : undefined;
    const scenes: CompositionScene[] = preparedScenes?.scenes ?? owner.document.shots.map(shot => ({ shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width: owner.document.brief.output.width, height: owner.document.brief.output.height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }));
    const source_receipts: ResourceRef[] = [];
    for (const source of owner.sources) {
      await verifiedCompositionBytes(this.options.artifacts, source.artifact, source.record, signal);
      source_receipts.push(await this.options.resources.putJson(run.task_id, { schema_version: 1, owner_id: owner.id, owner_digest: compositionDigest(owner), source }, signal));
    }
    const output = { schema_version: 1 as const, id: `art_${compositionDigest([owner.id, "final"]).slice(0, 26)}`, task_id: run.task_id, kind: "video" as const };
    const sources = owner.sources.map(source => ({ original: source.original, artifact: source.artifact, evidence: compositionSourceEvidenceSchema.parse(source.evidence) }));
    planComposition({ document: owner.document, sources, scenes, output });
    const scale = Math.min(1, 640 / Math.max(owner.document.brief.output.width, owner.document.brief.output.height));
    return { owner: { kind: "pipeline-run", id: owner.id, digest: compositionDigest(owner) }, task_id: run.task_id, scope: owner.scope, document: owner.document, document_digest: owner.document_digest,
      work_ref: await this.options.resources.putJson(run.task_id, owner.document, signal), variant: owner.variant, sources, source_receipts, scenes,
      scene_receipts: preparedScenes?.receipts ?? await Promise.all(scenes.map(scene => this.options.resources.putJson(run.task_id, { schema_version: 1, owner_id: owner.id, scene }, signal))), styles: owner.styles, output, budget: owner.budget,
      thumbnail: { output: { ...output, id: `art_${compositionDigest([owner.id, "thumbnail"]).slice(0, 26)}`, kind: "image" }, frame: 0, width: Math.max(2, Math.floor(owner.document.brief.output.width * scale / 2) * 2), height: Math.max(2, Math.floor(owner.document.brief.output.height * scale / 2) * 2), fit: "contain" },
      resolveBytes: async (ref, active) => { const source = owner.sources.find(source => same(source.artifact, ref)); return source ? verifiedCompositionBytes(this.options.artifacts, source.artifact, source.record, active) : preparedScenes?.resolveBytes(ref, active); },
    };
  }
  #publication(owner: PipelineRunCompositionRecord, result: VerifiedCompositionPublication): FullPipelineCompositionPublication {
    return { owner_id: owner.id, artifact: result.video.artifact, path: result.video.record.path, size: result.video.record.size, probe: result.video.probe, receipt_ref: result.receipt_ref, work_ref: result.binding.work_ref };
  }
  /** Restore only the authenticated immutable authored work of a completed producer. */
  async readCompletedWork(taskId: string, signal: AbortSignal) {
    const run=await this.options.tasks.loadRun(taskId);
    if(!run||run.status!=="completed"||run.origin?.kind!=="creation")throw Error("pipeline_completed_work_unavailable");
    const identity=pipelineRunCompositionIdentitySchema.parse({task_id:run.task_id,created_at:run.created_at,pipeline_id:run.pipeline_id,pipeline_version:run.pipeline_version,provider_invocation_scope:run.provider_invocation_scope,origin:run.origin});
    const owner=await this.#owners.get(`pipeline_${compositionDigest(identity)}`);
    if(!owner)throw Error("pipeline_completed_work_missing");
    const original=await this.#original({task_id:taskId,pipeline_id:owner.run.pipeline_id,document:owner.document,context:owner.checkpoint.context},signal,true,true);
    const terminal=await this.#owners.getPublication(owner.id),execution=await this.#executions.lookup(intentOf(owner));
    if(!terminal||!execution||!same(original.owner,owner)||terminal.owner_digest!==compositionDigest(owner)||execution.binding.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document)||execution.binding.document_digest!==compositionDigest(owner.document))throw Error("pipeline_completed_work_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,store:this.#executions,authority:{resolve:async()=>{throw Error("completed_work_is_readonly");}}});
    await common.verifyPublished(execution.binding,terminal.receipt_ref,signal);
    return creationDocumentSchema.parse(owner.document);
  }
  /** Read a retained storyboard through its immutable original owner, including completed history. */
  async readStoryboardPublication(ownerId:string,signal:AbortSignal){
    const owner=await this.#owners.get(ownerId),terminal=owner&&await this.#owners.getPublication(ownerId);
    if(!owner||owner.phase.kind!=="storyboard"||!terminal)throw Error("pipeline_storyboard_publication_missing");
    const original=await this.#original({phase:"storyboard",...(owner.phase.feedback_derivation?{feedback_derivation:owner.phase.feedback_derivation}:{}),task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,context:owner.checkpoint.context,document:owner.document},signal,true,true);
    if(!["running","awaiting_review","completed"].includes(original.run.status)||terminal.owner_digest!==compositionDigest(owner))throw Error("pipeline_storyboard_original_not_live");
    const execution=await this.#executions.lookup(intentOf(owner));
    if(!execution||execution.binding.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document))throw Error("pipeline_storyboard_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,store:this.#executions,authority:{resolve:async()=>{throw Error("storyboard_publication_is_readonly");}}});
    return this.#publication(owner,await common.verifyPublished(execution.binding,terminal.receipt_ref,signal));
  }
  /** Read-only report facts from the same exact owner and verified native publication. */
  async readQualityPublication(ownerId:string,signal:AbortSignal){
    const owner=await this.#owners.get(ownerId),terminal=owner&&await this.#owners.getPublication(ownerId);
    if(!owner||!terminal||owner.run.origin.kind!=="creation")throw Error("quality_original_publication_missing");
    const original=await this.#original({...(owner.phase.kind==="storyboard"?{phase:"storyboard" as const,...(owner.phase.feedback_derivation?{feedback_derivation:owner.phase.feedback_derivation}:{})}:{}),task_id:owner.run.task_id,pipeline_id:owner.run.pipeline_id,context:owner.checkpoint.context,document:owner.document},signal,true,true);
    if(!same(original.owner,owner)||(owner.phase.kind==="storyboard"?!["running","awaiting_review","completed"].includes(original.run.status):original.run.status!=="completed"))throw Error("quality_original_publication_unavailable");
    const execution=await this.#executions.lookup(intentOf(owner));
    if(!execution||terminal.owner_digest!==compositionDigest(owner)||execution.binding.owner_digest!==compositionDigest(owner)||!same(execution.binding.document,owner.document)||execution.binding.document_digest!==compositionDigest(owner.document))throw Error("quality_original_binding_mismatch");
    const common=new CompositionExecutionService({...this.options,store:this.#executions,authority:{resolve:async()=>{throw Error("quality_publication_is_readonly");}}});
    return {owner,publication:await common.verifyPublished(execution.binding,terminal.receipt_ref,signal)};
  }
  async verifyPublication(request: Omit<FullPipelineCompositionRequest, "context"> & { readonly publication: FullPipelineCompositionPublication }, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const owner = await this.#owners.get(request.publication.owner_id);
    const terminal = owner && await this.#owners.getPublication(owner.id);
    if (!owner || !terminal || owner.run.task_id !== request.task_id || owner.run.pipeline_id !== request.pipeline_id || !same(owner.document, request.document)) throw Error("pipeline_composition_original_terminal_missing");
    const original = await this.#original({ ...request, context: owner.checkpoint.context }, signal, true);
    if (!same(original.owner, owner) || original.run.status !== "running" && !(original.run.status==="awaiting_review"&&owner.phase.kind==="storyboard"&&owner.phase.feedback_derivation)) throw Error("pipeline_composition_original_binding_conflict");
    const execution = await this.#executions.lookup(intentOf(owner));
    if (!execution || terminal.owner_digest !== compositionDigest(owner)) throw Error("pipeline_composition_original_terminal_missing");
    const common = new CompositionExecutionService({ ...this.options, store: this.#executions, authority: { resolve: async () => { throw Error("pipeline_publication_verification_is_readonly"); } } });
    const verified = this.#publication(owner, await common.verifyPublished(execution.binding, terminal.receipt_ref, signal));
    if (!same(verified, request.publication)) throw Error("pipeline_composition_publication_mismatch");
  }
  async compose(request: FullPipelineCompositionRequest, signal: AbortSignal): Promise<FullPipelineCompositionPublication> {
    const { owner } = await this.#original(request, signal), intent = intentOf(owner);
    const common = new CompositionExecutionService({ ...this.options, store: this.#executions, authority: { resolve: async (requested, active) => {
      if (!same(requested, intent)) throw Error("pipeline_composition_execution_identity_mismatch");
      return this.#authorized(request, active);
    }, verifyDerivative: async (binding, active) => {
      // A derivative requires an existing original and fresh authority, including an applying feedback slot.
      const current = await this.#original(request, active, true, false, true);
      const live = current.run.status === "running" || current.run.status === "awaiting_review" && current.owner.phase.kind === "storyboard" && Boolean(current.owner.phase.feedback_derivation);
      if (!live || !same(current.owner, owner) || !same(binding.intent, intent) || binding.owner_digest !== compositionDigest(owner) || binding.task_id !== owner.run.task_id || !same(binding.scope, owner.scope) || !same(binding.document, owner.document) || binding.document_digest !== owner.document_digest || !same(binding.variant, owner.variant) || !same(binding.budget, owner.budget) || !same(binding.styles, owner.styles) || !same(binding.sources, owner.sources.map(source => ({ original: source.original, artifact: source.artifact, evidence: compositionSourceEvidenceSchema.parse(source.evidence) })))) throw Error("pipeline_composition_derivative_authority_mismatch");
    } } });
    const terminal = await this.#owners.getPublication(owner.id);
    if (terminal) {
      const original = await this.#executions.lookup(intent);
      if (!original || terminal.owner_digest !== compositionDigest(owner)) throw Error("pipeline_composition_original_terminal_missing");
      return this.#publication(owner, await common.verifyPublished(original.binding, terminal.receipt_ref, signal));
    }
    const result = await common.reconcile(intent, signal);
    if (result.status !== "ready") throw Error(`pipeline_composition_pending_${result.stage}_${result.reason}`);
    await this.#owners.complete({ schema_version: 1, id: owner.id, owner_digest: compositionDigest(owner), receipt_ref: result.receipt_ref });
    return this.#publication(owner, result);
  }
}

function ownerSourceInput(input: unknown, pipeline: string) {
  const parsed = pipeline === "standard" ? standardInputSchema.safeParse(input) : assetBasedInputSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
