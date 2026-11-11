import { z } from "zod";
import { creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import type { ArtifactStore } from "@onepix/application";
import { pipelineCheckpointSchema, resourceRefSchema, videoCreationDocumentSchema, type ArtifactRef, type RelativeArtifactPath, type ResourceRef } from "@onepix/domain";
import { shortDramaPipelineInputSchema, shortDramaPipelineOutputSchema, type ShortDramaPipelineOutputV1 } from "@onepix/pipelines";
import type { FsCheckpointStore, ProjectOutputIntentStore, TaskResourceStore } from "@onepix/persistence";
import type { DesktopPipelineRunCompositionPort } from "../composition/full-pipeline-port.js";
import type { DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
import type { StandardArtifactManifestRegistry } from "../standard/media-service.js";
import { dramaFinalRecordSchema } from "./delivery.js";
import { NativeProductionFiles, productionBytesDigest, productionDigest } from "./files.js";
import { NativeProductionStageStore } from "./records.js";

type Mode = "read" | "dispatch";
interface Options {
  artifacts: ArtifactStore;
  resources: TaskResourceStore;
  manifest: StandardArtifactManifestRegistry;
  checkpoints: Pick<FsCheckpointStore, "load">;
  projectPublications: Pick<ProjectOutputIntentStore, "load">;
  composition(): {
    sourceAuthority: Pick<DesktopCreationCompositionAuthority, "resolveProducerOwner">;
    fullPipeline: Pick<DesktopPipelineRunCompositionPort, "preflightRetainedExport" | "recoverRetainedExport" | "verifyRetainedExport">;
  };
  originalAdmission(taskId: string): Promise<CreationAdmissionV2 | undefined>;
  source(target: CreationAdmissionV2, signal: AbortSignal, mode: Mode): Promise<CreationAdmissionV2>;
}

type MediaCopy = { readonly artifact: ArtifactRef; readonly path: RelativeArtifactPath; readonly size: number };
type OriginalPublication = Awaited<ReturnType<DesktopPipelineRunCompositionPort["verifyRetainedExport"]>>;
const same = (a: unknown, b: unknown) => productionDigest(a) === productionDigest(b);

/** The approved child copies existing native export bytes into its own delivery workspace. */
export class NativeRetainedExportSuccessor {
  constructor(private readonly options: Options) {}

  private async authorize(target: CreationAdmissionV2, signal: AbortSignal, mode: Mode) {
    signal.throwIfAborted();
    if (target.source.kind !== "series_child" || !target.series_parent || target.scope !== "project" || !target.project_id ||
        "kind" in target.request || target.request.pipeline_id !== "short-drama" ||
        target.input_digest !== productionDigest(target.request) || target.identity_digest !== productionDigest(creationAdmissionIdentity(target))) {
      throw Error("retained_export_target_admission");
    }
    const input = shortDramaPipelineInputSchema.parse(target.request.input);
    if (!input.retained_export || input.retained_export.original_task_id === target.task_id) throw Error("retained_export_directive_required");
    const [current, original] = await Promise.all([
      this.options.composition().sourceAuthority.resolveProducerOwner(target.operation_id, signal, mode === "read"),
      this.options.source(target, signal, mode),
    ]);
    if (!same(current.parent, target) || (mode === "dispatch" ? current.run.status !== "running" : !["running", "completed"].includes(current.run.status))) {
      throw Error("retained_export_target_not_authorized");
    }
    if (original.task_id !== input.retained_export.original_task_id || !original.series_parent || original.scope !== target.scope ||
        original.project_id !== target.project_id || original.series_parent.task_id === target.series_parent.task_id ||
        "kind" in original.request || original.request.pipeline_id !== "short-drama" ||
        !same(original.provider_snapshot, target.provider_snapshot) ||
        !same(shortDramaPipelineInputSchema.parse(original.request.input).output, input.output) ||
        !same(await this.options.originalAdmission(original.task_id), original)) throw Error("retained_export_original_admission");
    const [checkpoint, publication] = await Promise.all([
      this.options.checkpoints.load(original.task_id).then(value => pipelineCheckpointSchema.parse(value)),
      this.options.projectPublications.load(original.task_id),
    ]);
    if (publication || checkpoint.task_id !== original.task_id || checkpoint.pipeline_id !== "short-drama" ||
        checkpoint.completed_stage !== "produce_assets" || checkpoint.next_stage !== "post_production" ||
        checkpoint.request_sha256 !== original.input_digest || !same(checkpoint.original_request, original.request)) {
      throw Error("retained_export_original_checkpoint");
    }
    const snapshot = resourceRefSchema.parse(checkpoint.context.snapshot), work = resourceRefSchema.parse(checkpoint.context.production_work);
    if (snapshot.task_id !== original.task_id || work.task_id !== original.task_id) throw Error("retained_export_original_checkpoint");
    signal.throwIfAborted();
    return { original, snapshot, work, checkpoint_digest: productionDigest(checkpoint), output: input.output };
  }

  private async owner(target: CreationAdmissionV2, signal: AbortSignal, mode: Mode) {
    const source = await this.authorize(target, signal, mode);
    const verifyAuthority = async (active: AbortSignal) => {
      if (!same(await this.authorize(target, active, mode), source)) throw Error("retained_export_source_changed");
    };
    const request = { task_id: source.original.task_id, recovery_id: `series_export_${target.identity_digest}`, verifyAuthority };
    return { source, request };
  }

  private files(taskId: string, admit: () => Promise<void>) {
    return new NativeProductionFiles({ ...this.options, task_id: taskId, admit });
  }

  private stages(admission: CreationAdmissionV2) {
    return new NativeProductionStageStore({ ...this.options, admission });
  }

  async preflight(target: CreationAdmissionV2, signal: AbortSignal): Promise<void> {
    const { request } = await this.owner(target, signal, "dispatch");
    await this.options.composition().fullPipeline.preflightRetainedExport(request, signal);
  }

  private async originalBytes(media: MediaCopy, signal: AbortSignal) {
    const { artifact } = media;
    const rows = (await this.options.artifacts.list(artifact.task_id)).filter(row => row.path === media.path);
    const [record] = rows;
    if (rows.length !== 1 || !record || record.task_id !== artifact.task_id || record.kind !== artifact.kind ||
        record.sha256 !== artifact.digest || record.size !== media.size) throw Error("retained_export_original_media_record");
    const bytes = this.options.artifacts.getVerified ? await this.options.artifacts.getVerified(record) : await this.options.artifacts.get(record.task_id, record.path);
    signal.throwIfAborted();
    if (!bytes || bytes.length !== record.size || productionBytesDigest(bytes) !== artifact.digest) throw Error("retained_export_original_media_bytes");
    return bytes;
  }

  private async originalFacts(source: Awaited<ReturnType<NativeRetainedExportSuccessor["authorize"]>>, publication: OriginalPublication, signal: AbortSignal) {
    if (!same(publication.work_ref, source.work) || publication.receipt_ref.task_id !== source.original.task_id ||
        publication.artifact.task_id !== source.original.task_id || publication.thumbnail.artifact.task_id !== source.original.task_id) {
      throw Error("retained_export_original_publication");
    }
    const files = this.files(source.original.task_id, async () => { throw Error("retained_export_original_readonly"); });
    const [work] = await Promise.all([
      files.readJson(source.work, signal).then(value => videoCreationDocumentSchema.parse(value)),
      files.readJson(source.snapshot, signal),
    ]);
    if (!same(work.brief.output, source.output)) throw Error("retained_export_original_clock");
    const snapshot = {
      schema_version: 1, kind: "retained-export-snapshot", original: source.snapshot,
      admission_digest: productionDigest(source.original), checkpoint_digest: source.checkpoint_digest,
    };
    return { work, snapshot };
  }

  private publication(target: CreationAdmissionV2, original: OriginalPublication, video: MediaCopy, thumbnail: MediaCopy) {
    return { schema_version: 1, kind: "retained-export-copy", target_admission: target.identity_digest, original, video, thumbnail };
  }

  private assessment(snapshot: ResourceRef, publication: ResourceRef, work: ResourceRef) {
    return { schema_version: 1, kind: "drama-delivery-assessment", snapshot, publication, work,
      deterministic: { status: "passed", checks: ["original-publication", "decoded-output", "exact-media-copy"] },
      perceptual: { status: "not-assessed" }, human: { status: "not-assessed" } };
  }

  private output(taskId: string, video: MediaCopy, thumbnail: MediaCopy, snapshot: ResourceRef, publication: ResourceRef, work: ResourceRef, assessment: ResourceRef, probe: OriginalPublication["probe"]) {
    return shortDramaPipelineOutputSchema.parse({
      schema_version: 1, task_id: taskId, pipeline: { id: "short-drama", version: "1.0.0" }, final_video: video.artifact,
      thumbnail: thumbnail.artifact, snapshot, publication, work, assessment, media_summary: probe,
      inventory: [
        { artifact: video.artifact, frame_index: null, operation: "final", path: video.path, size_bytes: video.size, generation_receipt: publication, probe },
        { artifact: thumbnail.artifact, frame_index: null, operation: "thumbnail", path: thumbnail.path, size_bytes: thumbnail.size, generation_receipt: publication },
      ],
    });
  }

  async produce(target: CreationAdmissionV2, signal: AbortSignal): Promise<ResourceRef> {
    const { source, request } = await this.owner(target, signal, "dispatch");
    const stages = this.stages(target), saved = await stages.read("composition", signal);
    if (saved !== undefined) {
      const reference = resourceRefSchema.parse(saved);
      await this.inspect(target, reference, signal);
      return reference;
    }
    const recovered = await this.options.composition().fullPipeline.recoverRetainedExport(request, signal);
    if (recovered.status !== "ready") throw Error(`retained_export_thumbnail_pending_${recovered.reason}`);
    const original = recovered.publication, facts = await this.originalFacts(source, original, signal);
    const files = this.files(target.task_id, () => request.verifyAuthority(signal));
    const video = await files.putArtifact(await this.originalBytes(original, signal), "video", "mp4", signal);
    const thumbnail = await files.putArtifact(await this.originalBytes(original.thumbnail, signal), "image", "png", signal);
    const snapshot = await files.putJson(facts.snapshot, signal), work = await files.putJson(facts.work, signal);
    const publication = await files.putJson(this.publication(target, original, video, thumbnail), signal);
    const assessment = await files.putJson(this.assessment(snapshot, publication, work), signal);
    const output = this.output(target.task_id, video, thumbnail, snapshot, publication, work, assessment, original.probe);
    const reference = await files.putJson(output, signal);
    await request.verifyAuthority(signal);
    await stages.retain("composition", reference, signal);
    return reference;
  }

  private async inspect(target: CreationAdmissionV2, reference: ResourceRef, signal: AbortSignal): Promise<ShortDramaPipelineOutputV1> {
    const { source, request } = await this.owner(target, signal, "read");
    if (!same(await this.stages(target).read("composition", signal), reference)) throw Error("retained_export_successor_record");
    const files = this.files(target.task_id, async () => { throw Error("retained_export_successor_readonly"); });
    const output = shortDramaPipelineOutputSchema.parse(await files.readJson(reference, signal));
    const proof = await files.readJson(output.publication, signal);
    const receipt_ref = z.object({ original: z.object({ receipt_ref: resourceRefSchema }) }).parse(proof).original.receipt_ref;
    const original = await this.options.composition().fullPipeline.verifyRetainedExport({ ...request, receipt_ref }, signal);
    const facts = await this.originalFacts(source, original, signal);
    const video = await files.readArtifact(output.final_video, signal, original.size);
    const thumbnail = await files.readArtifact(output.thumbnail, signal, original.thumbnail.size);
    const copiedVideo = { artifact: output.final_video, path: video.record.path, size: video.record.size };
    const copiedThumbnail = { artifact: output.thumbnail, path: thumbnail.record.path, size: thumbnail.record.size };
    if (copiedVideo.artifact.digest !== original.artifact.digest || copiedVideo.size !== original.size ||
        copiedThumbnail.artifact.digest !== original.thumbnail.artifact.digest || copiedThumbnail.size !== original.thumbnail.size ||
        !same(proof, this.publication(target, original, copiedVideo, copiedThumbnail)) ||
        !same(await files.readJson(output.snapshot, signal), facts.snapshot) || !same(await files.readJson(output.work, signal), facts.work) ||
        !same(await files.readJson(output.assessment, signal), this.assessment(output.snapshot, output.publication, output.work)) ||
        !same(output, this.output(target.task_id, copiedVideo, copiedThumbnail, output.snapshot, output.publication, output.work, output.assessment, original.probe))) {
      throw Error("retained_export_successor_publication_changed");
    }
    await request.verifyAuthority(signal);
    return output;
  }

  async finalize(target: CreationAdmissionV2, reference: ResourceRef, signal: AbortSignal): Promise<ShortDramaPipelineOutputV1> {
    const output = await this.inspect(target, reference, signal);
    await this.authorize(target, signal, "dispatch");
    await this.stages(target).retain("final", dramaFinalRecordSchema.parse({ output, composition: reference }), signal);
    return output;
  }

  async verify(target: CreationAdmissionV2, raw: unknown, signal: AbortSignal): Promise<ShortDramaPipelineOutputV1> {
    const final = dramaFinalRecordSchema.parse(await this.stages(target).read("final", signal));
    const output = await this.inspect(target, final.composition, signal);
    if (!same(output, final.output) || !same(output, shortDramaPipelineOutputSchema.parse(raw))) throw Error("retained_export_successor_output_changed");
    return output;
  }
}
