import { canonicalCreationValue } from "@onepix/application";
import { creationDeliveryOutput, type VideoCreationDocumentV2 } from "@onepix/domain";
import type { NormalizedProbe } from "@onepix/media";
function equivalentRate(rate: string | undefined, numerator: number, denominator: number): boolean {
  const match = /^(\d+)\/(\d+)$/.exec(rate ?? "");
  if (!match) return false;
  const n = BigInt(match[1]!), d = BigInt(match[2]!);
  return n > 0n && d > 0n && n * BigInt(denominator) === d * BigInt(numerator);
}
/** Checkpoint publication retains the exact authored work and common output policy. */
export function matchesAuthoredPublication(document: VideoCreationDocumentV2, expected: VideoCreationDocumentV2, probe: NormalizedProbe): boolean {
  if (canonicalCreationValue(document) !== canonicalCreationValue(expected)) return false;
  const output = creationDeliveryOutput(expected);
  const video = probe.streams.filter(stream => stream.codec_type === "video");
  const audio = probe.streams.filter(stream => stream.codec_type === "audio");
  const hasAudio = expected.audio_tracks.some(track => track.clips.length > 0);
  const stream = video[0];
  return probe.format.format_name.split(",").includes("mp4") && video.length === 1 &&
    audio.length === Number(hasAudio) && probe.streams.length === 1 + Number(hasAudio) &&
    audio.every(value => value.codec_name === "aac" && value.channels === 2 && value.sample_rate === 48000) &&
    stream !== undefined && stream.codec_name === "h264" && stream.pixel_format === "yuv420p" &&
    stream.width === output.width && stream.height === output.height &&
    equivalentRate(stream.r_frame_rate, output.fps.numerator, output.fps.denominator) &&
    Math.abs(probe.format.duration - output.duration_frames * output.fps.denominator / output.fps.numerator) <= output.fps.denominator / output.fps.numerator;
}
