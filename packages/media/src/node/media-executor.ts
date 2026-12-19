import type { VerifiedMediaOutputHook } from "./verified-output.js";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { PNG } from "pngjs";
import { shortDramaFinalCompositionInputBytes, type ArtifactStore } from "@onepix/application";
import type {
  ArtifactRef,
  RelativeArtifactPath,
  ResourceRef,
  TaskId,
} from "@onepix/domain";

import type {
  MediaDiagnostic,
  MediaDiagnosticCode,
} from "../contracts/diagnostic.js";
import {
  isCanonicalNarrationAudioProbe,
  type IntendedArtifact,
  type MediaJob,
} from "../contracts/media-job.js";
import type { NormalizedProbe } from "../contracts/probe.js";
import { frameRateValue, matchesFrameRate } from "../contracts/frame-rate.js";
import { CompositionError, type CompositionEvidence, type CompositionSourceEvidence } from "../contracts/composition.js";
import {
  FfmpegProbeAdapter,
  type MediaProcessRunner,
  type MediaStreamTiming,
} from "./probe-adapter.js";
import { MediaProcessSupervisor } from "./process-supervisor.js";
import type { VerifiedFfmpegRuntime } from "./runtime-verifier.js";
import {
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";

const processTimeoutMs = 120_000;
const terminationFailedDetail = "Media process termination failed";
const ffmpegLogBytes = 256 * 1024;
const maxCanvasPixels = 1920 * 1920;
const taskIdPattern = /^task_[a-z0-9]{26}$/u;

type MediaReference = ArtifactRef | ResourceRef;

interface MaterializedMedia {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly reference: MediaReference;
}

export interface MediaInputBytesPort {
  resolve(
    reference: MediaReference,
    signal?: AbortSignal,
  ): Promise<Uint8Array | undefined>;
}

export interface MediaExecutionContext {
  /** Trusted host callback; never part of a media job or its digest. */
  readonly admit?: (()=>Promise<void>) | undefined;
  readonly correlationId: string;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
  /** Host-authenticated fixed-sample presentation; never part of a serialized job. */
  readonly compositionPresentationTitles?:readonly {readonly shot_id:string;readonly title:string}[];
  /** The admitted aggregate byte allowance for composition, supplied by its native owner. */
  readonly compositionMaxInputBytes?: number;
}

export type MediaExecutionResult =
  | import("../contracts/timed-extraction.js").ImagePreview
  | import("../contracts/timed-extraction.js").SampledFrames
  | import("../contracts/timed-extraction.js").SceneCutCandidates
  | import("./audio-range.js").ExtractedAudioRange
  | { readonly kind: "composition-artifact"; readonly artifact: ArtifactRef; readonly probe: NormalizedProbe; readonly evidence: CompositionEvidence }
  | { readonly kind: "composition-source"; readonly evidence: CompositionSourceEvidence }
  | {
      readonly kind: "artifact";
      readonly artifact: ArtifactRef;
      readonly probe: NormalizedProbe;
    }
  | {
      readonly kind: "image-artifact";
      readonly artifact: ArtifactRef;
    }
  | {
      readonly kind: "probe";
      readonly probe: NormalizedProbe;
    };

export type MediaSupervisorFactory = (
  workspaceRoot: string,
) => MediaProcessRunner;

export type MediaWorkspaceFactory = (
  utilityRoot: string,
  taskId: TaskId,
) => Promise<MediaWorkspace>;

export interface FfmpegMediaExecutorOptions {
  readonly verifiedOutput?: VerifiedMediaOutputHook;
  readonly artifactStore: ArtifactStore;
  readonly inputBytes: MediaInputBytesPort;
  readonly runtime: VerifiedFfmpegRuntime;
  readonly supervisorFactory?: MediaSupervisorFactory;
  readonly utilityRoot: string;
  readonly workspaceFactory?: MediaWorkspaceFactory;
}

export class MediaExecutionError extends Error {
  readonly diagnostic: MediaDiagnostic;

  constructor(diagnostic: MediaDiagnostic) {
    super(diagnostic.detail);
    this.name = "MediaExecutionError";
    this.diagnostic = diagnostic;
  }
}

export function mediaDiagnostic(
  correlationId: string,
  code: MediaDiagnosticCode,
  detail: string,
): MediaDiagnostic {
  return Object.freeze({
    code,
    correlation_id: correlationId,
    detail,
    retryable: false,
    stage: "media",
  });
}

export class FfmpegMediaExecutor {
  readonly #verifiedOutput: VerifiedMediaOutputHook | undefined;
  readonly #artifactStore: ArtifactStore;
  readonly #inputBytes: MediaInputBytesPort;
  readonly #runtime: VerifiedFfmpegRuntime;
  readonly #supervisorFactory: MediaSupervisorFactory;
  readonly #utilityRoot: string;
  readonly #workspaceFactory: MediaWorkspaceFactory;

  constructor(options: FfmpegMediaExecutorOptions) {
    this.#verifiedOutput = options.verifiedOutput;
    this.#artifactStore = options.artifactStore;
    this.#inputBytes = options.inputBytes;
    this.#runtime = options.runtime;
    this.#supervisorFactory =
      options.supervisorFactory ??
      ((workspaceRoot) =>
        new MediaProcessSupervisor({
          runtime: this.#runtime,
          workspaceRoot,
        }));
    this.#utilityRoot = options.utilityRoot;
    this.#workspaceFactory =
      options.workspaceFactory ?? TaskMediaWorkspace.create;
  }

  async execute(
    untrustedJob: MediaJob,
    untrustedContext: MediaExecutionContext,
  ): Promise<MediaExecutionResult> {
    const context = ownContext(untrustedContext);
    let job: MediaJob;
    try {
      const { mediaJobSchema } = await import("../contracts/media-job.js");
      job = mediaJobSchema.parse(untrustedJob);
      validateJobTask(job, context.taskId);
    } catch {
      throw inputError(context.correlationId);
    }
    if (context.signal.aborted) {
      throw cancelledError(context.correlationId);
    }

    let workspace: MediaWorkspace;
    try {
      workspace = await this.#workspaceFactory(
        this.#utilityRoot,
        context.taskId,
      );
    } catch {
      throw new MediaExecutionError(
        mediaDiagnostic(
          context.correlationId,
          "MEDIA_PROCESS_FAILED",
          "Media workspace could not be created",
        ),
      );
    }
    let ownedRunner: MediaProcessRunner | undefined;
    const runner: MediaProcessRunner = {
      run: (request) => {
        ownedRunner ??= this.#supervisorFactory(workspace.root);
        return ownedRunner.run(request);
      },
    };
    const probeAdapter = new FfmpegProbeAdapter(runner);
    const snapshots = new Map<string, Promise<MaterializedMedia>>();
    try {
      const result = await this.#executeOwned(
        job,
        context,
        workspace,
        runner,
        probeAdapter,
        snapshots,
      );
      try {
        await workspace.cleanup();
      } catch {
        throw workspaceCleanupError(context.correlationId);
      }
      return result;
    } catch (error) {
      const ownedError = normalizeError(error, context.correlationId);
      if (ownedError.diagnostic.detail === terminationFailedDetail) {
        try {
          await workspace.preserveForDeferredRecovery();
        } catch {
          // A termination failure always leaves the workspace isolated.
        }
        throw ownedError;
      }
      try {
        await workspace.cleanup();
      } catch {
        // Preserve the stable execution diagnostic when cleanup also fails.
      }
      throw ownedError;
    }
  }

  async #executeOwned(
    job: MediaJob,
    context: MediaExecutionContext,
    workspace: MediaWorkspace,
    runner: MediaProcessRunner,
    probeAdapter: FfmpegProbeAdapter,
    snapshots: Map<string, Promise<MaterializedMedia>>,
  ): Promise<MediaExecutionResult> {
    switch (job.kind) {
      case "imagePreview": {const {executeImagePreview}=await import("./image-preview.js");return executeImagePreview(job,{workspace,runner,context,snapshot:ref=>this.#snapshot(ref,0,workspace,context,snapshots)},this.#artifactStore);}
      case "sampleFrames":
      case "detectSceneCuts": {
        const {executeTimedExtraction}=await import("./timed-extraction.js");
        return executeTimedExtraction(job,{workspace,runner,context,snapshot:ref=>this.#snapshot(ref,0,workspace,context,snapshots)},this.#artifactStore);
      }
      case "extractAudioRange": {
        try {
          const { extractAudioRange } = await import("./audio-range.js");
          return await extractAudioRange(job, { workspace, runner, context, snapshot: ref => this.#snapshot(ref, 0, workspace, context, snapshots) });
        } catch (error) {
          if (error instanceof CompositionError) throw new MediaExecutionError({ ...mediaDiagnostic(context.correlationId, "MEDIA_INPUT_INVALID", error.message), composition_code: error.code });
          throw error;
        }
      }
      case "composition": {
        let index = 0;
        try {
          const { executeComposition } = await import("./composition-execution.js");
          return await executeComposition(job, { workspace, runner, context, snapshot: ref => this.#snapshot(ref, index++, workspace, context, snapshots) }, this.#artifactStore, this.#verifiedOutput);
        } catch (error) {
          if (error instanceof CompositionError) throw new MediaExecutionError({ ...mediaDiagnostic(context.correlationId, error.code === "OUTPUT_INVALID" ? "MEDIA_OUTPUT_INVALID" : "MEDIA_INPUT_INVALID", error.message), affected_ids: [...error.affected_ids], composition_code: error.code });
          throw error;
        }
      }
      case "compositionThumbnail": {
        const { executeCompositionThumbnail } = await import("./composition-thumbnail.js");
        return executeCompositionThumbnail(job, { workspace, runner, context, snapshot: ref => this.#snapshot(ref, 0, workspace, context, snapshots) }, this.#artifactStore, this.#verifiedOutput);
      }
      case "probe": {
        const media = await this.#snapshot(
          job.media,
          0,
          workspace,
          context,
          snapshots,
        );
        if (job.inspection === "composition") {
          const { inspectCompositionMedia } = await import("./composition-inspection.js");
          try {
            const inspected = await inspectCompositionMedia({ workspace, runner, context, snapshot: ref => this.#snapshot(ref, 1, workspace, context, snapshots) }, media.path, media.bytes);
            return Object.freeze({ kind: "composition-source", evidence: inspected.evidence });
          } catch (error) {
            if (error instanceof CompositionError) throw new MediaExecutionError({ ...mediaDiagnostic(context.correlationId, "MEDIA_INPUT_INVALID", error.message), affected_ids: [job.media.id], composition_code: error.code });
            throw error;
          }
        }
        return Object.freeze({
          kind: "probe",
          probe: await probeOwned(
            media.path,
            workspace,
            context,
            probeAdapter,
            job.inspection === "provider-output",
          ),
        });
      }
      case "segment": {
        const visual =
          job.visual === undefined
            ? undefined
            : await this.#snapshot(
                job.visual,
                0,
                workspace,
                context,
                snapshots,
              );
        const speech =
          job.speech === undefined
            ? undefined
            : await this.#snapshot(
                job.speech,
                1,
                workspace,
                context,
                snapshots,
              );
        if (speech !== undefined) {
          await requireMediaStream(
            speech,
            "audio",
            workspace,
            context,
            probeAdapter,
          );
        }
        const visualMode =
          visual === undefined
            ? undefined
            : await classifyVisual(
                visual,
                workspace,
                context,
                probeAdapter,
              );
        const candidate = await workspace.createCandidate("mp4");
        await runFfmpeg(
          runner,
          candidate,
          segmentArgv(
            job,
            visual?.path,
            visualMode,
            speech?.path,
            candidate.path,
          ),
          workspace,
          context,
        );
        return this.#verifyAndPublish(
          candidate.path,
          job.output,
          job.audio_channels,
          job.duration_ms,
          { height: job.height, width: job.width, frameRate: job.video.frameRate },
          workspace,
          context,
          probeAdapter,
        );
      }
      case "extractFrame": {
        const video = await this.#snapshot(
          job.video,
          0,
          workspace,
          context,
          snapshots,
        );
        await requireMediaStream(
          video,
          "video",
          workspace,
          context,
          probeAdapter,
        );
        const candidate = await workspace.createCandidate("png");
        await runFfmpeg(
          runner,
          candidate,
          extractFrameArgv(video.path, candidate.path),
          workspace,
          context,
        );
        return this.#verifyAndPublishImage(
          candidate.path,
          job.output,
          context,
        );
      }
      case "concatAudio": {
        const inputs = await Promise.all(
          job.inputs.map(async (input, index) => ({
            media: await this.#snapshot(
              input.artifact,
              index,
              workspace,
              context,
              snapshots,
            ),
            plannedProbe: input.probe,
          })),
        );
        for (const input of inputs) {
          const actual = await probeOwned(
            input.media.path,
            workspace,
            context,
            probeAdapter,
          );
          requireProbeStream(actual, "audio", context.correlationId);
          if (!sameProbe(actual, input.plannedProbe)) {
            throw inputError(context.correlationId);
          }
        }
        const candidate = await workspace.createCandidate("mp3");
        await runFfmpeg(
          runner,
          candidate,
          audioConcatArgv(
            job,
            inputs.map(({ media, plannedProbe }) => ({
              path: media.path,
              probe: plannedProbe,
            })),
            candidate.path,
          ),
          workspace,
          context,
        );
        return this.#verifyAndPublishAudio(
          candidate.path,
          job.output,
          job.duration_ms,
          workspace,
          context,
          probeAdapter,
        );
      }
      case "concat": {
        const segments = await Promise.all(
          job.segments.map(async (segment, index) => ({
            media: await this.#snapshot(
              segment.artifact,
              index,
              workspace,
              context,
              snapshots,
            ),
            plannedProbe: segment.probe,
          })),
        );
        for (const segment of segments) {
          const actual = await probeOwned(
            segment.media.path,
            workspace,
            context,
            probeAdapter,
          );
          requireProbeStream(
            actual,
            "video",
            context.correlationId,
          );
          if (!sameProbe(actual, segment.plannedProbe)) {
            throw inputError(context.correlationId);
          }
        }
        const candidate = await workspace.createCandidate("mp4");
        if (job.operation === "copy_canonical_segment") {
          await writeFile(candidate.path, segments[0]!.media.bytes, { mode: 0o600 });
        } else {
          await runFfmpeg(
            runner,
            candidate,
            concatArgv(
              job,
              segments.map(({ media, plannedProbe }) => ({
                path: media.path,
                probe: plannedProbe,
              })),
              candidate.path,
            ),
            workspace,
            context,
          );
        }
        return this.#verifyAndPublish(
          candidate.path,
          job.output,
          job.audio_channels,
          job.duration_ms,
          { height: job.height, width: job.width, frameRate: job.video.frameRate },
          workspace,
          context,
          probeAdapter,
        );
      }
      case "mixBgm": {
        const video = await this.#snapshot(
          job.video,
          0,
          workspace,
          context,
          snapshots,
        );
        const actual = await probeOwned(
          video.path,
          workspace,
          context,
          probeAdapter,
        );
        requireProbeStream(actual, "video", context.correlationId);
        if (!sameProbe(actual, job.video_probe)) {
          throw inputError(context.correlationId);
        }
        const music =
          job.music === undefined
            ? undefined
            : await this.#snapshot(
                job.music,
                1,
                workspace,
                context,
                snapshots,
              );
        if (music !== undefined) {
          await requireMediaStream(
            music,
            "audio",
            workspace,
            context,
            probeAdapter,
          );
        }
        const candidate = await workspace.createCandidate("mp4");
        if (job.operation === "preserve_video_audio") {
          await writeFile(candidate.path, video.bytes, { mode: 0o600 });
        } else {
          if (music === undefined) {
            throw inputError(context.correlationId);
          }
          await runFfmpeg(
            runner,
            candidate,
            bgmArgv(job, video.path, music.path, candidate.path),
            workspace,
            context,
          );
        }
        return this.#verifyAndPublish(
          candidate.path,
          job.output,
          job.audio_channels,
          job.timeline_ms,
          videoDimensions(job.video_probe),
          workspace,
          context,
          probeAdapter,
        );
      }
      case "download":
        throw inputError(context.correlationId);
    }
  }

  #snapshot(
    reference: MediaReference,
    index: number,
    workspace: MediaWorkspace,
    context: MediaExecutionContext,
    snapshots: Map<string, Promise<MaterializedMedia>>,
  ): Promise<MaterializedMedia> {
    const identity = referenceIdentity(reference);
    const existing = snapshots.get(identity);
    if (existing !== undefined) {
      return existing;
    }
    const snapshot = (async () => {
      const bytes = await this.#resolveBytes(reference, context);
      const path = await this.#materialize(reference, index, workspace, bytes);
      return Object.freeze({ bytes, path, reference });
    })();
    snapshots.set(identity, snapshot);
    return snapshot;
  }

  async #materialize(
    reference: MediaReference,
    index: number,
    workspace: MediaWorkspace,
    bytes: Uint8Array,
  ): Promise<string> {
    const extension =
      "kind" in reference
        ? reference.kind === "audio"
          ? "audio"
          : reference.kind === "image"
            ? "png"
            : "mp4"
        : "media";
    const path = join(
      workspace.inputs,
      `${String(index).padStart(3, "0")}-${reference.digest}.${extension}`,
    );
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const existing = await readFile(path);
      if (sha256(existing) !== reference.digest) {
        throw new Error("Materialized media digest changed");
      }
    }
    return path;
  }

  async #resolveBytes(
    reference: MediaReference,
    context: MediaExecutionContext,
  ): Promise<Uint8Array> {
    if (reference.task_id !== context.taskId || context.signal.aborted) {
      throw context.signal.aborted
        ? cancelledError(context.correlationId)
        : inputError(context.correlationId);
    }
    let resolved: Uint8Array | undefined;
    try {
      resolved = await this.#inputBytes.resolve(reference, context.signal);
    } catch {
      throw inputError(context.correlationId);
    }
    if (resolved === undefined) {
      throw inputError(context.correlationId);
    }
    const bytes = new Uint8Array(resolved);
    if (sha256(bytes) !== reference.digest) {
      throw inputError(context.correlationId);
    }
    return bytes;
  }

  async #verifyAndPublish(
    path: string,
    output: IntendedArtifact,
    channels: 1 | 2,
    durationMs: number,
    dimensions: { readonly height: number; readonly width: number; readonly frameRate: number },
    workspace: MediaWorkspace,
    context: MediaExecutionContext,
    probeAdapter: FfmpegProbeAdapter,
  ): Promise<Extract<MediaExecutionResult, { readonly kind: "artifact" }>> {
    let probe: NormalizedProbe;
    let timing: MediaStreamTiming;
    try {
      const inspection = await inspectOwned(
        path,
        workspace,
        context,
        probeAdapter,
      );
      probe = inspection.probe;
      timing = inspection.timing;
    } catch (error) {
      if (
        error instanceof MediaExecutionError &&
        error.diagnostic.code === "MEDIA_INPUT_INVALID"
      ) {
        throw outputError(context.correlationId);
      }
      throw error;
    }
    if (!validCanonicalOutput(probe, timing, channels, durationMs, dimensions)) {
      throw outputError(context.correlationId);
    }
    if (context.signal.aborted) {
      throw cancelledError(context.correlationId);
    }
    const bytes = await readFile(path);
    const digest = sha256(bytes);
    const {
      artifactRefSchema,
      relativeArtifactPathSchema,
    } = await import("@onepix/domain");
    const artifactPath: RelativeArtifactPath = relativeArtifactPathSchema.parse(
      `media/${output.id}.mp4`,
    );
    if (context.signal.aborted) {
      throw cancelledError(context.correlationId);
    }
    // ArtifactStore.put is the full-artifact commit point and is not cancellable.
    let record;
    try {
      record = await this.#artifactStore.put({
        bytes,
        kind: output.kind,
        path: artifactPath,
        task_id: output.task_id,
      });
    } catch {
      throw outputError(context.correlationId);
    }
    if (
      record.kind !== output.kind ||
      record.path !== artifactPath ||
      record.sha256 !== digest ||
      record.size !== bytes.byteLength ||
      record.task_id !== output.task_id
    ) {
      throw outputError(context.correlationId);
    }
    const artifact = artifactRefSchema.parse({
      ...output,
      digest: record.sha256,
    });
    return Object.freeze({ artifact, kind: "artifact", probe });
  }

  async #verifyAndPublishAudio(
    path: string,
    output: IntendedArtifact,
    durationMs: number,
    workspace: MediaWorkspace,
    context: MediaExecutionContext,
    probeAdapter: FfmpegProbeAdapter,
  ): Promise<Extract<MediaExecutionResult, { readonly kind: "artifact" }>> {
    let probe: NormalizedProbe;
    try {
      probe = await probeOwned(path, workspace, context, probeAdapter);
    } catch (error) {
      if (
        error instanceof MediaExecutionError &&
        error.diagnostic.code === "MEDIA_INPUT_INVALID"
      ) {
        throw outputError(context.correlationId);
      }
      throw error;
    }
    if (
      output.kind !== "audio" ||
      !isCanonicalNarrationAudioProbe(probe, { duration_ms: durationMs })
    ) {
      throw outputError(context.correlationId);
    }
    if (context.signal.aborted) throw cancelledError(context.correlationId);
    const bytes = await readFile(path);
    const digest = sha256(bytes);
    const {
      artifactRefSchema,
      relativeArtifactPathSchema,
    } = await import("@onepix/domain");
    const artifactPath: RelativeArtifactPath = relativeArtifactPathSchema.parse(
      `media/${output.id}.mp3`,
    );
    if (context.signal.aborted) throw cancelledError(context.correlationId);
    let record;
    try {
      record = await this.#artifactStore.put({
        bytes,
        kind: output.kind,
        path: artifactPath,
        task_id: output.task_id,
      });
    } catch {
      throw outputError(context.correlationId);
    }
    if (
      record.kind !== output.kind ||
      record.path !== artifactPath ||
      record.sha256 !== digest ||
      record.size !== bytes.byteLength ||
      record.task_id !== output.task_id
    ) {
      throw outputError(context.correlationId);
    }
    const artifact = artifactRefSchema.parse({
      ...output,
      digest: record.sha256,
    });
    return Object.freeze({ artifact, kind: "artifact", probe });
  }

  async #verifyAndPublishImage(
    path: string,
    output: IntendedArtifact,
    context: MediaExecutionContext,
  ): Promise<Extract<MediaExecutionResult, { readonly kind: "image-artifact" }>> {
    if (output.kind !== "image" || context.signal.aborted) {
      throw context.signal.aborted
        ? cancelledError(context.correlationId)
        : outputError(context.correlationId);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(path));
      const image = PNG.sync.read(Buffer.from(bytes));
      if (image.width !== 640 || image.height !== 360) {
        throw new Error("Extracted frame dimensions are invalid");
      }
    } catch {
      throw outputError(context.correlationId);
    }
    const digest = sha256(bytes);
    const { artifactRefSchema, relativeArtifactPathSchema } = await import("@onepix/domain");
    const artifactPath: RelativeArtifactPath = relativeArtifactPathSchema.parse(
      `media/${output.id}.png`,
    );
    if (context.signal.aborted) throw cancelledError(context.correlationId);
    let record;
    try {
      record = await this.#artifactStore.put({
        bytes,
        kind: output.kind,
        path: artifactPath,
        task_id: output.task_id,
      });
    } catch {
      throw outputError(context.correlationId);
    }
    if (
      record.kind !== output.kind ||
      record.path !== artifactPath ||
      record.sha256 !== digest ||
      record.size !== bytes.byteLength ||
      record.task_id !== output.task_id
    ) {
      throw outputError(context.correlationId);
    }
    return Object.freeze({
      artifact: artifactRefSchema.parse({ ...output, digest: record.sha256 }),
      kind: "image-artifact",
    });
  }
}

