import { z } from "zod";
import type { AgentCommandDefinition } from "@onepix/agent-execution";
import { canonicalCreationValue, creationCompositionAnalysisSourceSchema } from "@onepix/application";
import { artifactRefSchema } from "@onepix/domain";
import { compositionLimits, type NormalizedProbe } from "@onepix/media";
import { inspectDialogueWav, type MediaExecutionResult } from "@onepix/media/node";
import type { DesktopCreationQuality } from "../composition/creation-quality.js";
import type { StandardMediaService } from "../standard/media-service.js";
import type { CreationResourceExecutionBinding } from "./creation-runner-factory.js";

export const creationMediaInspectReference = { id: "creation.media.inspect", version: "1.0.0" } as const;

const maxIntervalMs = 30_000;
const sampleRate = 48_000;
const samplesPerMs = sampleRate / 1_000;
const timestamp = z.number().int().nonnegative().max(compositionLimits.maxDurationSeconds * 1_000);
const videoArtifact = artifactRefSchema.refine(artifact => artifact.kind === "video");
const audioInterval = { start_ms: timestamp, end_ms: timestamp };
const inputFields = { schema_version: z.literal(1), artifact: videoArtifact };
const inputSchema = z.discriminatedUnion("mode", [
  z.object({ ...inputFields, mode: z.literal("video-properties") }).strict(),
  z.object({ ...inputFields, mode: z.literal("audio-levels"), ...audioInterval }).strict().refine(
    ({ start_ms, end_ms }) => end_ms > start_ms && end_ms - start_ms <= maxIntervalMs,
    "Use a nonempty half-open interval of up to 30 seconds",
  ),
]);

const mediaName = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_,.-]+$/u);
const outputFields = { ...inputFields, work: creationCompositionAnalysisSourceSchema.shape.proof.shape.work };
const dbfs = z.number().max(0).nullable();
const outputSchema = z.discriminatedUnion("mode", [
  z.object({
    ...outputFields,
    mode: z.literal("video-properties"),
    duration_ms: z.number().int().nonnegative(),
    format_name: mediaName,
    video: z.object({
      codec_name: mediaName,
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      pixel_format: mediaName.optional(),
      r_frame_rate: z.string().regex(/^[0-9]{1,10}\/[0-9]{1,10}$/u).optional(),
    }).strict(),
    audio: z.object({
      codec_name: mediaName,
      channels: z.number().int().positive(),
      sample_rate: z.number().int().positive(),
    }).strict().nullable(),
  }).strict(),
  z.object({
    ...outputFields,
    mode: z.literal("audio-levels"),
    ...audioInterval,
    sample_rate: z.literal(sampleRate),
    sample_count: z.number().int().positive().max(maxIntervalMs * samplesPerMs),
    sample_peak_dbfs: dbfs,
    rms_dbfs: dbfs,
    longest_digital_silence_samples: z.number().int().nonnegative().max(maxIntervalMs * samplesPerMs),
  }).strict(),
]);

