import type { MediaJob } from "../contracts/media-job.js";
import { CompositionError } from "../contracts/composition.js";
import { mediaLimits } from "../contracts/policy.js";
import { boundedCompositionBytes, compositionProcess, type CompositionIO } from "./composition-inspection.js";
import { inspectDialogueWav } from "./dialogue-driving-audio.js";
import { FfmpegProbeAdapter } from "./probe-adapter.js";

const sampleRate = 48000;

export interface ExtractedAudioRange {
  readonly kind: "extracted-audio-range";
  readonly source_digest: string;
  readonly start_sample: number;
  readonly end_sample: number;
  readonly sample_rate: typeof sampleRate;
  readonly bytes: Uint8Array;
}

/** Composition output starts at zero on a canonical 48 kHz clock. Retain that clock through seeking. */
export async function extractAudioRange(
  job: Extract<MediaJob, { kind: "extractAudioRange" }>,
  io: CompositionIO,
): Promise<ExtractedAudioRange> {
  await io.context.admit?.();
  const source = await io.snapshot(job.video);
  if (source.bytes.byteLength > mediaLimits.downloadBytes) throw new CompositionError("LIMIT", [], "Published video exceeds the local input byte capacity");
  const inspection = await new FfmpegProbeAdapter(io.runner).inspect(source.path, {
    correlationId: io.context.correlationId, cwd: io.workspace.work, signal: io.context.signal,
  });
  const audio = inspection.timing.audioExact;
  const stream = inspection.probe.streams.find(item => item.codec_type === "audio");
  if (!stream) throw new CompositionError("SOURCE_TIMING", [], "The selected composition has no audio track");
  if (stream.sample_rate !== sampleRate || inspection.timing.videoExact?.start_ticks !== "0" || !audio?.time_base || audio.start_ticks !== "0" || !audio.duration_ticks) {
    throw new CompositionError("SOURCE_TIMING", [], "The composition audio clock cannot be pinned to the requested range");
  }
  const {numerator,denominator}=audio.time_base;
  if (BigInt(job.end_sample) * BigInt(denominator) > BigInt(audio.duration_ticks) * BigInt(numerator) * BigInt(sampleRate)) {
    throw new CompositionError("SOURCE_TIMING", [], "The requested range extends past the selected composition audio");
  }
  const seekSeconds = Math.max(0, Math.floor(job.start_sample / sampleRate) - 1);
  // Decode a short lead-in for compressed audio. Stop on the exact half-open sample interval.
  const path = await compositionProcess(io, [
    "-ss", `${seekSeconds}`, "-copyts", "-i", source.path, "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-af", `asettb=1/${sampleRate},atrim=start_pts=${job.start_sample}:end_pts=${job.end_sample},asetpts=PTS-STARTPTS`,
    "-map_metadata", "-1", "-ac", "1", "-c:a", "pcm_s16le",
  ], "wav", 30_000);
  const expected = job.end_sample - job.start_sample;
  const bytes = await boundedCompositionBytes(path, expected * 2 + 4096);
  const measured = inspectDialogueWav(bytes);
  if (measured.sample_rate !== sampleRate || measured.samples !== expected) {
    throw new CompositionError("SOURCE_TIMING", [], "Decoded audio did not cover the exact requested sample interval");
  }
  io.context.signal.throwIfAborted();
  await io.context.admit?.();
  return { kind: "extracted-audio-range", source_digest: job.video.digest, start_sample: job.start_sample, end_sample: job.end_sample, sample_rate: sampleRate, bytes };
}