function ownContext(context: MediaExecutionContext): MediaExecutionContext {
  if (
    context === null ||
    typeof context !== "object" ||
    typeof context.correlationId !== "string" ||
    !/^correlation_[a-z0-9]{26}$/u.test(context.correlationId) ||
    !(context.signal instanceof AbortSignal) ||
    context.admit!==undefined && typeof context.admit!=="function"
  ) {
    throw new MediaExecutionError(
      mediaDiagnostic(
        "correlation_00000000000000000000000000",
        "MEDIA_INPUT_INVALID",
        "Media execution context is invalid",
      ),
    );
  }
  if (
    typeof context.taskId !== "string" ||
    !taskIdPattern.test(context.taskId)
  ) {
    throw inputError(context.correlationId);
  }
  const presentation=context.compositionPresentationTitles;
  if(presentation!==undefined&&(!Array.isArray(presentation)||presentation.length>64||presentation.some(value=>typeof value!=="object"||value===null||typeof value.shot_id!=="string"||!value.shot_id.length||value.shot_id.length>160||typeof value.title!=="string"||!value.title.trim()||value.title.length>20000)))throw inputError(context.correlationId);
  const titles=presentation&&Object.freeze(presentation.map(value=>Object.freeze({shot_id:value.shot_id,title:value.title})));
  const compositionMaxInputBytes=context.compositionMaxInputBytes;
  if(compositionMaxInputBytes!==undefined&&(!Number.isSafeInteger(compositionMaxInputBytes)||
    compositionMaxInputBytes<1||compositionMaxInputBytes>shortDramaFinalCompositionInputBytes))throw inputError(context.correlationId);
  return Object.freeze({
    correlationId: context.correlationId,
    signal: context.signal,
    taskId: context.taskId,
    ...(context.admit?{admit:context.admit}:{}),
    ...(titles?{compositionPresentationTitles:titles}:{}),
    ...(compositionMaxInputBytes===undefined?{}:{compositionMaxInputBytes}),
  });
}

