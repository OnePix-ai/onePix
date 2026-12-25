import {resolveRecoveredCloudSource} from "../provider/cloud-source.js";
import {resolveCreationFileArtifact} from "../task-session/creation-file-references.js";
import {resolveCreationAdoptedImage} from "../assets/adopted-image-sources.js";
import {shortDramaSourceInventoryItemSchema} from "@onepix/pipelines/composition-sources";
import { compositionTextIdentity } from "@onepix/media";
import { authoredSceneText, requireVideoCreationDocument, type AuthoredSceneText } from "@onepix/domain";
import { resolveCreationWorkspaceArtifact } from "../task-session/creation-source-adoption.js";
import { historicalScenePolicy } from "./historical-scene-policy.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { frameCutInputSchema, frameCutPlan, canonicalCreationValue, compositionAdmissionSchema, compositionDocumentForVariant, compositionOriginSchema, compositionPreparedScenesSchema, compositionRequestSchema, type CreationCompositionAdmission, type CompositionExecutionBinding } from "@onepix/application";
import { creationAdmissionSchema, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { artifactRefSchema, resourceRefSchema, sha256Schema, templateBundleRefSchema, type ResourceRef, type TaskRunV1 } from "@onepix/domain";
import { compositionSceneSchema, compositionSourceEvidenceSchema, compositionTextEvidenceSchema, renderRequestSchema, renderTextMeasurementsSchema } from "@onepix/media";
import { FsArtifactStore, FileCreationSessionStore, FileCreationResearchStore, FileCompositionExecutionStore, FileCompositionPreparationStore, FileCreationCompositionStore, FileStyleRenderAttemptStore, FsTaskStore, type TaskResourceStore } from "@onepix/persistence";
import { frameCutOutputSchema, compositionCompletionOutput, creationCompositionInputSchema, creationCompositionOutputSchema, isCreationCompositionPipeline } from "@onepix/pipelines/creation-composition";
import { standardArtifactInventoryItemSchema, assetBasedArtifactInventoryItemSchema } from "@onepix/pipelines/composition-sources";
import { verifiedCompositionBytes, assertInventoryArtifactIdentity, compositionDigest } from "../media/creation-composition-authority.js";
import type { CompositionExecutionService } from "../media/composition-execution-service.js";
import { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";
import { DesktopCompositionPreparation } from "./preparation.js";

const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const requireSame = (a: unknown, b: unknown, name: string) => { if (!same(a, b)) throw Error(`Completed composition ${name} differs`); };
const hashBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
import {verifyOriginalStyleSceneEvidence,styleSceneEvidenceManifestSchema as manifestSchema} from "../media/style-scene-render-service.js";
const captureSchema = z.object({ schema_version: z.literal(1), binding_digest: sha256Schema, request_ref: resourceRefSchema,
  host: z.object({ request_id: z.string(), correlation_id: z.string(), task_id: z.string(), bundle: templateBundleRefSchema, png_sha256: sha256Schema, renderer_id: z.enum(["onepix.native-canvas", "onepix.render-window"]), renderer_version: z.literal("1") }).strict(),
  raster: artifactRefSchema, path: z.string(), width: z.number(), height: z.number(), has_alpha: z.boolean(), text_measurements: renderTextMeasurementsSchema }).strict();

export interface CompletedCompositionRetainedAudioRequest {
  readonly parent:CreationAdmissionV2;
  readonly document:CreationCompositionAdmission["document"];
  readonly pin:CreationCompositionAdmission["sources"][number];
  readonly provenance:CreationCompositionAdmission["provenance"][number];
}

export interface DesktopCompletedCompositionPublicationOptions {
  readonly root: string;
  readonly tasksRoot: string;
  readonly resources: Pick<TaskResourceStore, "resolve">;
  readonly common: CompositionExecutionService;
  readonly retainedAudioSource?:(input:CompletedCompositionRetainedAudioRequest,signal:AbortSignal)=>Promise<import("@onepix/domain").ArtifactRecord>;
}
/** Historical proof reader. No source bytes, current defaults, creative reconstruction or execution. */
export class DesktopCompletedCompositionPublication {
  readonly #options: DesktopCompletedCompositionPublicationOptions;
  readonly #initializer: DesktopCreationTaskInitializer;
  readonly #tasks: FsTaskStore;
  readonly #preparation: DesktopCompositionPreparation;
  readonly #children: FileCreationCompositionStore;
  readonly #executions: FileCompositionExecutionStore;
  readonly #renders: FileStyleRenderAttemptStore;
  constructor(options: DesktopCompletedCompositionPublicationOptions) {
    this.#options = { ...options }; this.#initializer = new DesktopCreationTaskInitializer(options);
    this.#tasks = new FsTaskStore(options.tasksRoot); this.#preparation = new DesktopCompositionPreparation(new FileCompositionPreparationStore(options.root));
    this.#children = new FileCreationCompositionStore(options.root); this.#executions = new FileCompositionExecutionStore(options.root); this.#renders = new FileStyleRenderAttemptStore(options.root);
  }
  async #json(raw: ResourceRef, taskId: string, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted(); const ref = resourceRefSchema.parse(raw);
    if (ref.task_id !== taskId) throw Error("Completed composition proof belongs to another task");
    const resolved = await this.#options.resources.resolve(ref, signal);
    requireSame(resolved.reference, ref, "JSON reference");
    if (resolved.mediaType !== "application/json" || resolved.bytes.length !== resolved.size || hashBytes(resolved.bytes) !== ref.digest) throw Error("Completed composition JSON bytes differ");
    signal.throwIfAborted(); return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(resolved.bytes)) as unknown;
  }
  async #owner(parent: CreationAdmissionV2, signal: AbortSignal, stopped: boolean) {
    signal.throwIfAborted(); const run = await this.#tasks.loadRun(parent.task_id);
    if (!run) throw Error("Completed composition original run missing");
    const original = stopped ? await this.#initializer.stoppedFinalizedOriginal(run) : await this.#initializer.completedOriginal(run);
    requireSame(original.admission, parent, "original parent"); signal.throwIfAborted(); return original;
  }
  private async readVerified(rawParent: CreationAdmissionV2, rawOutput: unknown, signal: AbortSignal, stopped = false) {
    const parent = creationAdmissionSchema.parse(rawParent), output = creationCompositionOutputSchema.parse(rawOutput);
    const original = await this.#owner(parent, signal, stopped), input = creationCompositionInputSchema.parse(original.request.input);
    const { preparation, input: preparedInput } = await this.#preparation.get(input.intent.owner.admission_id);
    requireSame(preparedInput, input, "prepared input");
    requireSame(preparation.origin, compositionOriginSchema.parse({ schema_version: 1, kind: "creation.compose.origin", task_id: parent.task_id, task_session_id: parent.task_session_id, operation_id: parent.operation_id, scope: original.scope,
      work: { id: parent.document.id, revision: parent.document.revision, digest: compositionDigest(parent.document) }, pipeline: { id: "creation.compose", version: "1.0.0" }, intent: input.intent }), "original origin");
    const child = compositionAdmissionSchema.parse(await this.#children.get(preparation.id)), childDigest = compositionDigest(child);
    requireSame(child.request, compositionRequestSchema.parse({ schema_version: 1, id: preparation.id, parent_operation_id: parent.operation_id, expected_parent_digest: compositionDigest(parent), task_session_id: parent.task_session_id,
      work: { kind: "existing", revision: parent.document.revision }, variant: preparation.variant, styles: preparation.styles, origins: preparation.origins }), "original child request");
    requireSame(child.parent, { operation_id: parent.operation_id, admission_digest: compositionDigest(parent), identity_digest: parent.identity_digest, input_digest: parent.input_digest, document_revision: parent.document.revision, run_created_at: original.run.created_at, pipeline_id: original.run.pipeline_id, pipeline_version: original.run.pipeline_version }, "original child parent");
    const document = compositionDocumentForVariant(requireVideoCreationDocument(parent.document), preparation.variant);
    requireSame([child.task_id, child.task_session_id, child.scope, child.document, child.document_digest, child.output, child.variant, child.styles], [parent.task_id, parent.task_session_id, original.scope, document, compositionDigest(document), document.brief.output, preparation.variant, preparation.styles], "original work and pins");
    const journal = await this.#executions.lookup(input.intent); if (!journal) throw Error("Completed composition original execution missing");
    const binding = journal.binding;
    const { path, ...intended } = child.output_artifact;
    requireSame([binding.owner_digest, binding.task_id, binding.scope, binding.document, binding.document_digest, binding.styles, binding.output, binding.output_path, binding.variant],
      [childDigest, child.task_id, child.scope, child.document, child.document_digest, child.styles.map(pin => pin.ref), intended, path, { id: child.variant.id, revision: child.variant.revision, purpose: child.variant.purpose, policy_version: child.variant.policy_version }], "common owner/work/output");
    if (binding.budget.id !== `creation_media_${childDigest}` || binding.budget.policy_version !== "composition-v1:media-1") throw Error("Completed composition media budget differs");
    requireSame(binding.budget.parent, { id: child.id, digest: childDigest }, "media budget parent");
    requireSame([binding.budget.composition, binding.budget.thumbnail], [{ max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 600000 }, { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30000 }], "original media allowance");
    const styles = child.document.resource_bindings.filter(value => value.ref.kind === "style");
    if (styles.length !== child.styles.length || new Set(child.styles.map(pin => pin.target_shot_id ?? "")).size !== child.styles.length) throw Error("Completed composition original style inventory differs");
    for (const pin of child.styles) {
      const selected = styles.find(value => value.target_shot_id === pin.target_shot_id);
      if (!selected || !same(selected.ref, pin.ref) || pin.ref.scope.kind !== "global" && !same(pin.ref.scope, child.scope)) throw Error("Completed composition original scoped style differs");

    }
    const scale = Math.min(1, 640 / Math.max(child.output.width, child.output.height));
    requireSame(binding.thumbnail, { frame: 0, width: Math.max(2, Math.floor(child.output.width * scale / 2) * 2), height: Math.max(2, Math.floor(child.output.height * scale / 2) * 2), fit: "contain", output: { schema_version: 1, id: `art_${compositionDigest([child.id, childDigest, "thumbnail"]).slice(0, 26)}`, task_id: child.task_id, kind: "image" } }, "original thumbnail policy");
    await this.#sources(parent, child, binding, signal);
    const index = compositionPreparedScenesSchema.parse(await this.#preparation.store.getScenes(child.id));
    requireSame([index.id, index.preparation_digest, index.admission_digest], [child.id, compositionDigest(preparation), childDigest], "scene index parent");
    await this.#scenes(child, binding, index.manifests, signal);
    const inputs = [...binding.sources.map(value => z.object({ artifact: artifactRefSchema }).parse(value).artifact), ...binding.scenes.flatMap(value => compositionSceneSchema.parse(value).layers.flatMap(plane => plane.kind === "raster" ? [plane.artifact, ...(plane.text ? [plane.text.measurement_ref] : [])] : plane.kind==="image"?[plane.artifact]:[]))];
    requireSame(binding.inputs, [...new Map(inputs.map(ref => [canonicalCreationValue(ref), ref])).values()], "original granted refs");
    const metadata = await this.#tasks.loadMetadata(parent.task_id);
    if (!metadata || metadata.status !== "completed" || metadata.task_id !== parent.task_id || metadata.created_at !== original.run.created_at) throw Error("Completed composition original metadata missing");
    requireSame(metadata.input, original.request.input, "metadata input");
    const verified = await this.#options.common.verifyPublished(binding, output.receipt_ref, signal);
    const expected = creationCompositionOutputSchema.parse({ schema_version: 1, task_id: binding.task_id, pipeline: { id: "creation.compose", version: "1.0.0" }, final_video: verified.video.artifact, thumbnail: verified.thumbnail.artifact, receipt_ref: verified.receipt_ref,
      work: { id: binding.document.id, revision: binding.document.revision, digest: binding.document_digest }, variant: binding.variant, probe: verified.video.probe, evidence: verified.video.evidence });
    requireSame(metadata.result, expected, "metadata terminal");
    if (!same(output, expected)) requireSame(output, compositionCompletionOutput(expected), "terminal publication");
    requireSame(await this.#owner(parent, signal, stopped), original, "terminal owner after verification");
    requireSame(await this.#tasks.loadMetadata(parent.task_id), metadata, "metadata after verification");
    signal.throwIfAborted(); return {owner:child,publication:verified,output};
  }
  async verifyStoppedPublication(parent: CreationAdmissionV2, output: unknown, signal: AbortSignal): Promise<void> {
    await this.readVerified(parent, output, signal, true);
  }
  /** The coordinator's workspace publication runs before TaskRun is marked completed. */
  async isStagePreviewBeforeCompletion(run: TaskRunV1, signal: AbortSignal): Promise<boolean> {
    if (!isCreationCompositionPipeline(run.pipeline_id, run.pipeline_version)) return false;
    signal.throwIfAborted();
    const { admission, request } = await this.#initializer.original(run);
    const cuts = admission.source.kind==="direct" && frameCutInputSchema.safeParse(request.input);
    if (cuts && cuts.success) {
      const metadata=await this.#tasks.loadMetadata(run.task_id);
      if (metadata?.status!=="completed" || metadata.task_id!==run.task_id || metadata.created_at!==run.created_at)
        throw Error("Completed cut original metadata missing");
      requireSame(metadata.input,request.input,"cut original input");
      const output=frameCutOutputSchema.parse(metadata.result);
      if (output.input_digest!==admission.input_digest || output.task_id!==admission.task_id ||
        output.duration_frames!==frameCutPlan(cuts.data).render_frames) throw Error("Completed cut original output differs");
      signal.throwIfAborted();
      // A direct range is a standalone deliverable under its own task.
      return false;
    }
    const input = creationCompositionInputSchema.parse(request.input);
    const prepared = await this.#preparation.get(input.intent.owner.admission_id);
    requireSame(prepared.input, input, "completion preparation");
    const metadata = await this.#tasks.loadMetadata(run.task_id);
    if (metadata?.status !== "completed" || metadata.task_id !== run.task_id || metadata.created_at !== run.created_at) throw Error("Completed composition original metadata missing");
    requireSame(metadata.input, request.input, "completion metadata input");
    const output = creationCompositionOutputSchema.parse(metadata.result);
    const { id, revision, purpose, policy_version } = prepared.preparation.variant;
    requireSame(output.variant, { id, revision, purpose, policy_version }, "completion variant");
    if (output.task_id !== admission.task_id) throw Error("Completed composition output task differs");
    signal.throwIfAborted();
    return id === "ready_prefix";
  }
  async verify(parent:CreationAdmissionV2,output:unknown,signal:AbortSignal){return (await this.readVerified(parent,output,signal)).output;}
  /** Report data is read from the same fully checked historical publication, never fresh preparation. */
  async readQualityPublication(parent:CreationAdmissionV2,signal:AbortSignal){
    const metadata=await this.#tasks.loadMetadata(parent.task_id);
    if(!metadata||metadata.status!=="completed")throw Error("quality_composition_original_missing");
    const {owner,publication}=await this.readVerified(parent,metadata.result,signal);return {owner,publication};
  }
  async #sources(parent:CreationAdmissionV2,child: CreationCompositionAdmission, binding: CompositionExecutionBinding, signal: AbortSignal) {
    if (binding.sources.length !== child.sources.length || binding.source_receipts.length !== child.sources.length || child.provenance.length !== new Set(child.sources.flatMap(pin => pin.producer_operation_id ? [pin.producer_operation_id] : [])).size) throw Error("Completed composition source inventory differs");
    for (const [i, pin] of child.sources.entries()) {
      const origin = child.request.origins.find(origin => same(origin.artifact, { id: pin.original.id, revision: pin.original.revision }));
      if(pin.asset_adoption){
        if(!origin||!("asset_adoption"in origin)||!same(origin.asset_adoption,pin.asset_adoption))throw Error("Completed composition asset origin differs");
        const source=await resolveCreationAdoptedImage({root:this.#options.root,resources:this.#options.resources,artifacts:new FsArtifactStore(this.#options.tasksRoot,{now:()=>new Date()})},child.task_session_id,pin.source,signal);
        if(!source||source.adoption_id!==pin.asset_adoption.id||source.entry_id!==pin.asset_adoption.entry_id||source.receipt_digest!==pin.asset_adoption.receipt_digest||source.work_id!==child.document.id||!same(source.scope,child.scope)||!same(source.record,pin.record)||!child.document.artifacts.some(value=>value.id===pin.original.id&&value.revision===pin.original.revision&&value.kind!=="text"&&same(value.content,pin.source)))throw Error("Completed composition asset publication differs");
      }else if(pin.recovered_media){
        if (!origin || !("recovered_media" in origin) || !same(origin.recovered_media,pin.recovered_media)) throw Error("Completed composition recovered origin differs");
        const source=await resolveRecoveredCloudSource({
          sessions:new FileCreationSessionStore(this.#options.root),resources:this.#options.resources,
          artifacts:new FsArtifactStore(this.#options.tasksRoot,{now:()=>new Date()}),
        },child.task_session_id,pin.source,signal);
        if (!source || source.work_id!==child.document.id || !same(source.record,pin.record) ||
            !same(source.origin,pin.recovered_media) || !child.document.artifacts.some(value=>value.id===pin.original.id &&
              value.revision===pin.original.revision && value.kind!=="text" && same(value.content,pin.source))) {
          throw Error("Completed composition recovered source differs");
        }
      }else if(pin.file_reference){
        if(!origin||!("file_reference"in origin)||!same(origin.file_reference,pin.file_reference))throw Error("Completed composition file origin differs");
        const receipt=await resolveCreationFileArtifact({root:this.#options.root,tasksRoot:this.#options.tasksRoot,sessions:new FileCreationSessionStore(this.#options.root),artifacts:new FsArtifactStore(this.#options.tasksRoot,{now:()=>new Date()})},child.task_session_id,pin.source,signal);
        if(!receipt||receipt.id!==pin.file_reference.id||compositionDigest(receipt)!==pin.file_reference.receipt_digest||receipt.work_id!==child.document.id||!same(receipt.reference.scope,child.scope)||!same(receipt.record,pin.record)||!child.document.artifacts.some(value=>value.id===pin.original.id&&value.revision===pin.original.revision&&value.kind!=="text"&&same(value.content,pin.source)))throw Error("Completed composition file publication differs");
      }else if(pin.workspace_adoption){
        if(!origin||!("workspace_adoption" in origin)||!same(origin.workspace_adoption,pin.workspace_adoption))throw Error("Completed composition workspace origin differs");
        const receipt=await resolveCreationWorkspaceArtifact({root:this.#options.root,tasksRoot:this.#options.tasksRoot,sessions:new FileCreationSessionStore(this.#options.root),artifacts:new FsArtifactStore(this.#options.tasksRoot,{now:()=>new Date()})},child.task_session_id,pin.source);
        if(!receipt||receipt.id!==pin.workspace_adoption.id||compositionDigest(receipt)!==pin.workspace_adoption.receipt_digest||receipt.source.work_id!==child.document.id||!same(receipt.source.scope,child.scope)||!same(receipt.record,pin.record)||!child.document.artifacts.some(value=>value.id===pin.original.id&&value.revision===pin.original.revision&&value.kind!=="text"&&same(value.content,pin.source)))throw Error("Completed composition workspace publication differs");
      } else if (pin.research_import) {
        if (!origin || !("research_import" in origin) || !same(origin.research_import,pin.research_import)) throw Error("Completed composition research origin differs");
        // Historical playback proves the immutable imported publication; it does not require
        // current source bytes or re-run network/source acquisition.
        const imported=await new FileCreationResearchStore(this.#options.root,{now:()=>new Date()}).getImport(pin.research_import.task_id,pin.research_import.id);
        if(!imported?.media || compositionDigest(imported)!==pin.research_import.receipt_digest || imported.task_session_id!==child.task_session_id || imported.work_id!==child.document.id || !same(imported.scope==="global"?{kind:"global"}:{kind:"project",project_id:imported.project_id},child.scope) || !same(imported.media,{artifact:pin.source,record:pin.record}) || !child.document.artifacts.some(value=>value.id===pin.original.id&&value.revision===pin.original.revision&&value.kind!=="text"&&same(value.content,pin.source))) throw Error("Completed composition research publication differs");
      } else {
      const provenance = child.provenance.find(value => value.operation_id === pin.producer_operation_id);
      if (!origin || !("producer_operation_id" in origin) || !provenance || origin.producer_operation_id !== pin.producer_operation_id || origin.checkpoint_digest !== provenance.checkpoint_digest || compositionDigest(provenance.checkpoint) !== provenance.checkpoint_digest) throw Error("Completed composition original source provenance differs");
      const checkpoint = provenance.checkpoint, inventorySchema = checkpoint.pipeline_id === "standard" ? standardArtifactInventoryItemSchema : checkpoint.pipeline_id === "asset-based" ? assetBasedArtifactInventoryItemSchema : checkpoint.pipeline_id==="short-drama"?shortDramaSourceInventoryItemSchema:undefined;
      if (!inventorySchema || !Array.isArray(checkpoint.context.inventory) || checkpoint.task_id !== pin.source.task_id || checkpoint.context.task_id !== pin.source.task_id) throw Error("Completed composition producer inventory missing");
      const inventory = checkpoint.context.inventory.map(value => inventorySchema.parse(value));
      assertInventoryArtifactIdentity(inventory, pin.source.task_id, "Completed composition source inventory differs");
      const entries = inventory.filter(value => same(value.artifact, pin.source));
      if(entries.length===0){
        if(!this.#options.retainedAudioSource||pin.source.kind!=="video")throw Error("Completed composition source record differs");
        requireSame(await this.#options.retainedAudioSource({parent,document:requireVideoCreationDocument(parent.document),pin,provenance},signal),pin.record,"retained audio record");
      }else if(entries.some(item=>item.path!==pin.record.path||item.size_bytes!==pin.record.size))throw Error("Completed composition source record differs");
      }
      const publication = await this.#children.getPublication(child.id, pin.original), probe = await this.#children.getProbe(child.id, pin.original);
      if (!publication || !probe) throw Error("Completed composition original source receipt missing");
      requireSame(binding.sources[i], { original: pin.original, artifact: publication.artifact, evidence: compositionSourceEvidenceSchema.parse(probe.evidence) }, "source evidence");
      requireSame(await this.#json(binding.source_receipts[i]!, child.task_id, signal), { schema_version: 1, kind: "creation-composition-source", admission_id: child.id, admission_digest: compositionDigest(child), publication, probe }, "original source JSON");
    }
  }
  async #scenes(child: CreationCompositionAdmission, binding: CompositionExecutionBinding, manifests: Array<{ shot_id: string; ref: ResourceRef }>, signal: AbortSignal) {
    if (binding.scenes.length !== child.document.shots.length || binding.scene_receipts.length !== child.document.shots.length) throw Error("Completed composition scene inventory differs");
    const historicalManifests = [];
    for (const manifest of manifests) {
      historicalManifests.push({ ...manifest, value: manifestSchema.parse(await this.#json(manifest.ref, child.task_id, signal)) });
    }
    const producing = historicalScenePolicy(child, historicalManifests.map(item => item.value.budget_id));
    const { budget } = producing;
    let used = 0;
    for (const [i, shot] of child.document.shots.entries()) {
      const scene = compositionSceneSchema.parse(binding.scenes[i]), receipt = binding.scene_receipts[i]!;
      const text = producing.text(child.document, shot);
      if (scene.shot_id !== shot.id) throw Error("Completed composition scene shot differs");
      const pin = child.styles.find(pin => pin.target_shot_id === shot.id) ?? child.styles.find(pin => pin.target_shot_id === undefined);
      if (!pin) {
        if (text.roles.length) throw Error("Completed composition text has no historical style");
        requireSame(scene, { shot_id: shot.id, background: "#000000", media: { rect: { x: 0, y: 0, width: child.output.width, height: child.output.height }, fit: "contain", position: "center", corner_radius_px: 0 }, layers: [{ kind: "media" }] }, "unstyled scene");
        requireSame(await this.#json(receipt, child.task_id, signal), { schema_version: 1, kind: "creation-unstyled-scene", policy_version: "composition-v1", admission_id: child.id, admission_digest: compositionDigest(child), scene }, "unstyled receipt"); continue;
      }
      const index = historicalManifests.find(value => value.shot_id === shot.id); if (!index) throw Error("Completed composition scene manifest missing"); used++;
      requireSame(index.ref, receipt, "scene manifest reference"); const manifest = index.value;
      await verifyOriginalStyleSceneEvidence(manifest,budget,{resources:this.#options.resources,attempts:this.#renders},signal);
      const clip = [...child.document.timeline.clips].filter(clip => clip.shot_id === shot.id).sort((a, b) => a.start_frame - b.start_frame)[0];
      const source = clip && child.sources.find(source => same(clip.artifact, { id: source.original.id, revision: source.original.revision }));
      if (!source) throw Error("Completed composition scene source missing");
      const { path: _path, ...media } = source.intended;
      requireSame([manifest.budget_id, manifest.work, manifest.style, manifest.media_source, manifest.output, manifest.scene], [budget.id, { id: child.document.id, revision: child.document.revision, digest: binding.work_ref.digest }, pin.ref, media, { width: child.output.width, height: child.output.height }, scene], "historical scene binding");
      const images=scene.layers.filter(layer=>layer.kind==="image");
      if(images.length!==(manifest.images?.length??0))throw Error("Completed composition image proof count differs");
      for(const image of images){
        const proof=manifest.images?.find(value=>value.file.digest===image.artifact.digest);
        if(!proof||proof.record.sha256!==image.artifact.digest||proof.file.byte_length!==proof.record.size)throw Error("Completed composition image source differs");
        await verifiedCompositionBytes(new FsArtifactStore(this.#options.tasksRoot,{now:()=>new Date()}),image.artifact,proof.record,signal);
      }
      const rasters = scene.layers.filter(layer => layer.kind === "raster");
      const authored:AuthoredSceneText[] = producing.authored ? authoredSceneText(shot) : text.roles.flatMap(role=>role!=="title"&&role!=="caption"?[]:[{role,content:text[role]!,start_frame:role==="caption"?shot.caption_timing?.start_frame??0:0,duration_frames:role==="caption"?shot.caption_timing?.duration_frames??shot.duration_frames:shot.duration_frames}]);
      const seen=new Set<string>();
      if (manifest.planes.length !== rasters.length || rasters.length !== authored.length) throw Error("Completed composition original text planes differ");
      for (const plane of rasters) {
        if (!plane.text) throw Error("Completed composition text proof missing");
        const measured = compositionTextEvidenceSchema.parse(await this.#json(plane.text.measurement_ref, child.task_id, signal));
        requireSame(measured, plane.text.measurement, "original measurement");
        const key=compositionTextIdentity(measured),cue=authored.find(cue=>compositionTextIdentity(cue)===key);
        if(!cue || seen.has(key) || shot.performance && (measured.schema_version!==2||manifest.schema_version!==2))throw Error("Completed composition original text identity differs");
        seen.add(key);
        const role = measured.role, content = cue.content;
        requireSame([measured.work, measured.shot_id, measured.style, measured.content, measured.width, measured.height, measured.raster_digest], [{ id: child.document.id, revision: child.document.revision }, shot.id, pin.ref, content, child.output.width, child.output.height, plane.artifact.digest], "text work/style/content");
        requireSame([plane.start_frame, plane.duration_frames], [cue.start_frame, cue.duration_frames], "text timing");
        if (cue.overlay && plane.coordinate_space !== "scene") throw Error("Completed composition presentation cue has a foreign clock");
        const record = manifest.planes.find(value => value.id === plane.id); if (!record) throw Error("Completed composition original render record missing");
        const capture = captureSchema.parse(await this.#json(record.host_receipt_ref, child.task_id, signal)), request = renderRequestSchema.parse(await this.#json(record.request_ref, child.task_id, signal));
        requireSame([measured.id, measured.revision, measured.renderer_id, measured.renderer_version], [`style_measurement_${capture.binding_digest}`, 0, capture.host.renderer_id, capture.host.renderer_version], "original measurement host identity");
        const attempt = await this.#renders.lookup(budget, plane.id, capture.binding_digest);
        if (!attempt?.terminal) throw Error("Completed composition protected render attempt missing");
        requireSame([attempt.terminal, attempt.request, attempt.request_id, attempt.correlation_id, capture.request_ref], [record.host_receipt_ref, record.request_ref, request.request_id, request.correlation_id, record.request_ref], "original render identity");
        requireSame([capture.host.task_id, capture.host.request_id, capture.host.correlation_id, capture.host.bundle, capture.host.png_sha256, capture.raster, capture.path, capture.width, capture.height], [child.task_id, request.request_id, request.correlation_id, request.bundle, plane.artifact.digest, plane.artifact, record.record.path, child.output.width, child.output.height], "original host capture");
        requireSame([record.record.task_id, record.record.kind, record.record.sha256, request.task_id, request.parameters[role]], [child.task_id, "image", plane.artifact.digest, child.task_id, content], "original raster publication");
        const layout = capture.text_measurements.find(value => value.field === role);
        if (!layout || layout.content !== content || !layout.visible || layout.overflow || !layout.font.ready) throw Error("Completed composition original text layout missing");
        requireSame(layout.bounds, measured.bounds, "original measured bounds");
      }
    }
    if (used !== manifests.length) throw Error("Completed composition has unselected scene manifests");
  }
}
