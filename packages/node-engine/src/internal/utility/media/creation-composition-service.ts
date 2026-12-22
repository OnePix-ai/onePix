import { artifactRefSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import { compositionPublicationSchema, type ArtifactStore, type CompositionPublication, type CreationCompositionAdmission, type CreationCompositionSourcePin, type CreationCompositionSourcePort, type CreationCompositionStore } from "@onepix/application";
import { compositionSourceEvidenceSchema, type CompositionSourceEvidence } from "@onepix/media";
import { FfmpegMediaExecutor, type VerifiedFfmpegRuntime } from "@onepix/media/node";
import type { StandardArtifactManifestRegistry } from "../standard/media-service.js";
import { compositionDigest, verifiedCompositionBytes } from "./creation-composition-authority.js";

export interface DesktopCreationCompositionSourcesOptions {
  readonly store: CreationCompositionStore;
  readonly artifacts: ArtifactStore;
  readonly runtimeResolver: () => Promise<VerifiedFfmpegRuntime>;
  readonly utilityRoot: string;
  readonly artifactManifest?: StandardArtifactManifestRegistry;
}
/** Durable receipt lookups are authoritative; the optional old registry is only a rebuilt cache. */
export class DesktopCreationCompositionSources implements CreationCompositionSourcePort<CompositionSourceEvidence> {
  readonly options: DesktopCreationCompositionSourcesOptions;
  constructor(options: DesktopCreationCompositionSourcesOptions) { this.options = options; }
  parseEvidence(value: unknown) { return compositionSourceEvidenceSchema.parse(value); }
  private async committed(raw: CreationCompositionAdmission) {
    const admission = await this.options.store.get(raw.id);
    if (!admission || compositionDigest(raw) !== compositionDigest(admission)) throw Error("composition_admission_mismatch");
    return admission;
  }
  async materialize(raw: CreationCompositionAdmission, pin: CreationCompositionSourcePin, signal: AbortSignal) {
    signal.throwIfAborted(); const admission = await this.committed(raw);
    if (!admission.sources.some(source => compositionDigest(source) === compositionDigest(pin))) throw Error("composition_source_selection_mismatch");
    const bytes = await verifiedCompositionBytes(this.options.artifacts, pin.source, pin.record, signal);
    // This intended ID/path was durably admitted before put. FsArtifactStore reconciles
    // the same path and bytes after publication-before-receipt interruption.
    signal.throwIfAborted();
    const record = await this.options.artifacts.put({ task_id: admission.task_id, path: pin.intended.path, kind: pin.intended.kind, bytes });
    const { path: _path, ...intended } = pin.intended;
    const artifact = artifactRefSchema.parse(intended);
    await verifiedCompositionBytes(this.options.artifacts, artifact, record, signal);
    return compositionPublicationSchema.parse({ schema_version: 1, admission_id: admission.id, admission_digest: compositionDigest(admission), source: { id: pin.original.id, revision: pin.original.revision }, artifact, record });
  }
  async restore(raw: CreationCompositionAdmission, value: CompositionPublication, signal: AbortSignal) {
    await this.verifiedPublication(raw,value,signal);
  }
  private async verifiedPublication(raw: CreationCompositionAdmission, value: CompositionPublication, signal: AbortSignal) {
    const admission = await this.committed(raw);
    const receipt = await this.options.store.getPublication(admission.id, value.source);
    if (!receipt || compositionDigest(receipt) !== compositionDigest(value)) throw Error("composition_publication_missing");
    if (receipt.artifact.task_id !== admission.task_id || !admission.sources.some(pin =>
      pin.intended.id === receipt.artifact.id && pin.original.id === receipt.source.id &&
      pin.original.revision === receipt.source.revision)) throw Error("composition_source_selection_mismatch");
    const bytes=await verifiedCompositionBytes(this.options.artifacts, receipt.artifact, receipt.record, signal);
    this.options.artifactManifest?.bind(receipt.artifact, receipt.record);
    return bytes;
  }
  async resolveBytes(admissionId: string, raw: ArtifactRef | ResourceRef, signal: AbortSignal): Promise<Uint8Array | undefined> {
    signal.throwIfAborted();
    const artifact = artifactRefSchema.safeParse(raw); if (!artifact.success) return undefined;
    const admission = await this.options.store.get(admissionId);
    if (!admission || artifact.data.task_id !== admission.task_id) return undefined;
    const pin = admission.sources.find(pin => pin.intended.id === artifact.data.id);
    if (!pin) return undefined;
    const publication = await this.options.store.getPublication(admissionId, pin.original);
    if (!publication || compositionDigest(publication.artifact) !== compositionDigest(artifact.data)) return undefined;
    const bytes = await verifiedCompositionBytes(this.options.artifacts, publication.artifact, publication.record, signal);
    this.options.artifactManifest?.bind(publication.artifact, publication.record); return bytes;
  }
  async probe(admission: CreationCompositionAdmission, publication: CompositionPublication, signal: AbortSignal) {
    // Reuse only this probe's verified snapshot, never a prior invocation's bytes.
    const bytes=await this.verifiedPublication(admission, publication, signal);
    const identity=compositionDigest(publication.artifact);
    const runtime = await this.options.runtimeResolver(); signal.throwIfAborted();
    const executor = new FfmpegMediaExecutor({ artifactStore: this.options.artifacts, inputBytes: { resolve: async (ref, operationSignal) => {
      (operationSignal ?? signal).throwIfAborted();
      return compositionDigest(ref)===identity ? bytes : undefined;
    } }, runtime, utilityRoot: this.options.utilityRoot });
    const result = await executor.execute({ kind: "probe", operation: "collect_stable_probe", inspection: "composition", media: publication.artifact }, { taskId: admission.task_id, correlationId: `correlation_${compositionDigest([admission.id, [publication.source.id, publication.source.revision], "probe"]).slice(0, 26)}`, signal });
    if (result.kind !== "composition-source") throw Error("composition_probe_result_mismatch");
    return this.parseEvidence(result.evidence);
  }
}