function validateJobTask(job: MediaJob, taskId: TaskId): void {
  const references: MediaReference[] = [];
  switch (job.kind) {
    case "imagePreview":references.push(job.image);if(job.output.task_id!==taskId)throw Error("task");break;
    case "sampleFrames":
      if(job.outputs.some(output=>output.task_id!==taskId))throw Error("task");
      references.push(job.video);break;
    case "detectSceneCuts":references.push(job.video);break;
    case "extractAudioRange":references.push(job.video);break;
    case "composition":
      references.push(...job.sources.map(source => source.artifact));
      for (const scene of job.scenes) for (const plane of scene.layers) if (plane.kind === "raster"||plane.kind==="image") {
        references.push(plane.artifact);
        if (plane.kind==="raster"&&plane.text) references.push(plane.text.measurement_ref);
      }
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "probe":
      references.push(job.media);
      break;
    case "segment":
      if (job.speech !== undefined) references.push(job.speech);
      if (job.visual !== undefined) references.push(job.visual);
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "compositionThumbnail":
    case "extractFrame":
      references.push(job.video);
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "concatAudio":
      references.push(...job.inputs.map(({ artifact }) => artifact));
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "concat":
      references.push(...job.segments.map(({ artifact }) => artifact));
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "mixBgm":
      references.push(job.video);
      if (job.music !== undefined) references.push(job.music);
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
    case "download":
      references.push(job.resource);
      if (job.output.task_id !== taskId) throw new Error("task");
      break;
  }
  if (references.some((reference) => reference.task_id !== taskId)) {
    throw new Error("task");
  }
}

