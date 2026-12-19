import { createHash } from "node:crypto";

import type { ArtifactStore } from "@onepix/application";
import {
  artifactRecordSchema,
  artifactRefSchema,
  resourceRefSchema,
  type ArtifactRecord,
  type ArtifactRef,
  type ResourceRef,
} from "@onepix/domain";
import {
  mediaLimits,
  type MediaJob,
  type NormalizedProbe,
} from "@onepix/media";
import {
  FfmpegMediaExecutor,
  type MediaExecutionContext,
  type MediaExecutionResult,
  type VerifiedFfmpegRuntime,
} from "@onepix/media/node";
import type {
  StandardMeasuredPublishedArtifact,
  StandardMediaPort,
  StandardPublishedArtifact,
} from "@onepix/pipelines";

type MediaReference = ArtifactRef | ResourceRef;
type Executor = Pick<FfmpegMediaExecutor, "execute">;

export interface StandardResourceBytesResolution {
  readonly bytes: Uint8Array;
  readonly reference: ResourceRef;
}

export interface StandardMediaServiceDependencies {
  readonly artifactManifest: StandardArtifactManifestRegistry;
  readonly artifactStore: ArtifactStore;
  readonly createExecutor?: (input: {
    readonly artifactStore: ArtifactStore;
    readonly inputBytes: {
      resolve(
        reference: MediaReference,
        signal?: AbortSignal,
      ): Promise<Uint8Array | undefined>;
    };
    readonly runtime: VerifiedFfmpegRuntime;
    readonly utilityRoot: string;
  }) => Executor;
  readonly resourceBytes?: {
    resolve(
      reference: ResourceRef,
      signal: AbortSignal,
    ): Promise<StandardResourceBytesResolution | undefined>;
  } | undefined;
  readonly runtimeResolver: () => Promise<VerifiedFfmpegRuntime>;
  readonly utilityRoot: string;
}

export class StandardArtifactManifestRegistry {
  readonly #records = new Map<string, ArtifactRecord>();
  readonly #restoredProviderResults = new WeakMap<object, Map<"artifact" | "last_frame", {artifact:ArtifactRef;record:ArtifactRecord}>>();

  /** Issued only after the saved succeeded provider proof and durable bytes are authenticated. */
  restoreProviderResult(output:object,artifactValue:ArtifactRef,recordValue:ArtifactRecord):void {
    const artifact=artifactRefSchema.parse(artifactValue),record=artifactRecordSchema.parse(recordValue);
    if(artifact.task_id!==record.task_id||artifact.kind!==record.kind||artifact.digest!==record.sha256)throw new TypeError("Artifact replay proof is invalid");
    const identity = refIdentity(artifact);
    const refs = output as { artifact?: unknown; last_frame?: unknown };
    const field = refIdentity(artifactRefSchema.parse(refs.artifact)) === identity ? "artifact" : "last_frame";
    if (field === "last_frame" && refIdentity(artifactRefSchema.parse(refs.last_frame)) !== identity) {
      throw new TypeError("Artifact replay proof is invalid");
    }
    const proofs = this.#restoredProviderResults.get(output) ?? new Map();
    proofs.set(field, { artifact, record });
    this.#restoredProviderResults.set(output, proofs);
  }

  /** The accounting wrapper alone transfers a proof across its successful schema parse. */
  transferRestoredProviderResult(from:unknown,to:unknown):void {
    if(!from||typeof from!=="object")return;
    const proofs=this.#restoredProviderResults.get(from);if(!proofs)return;
    this.#restoredProviderResults.delete(from);
    if (!to || typeof to !== "object") throw new TypeError("Artifact replay transfer is invalid");
    for (const [field, proof] of proofs) {
      if (refIdentity(artifactRefSchema.parse((to as { artifact?: unknown; last_frame?: unknown })[field])) !== refIdentity(proof.artifact)) {
        throw new TypeError("Artifact replay transfer is invalid");
      }
    }
    this.#restoredProviderResults.set(to,proofs);
  }

