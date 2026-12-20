import { readFile, stat } from "node:fs/promises";
import type { ArtifactRef, ResourceRef } from "@onepix/domain";
import { CompositionError, compositionLimits, type CompositionSourceEvidence } from "../contracts/composition.js";
import type { MediaExecutionContext } from "./media-executor.js";
import { FfmpegProbeAdapter, type MediaProcessRunner } from "./probe-adapter.js";
import type { MediaWorkspace } from "./workspace.js";
import { identifyCompositionStill, inspectedStillPixels, orientationFilter } from "./composition-still.js";
import { mediaLimits } from "../contracts/policy.js";

export interface CompositionIO {
  workspace: MediaWorkspace; runner: MediaProcessRunner; context: MediaExecutionContext;
  snapshot(reference: ArtifactRef | ResourceRef): Promise<{ path: string; bytes: Uint8Array }>;
}
export async function compositionProcess(io: CompositionIO, argv: readonly string[], extension: string, timeoutMs = 120_000) {
  const candidate = await io.workspace.createCandidate(extension);
  const result = await io.runner.run({ executable: "ffmpeg", argv: ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...argv, candidate.path],
    cwd: io.workspace.work, candidatePaths: [candidate.path], candidateRoot: candidate.root,
    correlationId: io.context.correlationId, signal: io.context.signal, timeoutMs, logBudgetBytes: mediaLimits.ffmpegLogBytes });
  if (!result.ok) {
    const { MediaExecutionError } = await import("./media-executor.js");
    throw new MediaExecutionError(result.diagnostic);
  }
  return candidate.path;
}
export async function boundedCompositionBytes(path: string, maxBytes = compositionLimits.maxSourceBytes) {
  if ((await stat(path)).size > maxBytes) throw new CompositionError("LIMIT", [], "Decoded media exceeds composition byte capacity");
  return readFile(path);
}
export async function inspectFrameClock(io: CompositionIO, path: string, selector: "v:0" | "V:0" | "a:0", maxFrames: number = compositionLimits.maxSourceFrames) {
  const result = await io.runner.run({ executable: "ffprobe", argv: ["-v", "error", "-select_streams", selector, "-show_frames", "-show_entries", "frame=best_effort_timestamp,duration:frame_side_data=", "-of", "compact=p=0:nk=1", path],
    cwd: io.workspace.work, correlationId: io.context.correlationId, signal: io.context.signal, timeoutMs: 120_000, logBudgetBytes: 262144 });
  if (!result.ok) { const { MediaExecutionError } = await import("./media-executor.js"); throw new MediaExecutionError(result.diagnostic); }
  const frames: { pts: string; duration: string }[] = [];
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line) continue;
    const [pts, duration] = line.split("|");
    if (!pts || !duration || !/^-?\d+$/.test(pts) || !/^[1-9]\d*$/.test(duration)) throw new CompositionError("SOURCE_TIMING", [], "Decoded frame timing is unavailable");
    frames.push({ pts, duration });
  }
  if (!frames.length || frames.length > maxFrames) throw new CompositionError("SOURCE_TIMING", [], "Decoded frame clock exceeds inspection capacity");
  return frames;
}
export async function inspectCompositionMedia(io: CompositionIO, path: string, bytes: Uint8Array): Promise<{ evidence: CompositionSourceEvidence; audio_path?: string; visual_path?: string }> {
  if (bytes.byteLength > compositionLimits.maxSourceBytes) throw new CompositionError("LIMIT", [], "Source bytes exceed composition capacity");
  const still = identifyCompositionStill(bytes);
  if (still?.format === "png") return { evidence: inspectedStillPixels(bytes, still.orientation) };
  if (still) {
    const inspect = async (count: boolean) => {
      const result = await io.runner.run({ executable: "ffprobe", argv: ["-v", "error", ...(count ? ["-count_frames"] : []), "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name,nb_read_frames", "-of", "json", path], cwd: io.workspace.work, correlationId: io.context.correlationId, signal: io.context.signal, timeoutMs: 30_000, logBudgetBytes: 16384 });
      if (!result.ok) { const { MediaExecutionError } = await import("./media-executor.js"); throw new MediaExecutionError(result.diagnostic); }
      let streams: unknown;
      try { streams = (JSON.parse(result.stdout) as { streams?: unknown }).streams; } catch { throw new CompositionError("SOURCE_TIMING", [], "Still-image header inspection is invalid"); }
      if (!Array.isArray(streams) || streams.length !== 1 || typeof streams[0] !== "object" || streams[0] === null) throw new CompositionError("SOURCE_TIMING", [], "Still-image source must decode exactly one picture stream");
      return streams[0] as { width?: unknown; height?: unknown; codec_name?: unknown; nb_read_frames?: unknown };
    };
    const header = await inspect(false);
    const width = header.width, height = header.height;
    if (typeof width !== "number" || typeof height !== "number" || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > mediaLimits.maxCanvasPixels) throw new CompositionError("LIMIT", [], "Still-image dimensions exceed the pixel budget");
    const counted = await inspect(true);
    if (counted.nb_read_frames !== "1" || counted.width !== width || counted.height !== height || counted.codec_name !== (still.format === "jpeg" ? "mjpeg" : "webp")) throw new CompositionError("SOURCE_TIMING", [], "Still-image bytes do not decode to one stable image");
    const transform = orientationFilter(still.orientation);
    const visual_path = await compositionProcess(io, ["-noautorotate", "-i", path, "-map", "0:v:0", "-frames:v", "1", ...(transform ? ["-vf", transform] : []), "-c:v", "png", "-update", "1"], "png");
    const pixels = await boundedCompositionBytes(visual_path, mediaLimits.maxPngBytes);
    const evidence = inspectedStillPixels(pixels, still.orientation);
    if (evidence.width !== (still.orientation >= 5 ? height : width) || evidence.height !== (still.orientation >= 5 ? width : height)) throw new CompositionError("SOURCE_TIMING", [], "Oriented still pixels differ from decoded dimensions");
    return { evidence, visual_path };
  }
  const inspection = await new FfmpegProbeAdapter(io.runner).inspect(path, {
    correlationId: io.context.correlationId, cwd: io.workspace.work, signal: io.context.signal,
    countFrames: true, excludeAttachedPictures: true,
  });
  const video = inspection.probe.streams.find(stream => stream.codec_type === "video");
  const audioStream = inspection.probe.streams.find(stream => stream.codec_type === "audio");
  const durationLimit=video?120:compositionLimits.maxDurationSeconds;
  if (inspection.probe.format.duration > durationLimit) throw new CompositionError("LIMIT", [], `Source duration exceeds the ${durationLimit} second inspection capacity`);
  let audio: { samples: number; sample_rate: 48000; channels: 2 } | undefined; let audio_path: string | undefined;
  if (audioStream) {
    // Audio packets are not video frames. A single AAC score may span the entire master.
    const packetLimit=compositionLimits.maxFrames;
    const exact = inspection.timing.audioExact;
    if (!exact?.time_base || !exact.duration_ticks || !exact.decoded_frames || BigInt(exact.decoded_frames) > BigInt(packetLimit)) throw new CompositionError("SOURCE_TIMING", [], "Audio lacks bounded decoded timing evidence");
    const clock = await inspectFrameClock(io, path, "a:0",packetLimit);
    if (clock.length !== Number(exact.decoded_frames) || clock.some((frame, i) => i > 0 && BigInt(frame.pts) !== BigInt(clock[i - 1]!.pts) + BigInt(clock[i - 1]!.duration))) throw new CompositionError("SOURCE_TIMING", [], "Audio has unaccounted timestamp gaps");
    if (audioStream.channels !== 1 && audioStream.channels !== 2) throw new CompositionError("SOURCE_TIMING", [], "Composition supports explicit mono duplication or stereo preservation only");
    const channels = audioStream.channels === 1 ? "pan=stereo|c0=c0|c1=c0" : "aformat=channel_layouts=stereo";
    audio_path = await compositionProcess(io, ["-i", path, "-map", "0:a:0", "-vn", "-af", `aresample=48000,${channels},asetpts=PTS-STARTPTS`, "-ac", "2", "-ar", "48000", "-c:a", "pcm_f32le", "-f", "f32le"], "f32");
    const size = (await stat(audio_path)).size;
    if (!size || size > compositionLimits.maxSourceBytes || size % 8) throw new CompositionError("SOURCE_TIMING", [], "Decoded audio sample extent is invalid");
    const ticksToSamples = (ticks: bigint) => ticks * BigInt(exact.time_base!.numerator) * 48000n / BigInt(exact.time_base!.denominator);
    const last = clock.at(-1)!;
    const decodedExtent = ticksToSamples(BigInt(last.pts) + BigInt(last.duration) - BigInt(clock[0]!.pts));
    const declaredExtent = ticksToSamples(BigInt(exact.duration_ticks));
    // Decoder output may include the terminal AAC codec frame. Its bytes exist, but
    // only the intersection of declared content, decoded clock and PCM is selectable.
    const samples = Math.min(size / 8, Number(decodedExtent), Number(declaredExtent));
    if (!Number.isSafeInteger(samples) || samples < 1) throw new CompositionError("SOURCE_TIMING", [], "Audio content sample extent is invalid");
    audio = { samples, sample_rate: 48000, channels: 2 };
  }
  if (video) {
    const exact = inspection.timing.videoExact;
    if (!exact?.time_base || !exact.decoded_frames || BigInt(exact.decoded_frames) > BigInt(compositionLimits.maxSourceFrames)) throw new CompositionError("SOURCE_TIMING", [], "Video lacks bounded decoded timing evidence");
    const frames = await inspectFrameClock(io, path, "V:0");
    if (frames.length !== Number(exact.decoded_frames)) throw new CompositionError("SOURCE_TIMING", [], "Decoded frame inspection is incomplete");
    return { evidence: { kind: "video", width: video.width, height: video.height, time_base: exact.time_base, frames, ...(audio ? { audio } : {}) }, ...(audio_path ? { audio_path } : {}) };
  }
  if (audio) return { evidence: { kind: "audio", audio }, audio_path: audio_path! };
  throw new CompositionError("MISSING_CONTENT", [], "Source has no supported image, video or audio stream");
}
