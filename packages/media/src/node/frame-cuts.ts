import { createHash } from "node:crypto";
import { artifactRefSchema, exactSourceRangeFits, type ArtifactRef, type ResourceRef, type VideoCreationDocumentV2 } from "@onepix/domain";
import { CompositionError, compositionLimits, compositionSampleBoundary, type CompositionSourceBinding } from "../contracts/composition.js";
import { frameCutJobSchema, type FrameCutJob } from "../contracts/frame-cuts.js";
import { originalSoundEndsAtCut, planComposition, videoCoverage } from "../planning/composition.js";
import { FfmpegMediaExecutor, MediaExecutionError, mediaDiagnostic, type FfmpegMediaExecutorOptions, type MediaExecutionContext } from "./media-executor.js";

type Input = ResourceRef | ArtifactRef;
type Issue = { shot_id: string; source: "video" | "audio"; code: string };

export interface FrameCutPreflight {
  ok: boolean;
  duration_frames: number;
  render_frames: number;
  issues: Issue[];
}

export class FrameCutValidationError extends Error {
  constructor(readonly issues: Issue[]) {
    super("Frame cut source validation failed");
    this.name = "FrameCutValidationError";
  }
}

// A resource has no declared stream kind. Bind it to a composition-local alias
// after probing and keep the original resource as the only read authority.
function bindArtifact(ref: Input, kind: ArtifactRef["kind"]): ArtifactRef {
  if ("kind" in ref) return ref;
  const id = "art_" + createHash("sha256").update(ref.id).digest("hex").slice(0, 26);
  return artifactRefSchema.parse({ ...ref, id, kind });
}

function compile(job: FrameCutJob, sources: CompositionSourceBinding[], start: number, stop: number) {
  const { width, height, fps, output } = job;
  const document: VideoCreationDocumentV2 = {
    schema_version: 2, work_kind: "video", id: "work_" + output.id, revision: 0,
    brief: { title: "", objective: "Assemble selected frame ranges", language: "und",
      output: { schema_version: 1, width, height, fps, duration_frames: stop - start, duration_tolerance_frames: 0 } },
    shots: [], timeline: { clips: [] }, audio_tracks: [], resource_bindings: [],
    artifacts: sources.map(s => ({ ...s.original, kind: s.artifact.kind, dependencies: [], content: s.artifact })),
  };
  const sound: VideoCreationDocumentV2["audio_tracks"][number] = { id: "sound", role: "source", locked: true, clips: [] };
  let cursor = 0;
  for (const [index, item] of job.clips.entries()) {
    const first = Math.max(cursor, start);
    const trim = first - cursor;
    cursor += item.duration_frames;
    const duration_frames = Math.min(cursor, stop) - first;
    if (duration_frames <= 0) continue;
    const artifact = { id: item.video.id, revision: 0 };
    const timing = { start_frame: first - start, duration_frames };
    document.shots.push({
      id: item.shot_id, intent: "Selected take", duration_frames, candidates: [artifact], selected_visual: artifact,
      locked: { visual: true, duration: true, caption: true },
    });
    document.timeline.clips.push({
      id: "cut_" + index, ...timing, shot_id: item.shot_id, artifact, source_in_frame: item.source_start_frame + trim,
    });
    if (item.audio === "mute") continue;
    const separate = typeof item.audio === "object" ? item.audio : undefined;
    sound.clips.push({
      id: "audio_" + index, ...timing, artifact: { id: (separate?.source ?? item.video).id, revision: 0 },
      source_in_frame: (separate?.source_start_frame ?? item.source_start_frame) + trim,
      gain: 10 ** ((item.gain_db ?? 0) / 20),
    });
  }
  if (sound.clips.length) document.audio_tracks.push(sound);
  return planComposition({ document, sources, output });
}