  consumeRestoredProviderResult(output:unknown,artifact:ArtifactRef):ArtifactRecord|undefined {
    if(!output||typeof output!=="object")return undefined;
    const proofs=this.#restoredProviderResults.get(output);
    if (!proofs) return undefined;
    for (const [field, proof] of proofs) {
      if (refIdentity(proof.artifact) !== refIdentity(artifact)) continue;
      proofs.delete(field);
      if (!proofs.size) this.#restoredProviderResults.delete(output);
      return proof.record;
    }
    this.#restoredProviderResults.delete(output);
    throw new TypeError("Artifact replay result changed");
  }

  bind(artifactValue: ArtifactRef, recordValue: ArtifactRecord): void {
    const artifact = artifactRefSchema.parse(artifactValue);
    const record = artifactRecordSchema.parse(recordValue);
    if (
      artifact.task_id !== record.task_id ||
      artifact.kind !== record.kind ||
      artifact.digest !== record.sha256
    ) {
      throw new TypeError("Artifact manifest binding is invalid");
    }
    const identity = refIdentity(artifact);
    const existing = this.#records.get(identity);
    if (
      existing !== undefined &&
      JSON.stringify(existing) !== JSON.stringify(record)
    ) {
      throw new TypeError("Artifact manifest binding is inconsistent");
    }
    this.#records.set(identity, Object.freeze({ ...record }));
  }

  resolve(artifactValue: ArtifactRef): ArtifactRecord | undefined {
    const artifact = artifactRefSchema.parse(artifactValue);
    return this.#records.get(refIdentity(artifact));
  }
}

export class StandardMediaService implements StandardMediaPort {
  readonly #dependencies: StandardMediaServiceDependencies;
  #runtimePromise: Promise<VerifiedFfmpegRuntime> | undefined;