async function probeOwned(
  path: string,
  workspace: MediaWorkspace,
  context: MediaExecutionContext,
  adapter: FfmpegProbeAdapter,
  providerOutput = false,
): Promise<NormalizedProbe> {
  const candidate = await workspace.createCandidate("probe");
  return adapter.probe(path, {
    ...(providerOutput && { providerOutput }),
    candidatePath: candidate.path,
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    signal: context.signal,
  });
}

async function inspectOwned(
  path: string,
  workspace: MediaWorkspace,
  context: MediaExecutionContext,
  adapter: FfmpegProbeAdapter,
) {
  const candidate = await workspace.createCandidate("probe");
  return adapter.inspect(path, {
    candidatePath: candidate.path,
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    signal: context.signal,
  });
}

async function runFfmpeg(
  runner: MediaProcessRunner,
  candidate: MediaCandidate,
  argv: readonly string[],
  workspace: MediaWorkspace,
  context: MediaExecutionContext,
): Promise<void> {
  const result = await runner.run({
    argv,
    candidatePaths: [candidate.path],
    candidateRoot: candidate.root,
    correlationId: context.correlationId,
    cwd: workspace.work,
    executable: "ffmpeg",
    logBudgetBytes: ffmpegLogBytes,
    signal: context.signal,
    timeoutMs: processTimeoutMs,
  });
  if (!result.ok) {
    throw new MediaExecutionError(result.diagnostic);
  }
}