export function createCreationMediaInspectCommand(options: {
  binding: Pick<CreationResourceExecutionBinding, "resolve">;
  quality: Pick<DesktopCreationQuality, "assertCurrentAnalysisSource" | "readCurrentAnalysisSource">;
  media: Pick<StandardMediaService, "executeAnalysisSource">;
}): AgentCommandDefinition<unknown, unknown> {
  return {
    ...creationMediaInspectReference,
    description: "Inspect the exact current authenticated composition by its video ArtifactRef. Read video-properties for container and stream metadata, or audio-levels for a half-open integer millisecond interval of up to 30 seconds. Audio metrics cover decoded 48 kHz mono PCM sample peaks, RMS and consecutive zero samples.",
    sideEffect: "local-read",
    approval: "never",
    idempotency: "safe",
    inputSchema,
    outputSchema,
    async execute(raw, context) {
      const input = inputSchema.parse(raw);
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(30_000)]);
      const execution = await options.binding.resolve({ ...context, signal }, "execute");
      const admit = async () => {
        signal.throwIfAborted();
        await execution.revalidate();
        signal.throwIfAborted();
      };
      const { source, bytes } = await options.quality.readCurrentAnalysisSource(
        execution.task_session_id, input.artifact, signal, compositionLimits.maxSourceBytes,
      );
      if (source.proof.task_session_id !== execution.task_session_id ||
          !same(source.proof.scope, execution.access.task_scope) ||
          !same(source.artifact, input.artifact)) {
        throw Error("creation_media_inspection_source_mismatch");
      }
      await admit();
      const payload = input.mode === "video-properties"
        ? await options.media.executeAnalysisSource({
          kind: "probe", operation: "collect_stable_probe", media: source.artifact,
        }, bytes, signal, admit).then(result => {
          if (result.kind !== "probe") throw Error("creation_media_inspection_probe_invalid");
          return videoProperties(result.probe);
        })
        : await options.media.executeAnalysisSource({
          kind: "extractAudioRange", operation: "extract_published_audio_range", video: source.artifact,
          start_sample: input.start_ms * samplesPerMs, end_sample: input.end_ms * samplesPerMs,
        }, bytes, signal, admit).then(result => audioLevels(result, input));
      signal.throwIfAborted();
      await options.quality.assertCurrentAnalysisSource(source, signal);
      await admit();
      return outputSchema.parse({ ...input, work: source.proof.work, ...payload });
    },
  };
}

function same(left: unknown, right: unknown): boolean {
  return canonicalCreationValue(left) === canonicalCreationValue(right);
}

function videoProperties(probe: NormalizedProbe) {
  const video = probe.streams.find(stream => stream.codec_type === "video");
  const audio = probe.streams.find(stream => stream.codec_type === "audio");
  if (!video) throw Error("creation_media_inspection_video_stream_missing");
  const { codec_type: _videoType, ...primaryVideo } = video;
  return {
    duration_ms: Math.round(probe.format.duration * 1_000),
    format_name: probe.format.format_name,
    video: primaryVideo,
    audio: audio ? { codec_name: audio.codec_name, channels: audio.channels, sample_rate: audio.sample_rate } : null,
  };
}

function audioLevels(result: MediaExecutionResult, input: Extract<z.infer<typeof inputSchema>, { mode: "audio-levels" }>) {
  const startSample = input.start_ms * samplesPerMs;
  const endSample = input.end_ms * samplesPerMs;
  const expectedSamples = endSample - startSample;
  if (result.kind !== "extracted-audio-range" || result.source_digest !== input.artifact.digest ||
      result.start_sample !== startSample || result.end_sample !== endSample ||
      result.sample_rate !== sampleRate || result.bytes.byteLength > expectedSamples * 2 + 4_096) {
    throw Error("creation_media_inspection_audio_invalid");
  }
  const { pcm, samples, sample_rate } = inspectDialogueWav(result.bytes);
  if (sample_rate !== sampleRate || samples !== expectedSamples) throw Error("creation_media_inspection_audio_invalid");

  return measureReviewAudio(pcm);
}

/** The supplied PCM is a decoded 48 kHz mono interval. Silence means exact zero only. */
export function measureReviewAudio(pcm: Int16Array) {
  const samples = pcm.length;
  if (!samples) throw Error("creation_media_inspection_empty_interval");
  let peak = 0;
  let squareSum = 0;
  let silence = 0;
  let longestSilence = 0;
  for (const sample of pcm) {
    peak = Math.max(peak, Math.abs(sample));
    squareSum += sample * sample;
    silence = sample === 0 ? silence + 1 : 0;
    longestSilence = Math.max(longestSilence, silence);
  }
  const toDbfs = (value: number) => value === 0 ? null : 20 * Math.log10(value / 32_768);
  return {
    sample_rate: sampleRate,
    sample_count: samples,
    sample_peak_dbfs: toDbfs(peak),
    rms_dbfs: toDbfs(Math.sqrt(squareSum / samples)),
    longest_digital_silence_samples: longestSilence,
  };
}