  constructor(dependencies: StandardMediaServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async imagePreview(job:Extract<MediaJob,{kind:"imagePreview"}>,signal:AbortSignal,admit:()=>Promise<void>){const result=await this.#execute(job,job.image.task_id,signal,admit);if(result.kind!=="image-preview")throw Error("analysis_image_result_invalid");return result;}
  async sampleFrames(job:Extract<MediaJob,{kind:"sampleFrames"}>,signal:AbortSignal,admit:()=>Promise<void>){
    const result=await this.#execute(job,job.video.task_id,signal,admit);if(result.kind!=="sampled-frames")throw Error("analysis_sample_result_invalid");return result;
  }
  async detectSceneCuts(job:Extract<MediaJob,{kind:"detectSceneCuts"}>,signal:AbortSignal,admit:()=>Promise<void>){
    const result=await this.#execute(job,job.video.task_id,signal,admit);if(result.kind!=="scene-cut-candidates")throw Error("analysis_cut_result_invalid");return result;
  }
  /** Only the creation host can supply authenticated publication bytes to this local execution. */
  async executeAnalysisSource(
    job: Extract<MediaJob, { kind: "probe" | "extractAudioRange" | "sampleFrames" | "detectSceneCuts" }>,
    bytes: Uint8Array,
    signal: AbortSignal,
    admit: () => Promise<void>,
  ): Promise<MediaExecutionResult> {
    const reference = job.kind === "probe" ? job.media : job.video;
    if (!bytes.byteLength || bytes.byteLength > mediaLimits.downloadBytes || sha256(bytes) !== reference.digest) {
      throw Error("analysis_original_media_digest_mismatch");
    }
    return this.#execute(job,reference.task_id,signal,admit,{reference,bytes});
  }
  async segment(
    job: Extract<MediaJob, { readonly kind: "segment" }>,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact> {
    return this.#artifact(job, signal);
  }

  async concat(
    job: Extract<MediaJob, { readonly kind: "concat" }>,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact> {
    return this.#artifact(job, signal);
  }

  async concatAudio(
    job: Extract<MediaJob, { readonly kind: "concatAudio" }>,
    signal: AbortSignal,
    admit?:()=>Promise<void>,
  ): Promise<StandardMeasuredPublishedArtifact> {
    return this.#artifact(job, signal, admit);
  }

  async mixBgm(
    job: Extract<MediaJob, { readonly kind: "mixBgm" }>,
    signal: AbortSignal,
  ): Promise<StandardMeasuredPublishedArtifact> {
    return this.#artifact(job, signal);
  }

  async extractFrame(
    job: Extract<MediaJob, { readonly kind: "extractFrame" }>,
    signal: AbortSignal,
    admit?:()=>Promise<void>,
  ): Promise<StandardPublishedArtifact> {
    const result = await this.#execute(job, job.output.task_id, signal, admit);
    if (result.kind !== "image-artifact") {
      throw new TypeError("FFmpeg image artifact result is invalid");
    }
    const records = (await awaitAbortable(
      this.#dependencies.artifactStore.list(result.artifact.task_id),
      signal,
    )).map((record) => artifactRecordSchema.parse(record));
    const expectedPath = `media/${result.artifact.id}.png`;
    const matches = records.filter((record) =>
      record.task_id === result.artifact.task_id &&
      record.kind === "image" &&
      record.path === expectedPath &&
      record.sha256 === result.artifact.digest
    );
    if (matches.length !== 1) {
      throw new TypeError("FFmpeg image artifact publication is invalid");
    }
    const record = matches[0]!;
    this.#dependencies.artifactManifest.bind(result.artifact, record);
    return Object.freeze({
      artifact: result.artifact,
      path: record.path,
      size: record.size,
    });
  }

  async probe(
    media: MediaReference,
    signal: AbortSignal,
    inspection?: "provider-output",
  ): Promise<NormalizedProbe> {
    const reference = "kind" in media
      ? artifactRefSchema.parse(media)
      : resourceRefSchema.parse(media);
    const result = await this.#execute({
      kind: "probe",
      media: reference,
      ...(inspection && { inspection }),
      operation: "collect_stable_probe",
    }, reference.task_id, signal);
    if (result.kind !== "probe") {
      throw new TypeError("FFmpeg probe result is invalid");
    }
    return result.probe;
  }

  async #artifact(
    job: Exclude<MediaJob, { readonly kind: "probe"|"sampleFrames"|"detectSceneCuts"|"imagePreview"|"extractAudioRange" }>,
    signal: AbortSignal,
    admit?:()=>Promise<void>,
  ): Promise<StandardMeasuredPublishedArtifact> {
    const result = await this.#execute(job, job.output.task_id, signal, admit);
    if (result.kind !== "artifact") {
      throw new TypeError("FFmpeg artifact result is invalid");
    }
    const records = (await awaitAbortable(
      this.#dependencies.artifactStore.list(result.artifact.task_id),
      signal,
    )).map((record) => artifactRecordSchema.parse(record));
    const expectedPath = result.artifact.kind === "audio"
      ? `media/${result.artifact.id}.mp3`
      : `media/${result.artifact.id}.mp4`;
    const matches = records.filter((record) =>
      record.task_id === result.artifact.task_id &&
      record.kind === result.artifact.kind &&
      record.path === expectedPath &&
      record.sha256 === result.artifact.digest
    );
    if (matches.length !== 1) {
      throw new TypeError("FFmpeg artifact publication is invalid");
    }
    const record = matches[0]!;
    this.#dependencies.artifactManifest.bind(result.artifact, record);
    return Object.freeze({
      artifact: result.artifact,
      path: record.path,
      probe: result.probe,
      size: record.size,
    });
  }

  async #execute(
    job: MediaJob,
    taskId: MediaExecutionContext["taskId"],
    signal: AbortSignal,
    admit?:()=>Promise<void>,
    localAnalysisSource?: { readonly reference: MediaReference; readonly bytes: Uint8Array },
  ): Promise<MediaExecutionResult> {
    throwIfAborted(signal);
    const runtime = await this.#runtime();
    if (localAnalysisSource && job.kind === "probe") await admit?.();
    throwIfAborted(signal);
    const inputBytes = {
      resolve: (
        reference: MediaReference,
        operationSignal = signal,
      ) => localAnalysisSource && refIdentity(reference) === refIdentity(localAnalysisSource.reference)
        ? Promise.resolve(localAnalysisSource.bytes)
        : this.#resolveBytes(reference, operationSignal),
    };
    const executor = this.#dependencies.createExecutor?.({
      artifactStore: this.#dependencies.artifactStore,
      inputBytes,
      runtime,
      utilityRoot: this.#dependencies.utilityRoot,
    }) ?? new FfmpegMediaExecutor({
      artifactStore: this.#dependencies.artifactStore,
      inputBytes,
      runtime,
      utilityRoot: this.#dependencies.utilityRoot,
    });
    return executor.execute(job, {
      correlationId: correlationId(job),
      signal,
      taskId,
      ...(admit?{admit}:{}),
    });
  }

  #runtime(): Promise<VerifiedFfmpegRuntime> {
    if (this.#runtimePromise !== undefined) return this.#runtimePromise;
    const promise = Promise.resolve().then(
      () => this.#dependencies.runtimeResolver(),
    );
    this.#runtimePromise = promise;
    void promise.catch(() => {
      if (this.#runtimePromise === promise) {
        this.#runtimePromise = undefined;
      }
    });
    return promise;
  }

  async #resolveBytes(
    reference: MediaReference,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    throwIfAborted(signal);
    let bytes: Uint8Array | undefined;
    if ("kind" in reference) {
      const artifact = artifactRefSchema.parse(reference);
      const records = (await awaitAbortable(
        this.#dependencies.artifactStore.list(artifact.task_id),
        signal,
      )).map((record) => artifactRecordSchema.parse(record));
      const bound = this.#dependencies.artifactManifest.resolve(artifact);
      if (bound === undefined) return undefined;
      const matches = records.filter((record) =>
        record.task_id === artifact.task_id &&
        record.kind === artifact.kind &&
        record.sha256 === artifact.digest &&
        sameArtifactRecord(record, bound)
      );
      const record = matches.length === 1 ? matches[0] : undefined;
      if (record === undefined) return undefined;
      bytes = await awaitAbortable(
        this.#dependencies.artifactStore.get(
          artifact.task_id,
          record.path,
        ),
        signal,
      );
    } else {
      const resource = resourceRefSchema.parse(reference);
      const resolver = this.#dependencies.resourceBytes;
      if (resolver === undefined) return undefined;
      const resolution = await awaitAbortable(
        resolver.resolve(resource, signal),
        signal,
      );
      if (
        resolution === undefined ||
        !sameResourceRef(resolution.reference, resource)
      ) {
        return undefined;
      }
      bytes = resolution.bytes;
    }
    if (bytes === undefined || bytes.byteLength > mediaLimits.downloadBytes) {
      return undefined;
    }
    const copy = new Uint8Array(bytes);
    if (sha256(copy) !== reference.digest) return undefined;
    throwIfAborted(signal);
    return copy;
  }
}

function correlationId(job: MediaJob): string {
  const identity = "video" in job && !("output" in job) ? JSON.stringify(job) :job.kind === "probe"
    ? refIdentity(job.media)
    : `${job.kind}:${job.output.task_id}:${job.output.id}`;
  return `correlation_${
    createHash("sha256").update(identity).digest("hex").slice(0, 26)
  }`;
}

function refIdentity(reference: MediaReference): string {
  return "kind" in reference
    ? `artifact:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}:${reference.kind}`
    : `resource:${reference.schema_version}:${reference.task_id}:${reference.id}:${reference.digest}`;
}

function sameResourceRef(left: ResourceRef, right: ResourceRef): boolean {
  return left.schema_version === right.schema_version &&
    left.task_id === right.task_id &&
    left.id === right.id &&
    left.digest === right.digest;
}

function sameArtifactRecord(
  left: ArtifactRecord,
  right: ArtifactRecord,
): boolean {
  return left.created_at === right.created_at &&
    left.kind === right.kind &&
    left.path === right.path &&
    left.schema_version === right.schema_version &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.task_id === right.task_id;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Operation cancelled", "AbortError");
  }
}

function awaitAbortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("Operation cancelled", "AbortError"),
    );
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