function segmentArgv(
  job: Extract<MediaJob, { readonly kind: "segment" }>,
  visual: string | undefined,
  visualMode: "image" | "video" | undefined,
  speech: string | undefined,
  output: string,
): readonly string[] {
  const argv = ["-hide_banner", "-loglevel", "error", "-y"];
  if (visual === undefined) {
    argv.push("-f", "lavfi", "-i", `color=c=black:s=${job.width}x${job.height}:r=${job.video.frameRate}`);
  } else if (visualMode === "video") {
    argv.push("-stream_loop", "-1", "-i", visual);
  } else {
    argv.push("-loop", "1", "-i", visual);
  }
  if (speech === undefined) {
    argv.push(
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=mono:sample_rate=48000",
    );
  } else {
    argv.push("-i", speech);
  }
  argv.push(
    "-t",
    seconds(job.duration_ms),
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-vf",
    `scale=${String(job.width)}:${String(job.height)}:force_original_aspect_ratio=decrease,pad=${String(job.width)}:${String(job.height)}:(ow-iw)/2:(oh-ih)/2,fps=${job.video.frameRate},format=yuv420p`,
    "-af",
    "aresample=48000,aformat=sample_rates=48000:channel_layouts=mono,apad",
    "-c:v",
    "libx264",
    "-preset",
    job.video.preset,
    "-crf",
    String(job.video.crf),
    "-pix_fmt",
    job.video.pixelFormat,
    "-r",
    String(job.video.frameRate),
    "-c:a",
    job.video.audioCodec,
    "-ar",
    String(job.video.audioRate),
    "-ac",
    String(job.audio_channels),
    "-movflags",
    "+faststart",
    output,
  );
  return Object.freeze(argv);
}