async function prepare(options: FfmpegMediaExecutorOptions, context: MediaExecutionContext, raw: FrameCutJob) {
  const job = frameCutJobSchema.parse(raw);
  if (job.output.task_id !== context.taskId) throw new CompositionError("INVALID", [], "Output belongs to another task");
  const duration_frames = job.clips.reduce((total, clip) => total + clip.duration_frames, 0);
  const start = job.range?.start_frame ?? 0;
  const stop = job.range?.end_frame ?? duration_frames;
  const issues: Issue[] = [];
  const bindings = new Map<string, CompositionSourceBinding>();
  const originals = new Map<string, Input>();
  const failures = new Map<string, string>();
  let bytes = 0;
  const executor = new FfmpegMediaExecutor({
    ...options,
    inputBytes: { async resolve(ref, signal) {
      const data = await options.inputBytes.resolve(ref, signal);
      bytes += data?.byteLength ?? 0;
      return data;
    } },
  });
  async function inspect(ref: Input) {
    if (bindings.has(ref.id) || failures.has(ref.id)) return;
    await context.admit?.();
    try {
      const result = await executor.execute({
        kind: "probe", inspection: "composition", operation: "collect_stable_probe", media: ref,
      }, context);
      if (result.kind !== "composition-source") throw new Error("Expected measured source evidence");
      const { evidence } = result;
      const artifact = bindArtifact(ref, evidence.kind);
      if (bytes > (context.compositionMaxInputBytes ?? compositionLimits.maxAggregateInputBytes)) {
        failures.set(ref.id, "LIMIT");
      } else if (artifact.kind !== evidence.kind || evidence.kind === "image") {
        failures.set(ref.id, "MISSING_CONTENT");
      } else if (originals.has(artifact.id) || artifact.id === job.output.id) {
        failures.set(ref.id, "INVALID");
      } else {
        const binding = { original: { id: ref.id, revision: 0, digest: ref.digest }, artifact, evidence };
        if (evidence.kind === "video") videoCoverage(binding);
        bindings.set(ref.id, binding);
        originals.set(artifact.id, ref);
      }
    } catch (error) {
      if (context.signal.aborted) {
        throw new MediaExecutionError(mediaDiagnostic(context.correlationId, "MEDIA_CANCELLED", "Media process cancelled"));
      }
      if (error instanceof MediaExecutionError && error.diagnostic.code === "MEDIA_INPUT_INVALID") {
        failures.set(ref.id, error.diagnostic.composition_code ?? "MISSING_CONTENT");
      } else if (error instanceof CompositionError) {
        failures.set(ref.id, error.code);
      } else throw error;
    }
  }

  for (const { shot_id, video, source_start_frame, duration_frames, audio } of job.clips) {
    await inspect(video);
    const visual = bindings.get(video.id);
    if (visual?.evidence.kind !== "video") {
      issues.push({ shot_id, source: "video", code: failures.get(video.id) ?? "MISSING_CONTENT" });
    } else if (!exactSourceRangeFits({ schema_version: 1, stream_index: 0, ...videoCoverage(visual) },
      { source_in_frame: source_start_frame, duration_frames, fps: job.fps })) {
      issues.push({ shot_id, source: "video", code: "SOURCE_RANGE" });
    }
    if (audio === "mute" || (typeof audio !== "object" && !visual)) continue;
    const separate = typeof audio === "object" ? audio : undefined;
    const ref = separate?.source ?? video;
    await inspect(ref);
    const sound = bindings.get(ref.id);
    const endFrame = (separate?.source_start_frame ?? source_start_frame) + duration_frames;
    if (!sound || sound.evidence.kind === "image" || !sound.evidence.audio) {
      issues.push({ shot_id, source: "audio", code: failures.get(ref.id) ?? "MISSING_CONTENT" });
    } else if (compositionSampleBoundary(endFrame, job.fps) > sound.evidence.audio.samples &&
      !originalSoundEndsAtCut(sound, endFrame, job.fps)) {
      issues.push({ shot_id, source: "audio", code: "SOURCE_RANGE" });
    }
  }

  const composition = issues.length ? undefined : compile(job, [...bindings.values()], start, stop);
  return {
    report: { ok: !issues.length, duration_frames, render_frames: stop - start, issues },
    composition, originals,
  };
}

/** Resolve and measure every referenced input without creating output artifacts. */
export async function preflightFrameCuts(options: FfmpegMediaExecutorOptions, context: MediaExecutionContext, job: FrameCutJob): Promise<FrameCutPreflight> {
  return (await prepare(options, context, job)).report;
}

/** Preflight and render through the supervised exact composition kernel. */
export async function composeFrameCuts(options: FfmpegMediaExecutorOptions, context: MediaExecutionContext, job: FrameCutJob) {
  const { composition, originals, report } = await prepare(options, context, job);
  if (!composition) throw new FrameCutValidationError(report.issues);
  await context.admit?.();
  const executor = new FfmpegMediaExecutor({
    ...options,
    inputBytes: { async resolve(ref, signal) {
      const original = originals.get(ref.id);
      if (!original || ref.digest !== original.digest || ref.task_id !== original.task_id) return undefined;
      return options.inputBytes.resolve(original, signal);
    } },
    verifiedOutput: async (capture, signal) => {
      await context.admit?.();
      await options.verifiedOutput?.(capture, signal);
    },
  });
  const result = await executor.execute(composition, context);
  if (result.kind !== "composition-artifact") throw new Error("Expected a measured composition");
  return result;
}