function extractFrameArgv(input: string, output: string): readonly string[] {
  return Object.freeze([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-sseof",
    "-2",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-an",
    "-vf",
    "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,format=rgba",
    "-fps_mode",
    "passthrough",
    "-update",
    "1",
    "-c:v",
    "png",
    output,
  ]);
}

function concatArgv(
  job: Extract<MediaJob, { readonly kind: "concat" }>,
  inputs: readonly {
    readonly path: string;
    readonly probe: NormalizedProbe;
  }[],
  output: string,
): readonly string[] {
  const argv = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const input of inputs) argv.push("-i", input.path);
  const layout = job.audio_channels === 1 ? "mono" : "stereo";
  const filters: string[] = [];
  for (const index of inputs.keys()) {
    filters.push(
      `[${index}:v:0]fps=${job.video.frameRate},scale=${String(job.width)}:${String(job.height)}:force_original_aspect_ratio=decrease,pad=${String(job.width)}:${String(job.height)}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,format=yuv420p[v${index}]`,
    );
    const hasAudio = inputs[index]!.probe.streams.some(
      (stream) => stream.codec_type === "audio",
    );
    filters.push(
      hasAudio
        ? `[${index}:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=${layout},apad,atrim=duration=${inputs[index]!.probe.format.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`
        : `anullsrc=r=48000:cl=${layout},atrim=duration=${inputs[index]!.probe.format.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`,
    );
  }
  filters.push(
    `${inputs.map((_, index) => `[v${index}][a${index}]`).join("")}concat=n=${inputs.length}:v=1:a=1[v][a]`,
  );
  argv.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    job.video.videoCodec,
    "-preset",
    job.video.preset,
    "-crf",
    String(job.video.crf),
    "-pix_fmt",
    job.video.pixelFormat,
    "-r",
    String(job.video.frameRate),
    "-c:a",
    job.video.audioCodec,
    "-ar",
    String(job.video.audioRate),
    "-ac",
    String(job.audio_channels),
    "-movflags",
    "+faststart",
    output,
  );
  return Object.freeze(argv);
}

function audioConcatArgv(
  job: Extract<MediaJob, { readonly kind: "concatAudio" }>,
  inputs: readonly {
    readonly path: string;
    readonly probe: NormalizedProbe;
  }[],
  output: string,
): readonly string[] {
  const argv = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const input of inputs) argv.push("-i", input.path);
  const filters = inputs.map((input, index) =>
    `[${index}:a:0]aresample=${job.audio.sampleRate},aformat=sample_rates=${job.audio.sampleRate}:channel_layouts=mono,atrim=duration=${input.probe.format.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`
  );
  filters.push(
    `${inputs.map((_, index) => `[a${index}]`).join("")}concat=n=${inputs.length}:v=0:a=1[a]`,
  );
  argv.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[a]",
    "-c:a",
    job.audio.audioCodec,
    "-ar",
    String(job.audio.sampleRate),
    "-ac",
    String(job.audio.channels),
    "-b:a",
    `${job.audio.bitrateKbps}k`,
    "-f",
    job.audio.container,
    output,
  );
  return Object.freeze(argv);
}

async function classifyVisual(
  media: MaterializedMedia,
  workspace: MediaWorkspace,
  context: MediaExecutionContext,
  probeAdapter: FfmpegProbeAdapter,
): Promise<"image" | "video"> {
  if ("kind" in media.reference && media.reference.kind === "video") {
    const probe = await probeOwned(
      media.path,
      workspace,
      context,
      probeAdapter,
    );
    requireProbeStream(probe, "video", context.correlationId);
    return "video";
  }
  const isDeclaredImage =
    "kind" in media.reference && media.reference.kind === "image";
  const isPng =
    media.bytes.byteLength >= 8 &&
    Buffer.from(media.bytes.subarray(0, 8)).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  if (isPng) {
    try {
      const image = PNG.sync.read(Buffer.from(media.bytes));
      if (
        image.width <= 0 ||
        image.height <= 0 ||
        image.width * image.height > maxCanvasPixels
      ) {
        throw new Error("Image dimensions are invalid");
      }
      return "image";
    } catch {
      throw inputError(context.correlationId);
    }
  }
  if (isDeclaredImage) return "image";
  const probe = await probeOwned(
    media.path,
    workspace,
    context,
    probeAdapter,
  );
  if (!probe.streams.some((stream) => stream.codec_type === "video")) {
    throw inputError(context.correlationId);
  }
  const video = probe.streams.find((stream) => stream.codec_type === "video")!;
  if (
    video.width * video.height > maxCanvasPixels ||
    video.width <= 0 ||
    video.height <= 0
  ) {
    throw inputError(context.correlationId);
  }
  return "video";
}

async function requireMediaStream(
  media: MaterializedMedia,
  codecType: "audio" | "video",
  workspace: MediaWorkspace,
  context: MediaExecutionContext,
  probeAdapter: FfmpegProbeAdapter,
): Promise<void> {
  const probe = await probeOwned(
    media.path,
    workspace,
    context,
    probeAdapter,
  );
  requireProbeStream(probe, codecType, context.correlationId);
}

function requireProbeStream(
  probe: NormalizedProbe,
  codecType: "audio" | "video",
  correlationId: string,
): void {
  if (!probe.streams.some((stream) => stream.codec_type === codecType)) {
    throw inputError(correlationId);
  }
}

function bgmArgv(
  job: Extract<MediaJob, { readonly kind: "mixBgm" }>,
  video: string,
  music: string,
  output: string,
): readonly string[] {
  const duration = seconds(job.timeline_ms);
  const argv = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    video,
  ];
  if (job.operation === "mix_loop_trim") {
    argv.push("-stream_loop", "-1");
  }
  argv.push("-i", music);
  const musicFilter =
    job.operation === "mix_once_apad_trim"
      ? `aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,apad,volume=${String(job.music_volume)}`
      : `aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=${String(job.music_volume)}`;
  const hasVideoAudio = job.video_probe.streams.some(
    (stream) => stream.codec_type === "audio",
  );
  const baseFilter = hasVideoAudio
    ? `[0:a:0]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[base]`
    : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration},asetpts=PTS-STARTPTS[base]`;
  argv.push(
    "-filter_complex",
    `${baseFilter};[1:a:0]${musicFilter}[music];[base][music]amix=inputs=2:duration=first:dropout_transition=0,atrim=duration=${duration}[a]`,
    "-map",
    "0:v:0",
    "-map",
    "[a]",
    "-t",
    duration,
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    output,
  );
  return Object.freeze(argv);
}

function validCanonicalOutput(
  probe: NormalizedProbe,
  timing: MediaStreamTiming,
  channels: 1 | 2,
  durationMs: number,
  dimensions: { readonly height: number; readonly width: number; readonly frameRate: number },
): boolean {
  const audioDurationMs =
    timing.audioDuration === undefined
      ? undefined
      : timing.audioDuration * 1_000;
  const videoDurationMs =
    timing.videoDuration === undefined
      ? undefined
      : timing.videoDuration * 1_000;
  if (
    !probe.format.format_name.split(",").includes("mp4") ||
    Math.abs(probe.format.duration * 1_000 - durationMs) > 200 ||
    audioDurationMs === undefined ||
    videoDurationMs === undefined ||
    Math.abs(videoDurationMs - durationMs) > 200 ||
    Math.abs(audioDurationMs - videoDurationMs) > 100 ||
    probe.streams.length !== 2
  ) {
    return false;
  }
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  return (
    audio?.codec_name === "aac" &&
    audio.sample_rate === 48_000 &&
    audio.channels === channels &&
    video?.codec_name === "h264" &&
    video.height === dimensions.height &&
    video.pixel_format === "yuv420p" &&
    matchesFrameRate(video.r_frame_rate, dimensions.frameRate) &&
    video.width === dimensions.width
  );
}

function videoDimensions(probe: NormalizedProbe): {
  readonly frameRate: number;
  readonly height: number;
  readonly width: number;
} {
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const frameRate = frameRateValue(video?.r_frame_rate);
  if (video === undefined || frameRate === undefined) throw new TypeError("Video probe is missing output specification");
  return { height: video.height, width: video.width, frameRate };
}

function referenceIdentity(reference: MediaReference): string {
  return [
    reference.schema_version,
    reference.task_id,
    reference.id,
    "kind" in reference ? reference.kind : "resource",
    reference.digest,
  ].join(":");
}

function sameProbe(left: NormalizedProbe, right: NormalizedProbe): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1_000).toFixed(3);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function inputError(correlationId: string): MediaExecutionError {
  return new MediaExecutionError(
    mediaDiagnostic(
      correlationId,
      "MEDIA_INPUT_INVALID",
      "Media input is invalid",
    ),
  );
}

function outputError(correlationId: string): MediaExecutionError {
  return new MediaExecutionError(
    mediaDiagnostic(
      correlationId,
      "MEDIA_OUTPUT_INVALID",
      "Media output is invalid",
    ),
  );
}

function cancelledError(correlationId: string): MediaExecutionError {
  return new MediaExecutionError(
    mediaDiagnostic(
      correlationId,
      "MEDIA_CANCELLED",
      "Media process was cancelled",
    ),
  );
}

function workspaceCleanupError(correlationId: string): MediaExecutionError {
  return new MediaExecutionError(
    mediaDiagnostic(
      correlationId,
      "MEDIA_PROCESS_FAILED",
      "Media workspace cleanup failed",
    ),
  );
}

function normalizeError(
  error: unknown,
  correlationId: string,
): MediaExecutionError {
  if (error instanceof MediaExecutionError) {
    return error;
  }
  return new MediaExecutionError(
    mediaDiagnostic(
      correlationId,
      "MEDIA_PROCESS_FAILED",
      "Media execution failed",
    ),
  );
}
