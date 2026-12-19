import { z } from "zod";

import { artifactRefSchema, resourceRefSchema, taskIdSchema } from "@onepix/domain";

import { normalizedProbeSchema, type NormalizedProbe } from "./probe.js";
import { matchesFrameRate } from "./frame-rate.js";
import { compositionJobFields, compositionLimits } from "./composition.js";

const mediaRefSchema = z.union([artifactRefSchema, resourceRefSchema]);
const audioArtifactRefSchema = artifactRefSchema.refine((ref) => ref.kind === "audio", {
  message: "Artifact must contain audio",
  path: ["kind"],
});
const videoArtifactRefSchema = artifactRefSchema.refine((ref) => ref.kind === "video", {
  message: "Artifact must contain video",
  path: ["kind"],
});
const visualArtifactRefSchema = artifactRefSchema.refine(
  (ref) => ref.kind === "image" || ref.kind === "video",
  {
    message: "Artifact must contain image or video media",
    path: ["kind"],
  },
);
const audioMediaRefSchema = z.union([audioArtifactRefSchema, resourceRefSchema]);
const visualMediaRefSchema = z.union([visualArtifactRefSchema, resourceRefSchema]);
const positiveMillisecondsSchema = z.number().int().positive();
const mediaDimensionSchema = z.number().int().positive().max(4_096);
const maxMediaPixels = 4_000_000;

export const intendedArtifactSchema = z
  .object({
    id: z.string().regex(/^art_[a-z0-9]{26}$/u),
    kind: z.enum(["audio", "image", "video"]),
    schema_version: z.literal(1),
    task_id: taskIdSchema,
  })
  .strict();

const videoIntendedArtifactSchema = intendedArtifactSchema.refine((output) => output.kind === "video", {
  message: "Output must be a video artifact",
  path: ["kind"],
});
const audioIntendedArtifactSchema = intendedArtifactSchema.refine((output) => output.kind === "audio", {
  message: "Output must be an audio artifact",
  path: ["kind"],
});
const imageIntendedArtifactSchema = intendedArtifactSchema.refine((output) => output.kind === "image", {
  message: "Output must be an image artifact",
  path: ["kind"],
});

export const canonicalVideo = Object.freeze({
  audioCodec: "aac",
  audioRate: 48_000,
  container: "mp4",
  crf: 23,
  frameRate: 30,
  pixelFormat: "yuv420p",
  preset: "medium",
  videoCodec: "libx264",
} as const);

export const canonicalDurationToleranceMs = 200;
export const canonicalNarrationAudioDurationToleranceMs = 250;

export const canonicalNarrationAudio = Object.freeze({
  audioCodec: "libmp3lame",
  bitrateKbps: 128,
  channels: 1,
  container: "mp3",
  sampleRate: 48_000,
} as const);

export const canonicalNarrationAudioSchema = z.object({
  audioCodec: z.literal(canonicalNarrationAudio.audioCodec),
  bitrateKbps: z.literal(canonicalNarrationAudio.bitrateKbps),
  channels: z.literal(canonicalNarrationAudio.channels),
  container: z.literal(canonicalNarrationAudio.container),
  sampleRate: z.literal(canonicalNarrationAudio.sampleRate),
}).strict();

export function isCanonicalNarrationAudioProbe(
  probe: NormalizedProbe,
  expectation: { readonly duration_ms?: number } = {},
): boolean {
  if (
    probe.format.duration <= 0 ||
    probe.streams.length !== 1 ||
    (
      expectation.duration_ms !== undefined &&
      (
        !Number.isSafeInteger(expectation.duration_ms) ||
        expectation.duration_ms <= 0 ||
        Math.abs(probe.format.duration * 1_000 - expectation.duration_ms) >
          canonicalNarrationAudioDurationToleranceMs
      )
    )
  ) {
    return false;
  }
  const audio = probe.streams[0];
  return (
    probe.format.format_name.split(",").includes(canonicalNarrationAudio.container) &&
    audio?.codec_type === "audio" &&
    audio.codec_name === "mp3" &&
    audio.sample_rate === canonicalNarrationAudio.sampleRate &&
    audio.channels === canonicalNarrationAudio.channels
  );
}

export function deriveAudioConcatDuration(
  inputs: readonly { readonly probe: NormalizedProbe }[],
): number {
  return inputs.reduce(
    (total, input) => total + Math.round(input.probe.format.duration * 1_000),
    0,
  );
}

export const canonicalVideoSchema = z
  .object({
    audioCodec: z.literal(canonicalVideo.audioCodec),
    audioRate: z.literal(canonicalVideo.audioRate),
    container: z.literal(canonicalVideo.container),
    crf: z.literal(canonicalVideo.crf),
    frameRate: z.number().min(1).max(120),
    pixelFormat: z.literal(canonicalVideo.pixelFormat),
    preset: z.literal(canonicalVideo.preset),
    videoCodec: z.literal(canonicalVideo.videoCodec),
  })
  .strict();

export function isCanonicalVideoProbe(
  probe: NormalizedProbe,
  expectation: {
    readonly audio_channels?: 1 | 2;
    readonly duration_ms?: number;
    readonly height?: number;
    readonly frame_rate?: number;
    readonly width?: number;
  } = {},
): boolean {
  if (
    probe.format.duration <= 0 ||
    probe.streams.length !== 2 ||
    (
      expectation.duration_ms !== undefined &&
      (
        !Number.isSafeInteger(expectation.duration_ms) ||
        expectation.duration_ms <= 0 ||
        Math.abs(probe.format.duration * 1_000 - expectation.duration_ms) >
          canonicalDurationToleranceMs
      )
    )
  ) {
    return false;
  }
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  return (
    probe.format.format_name.split(",").includes(canonicalVideo.container) &&
    video?.codec_name === "h264" &&
    video.pixel_format === canonicalVideo.pixelFormat &&
    matchesFrameRate(video.r_frame_rate, expectation.frame_rate ?? canonicalVideo.frameRate) &&
    audio?.codec_name === canonicalVideo.audioCodec &&
    audio.sample_rate === canonicalVideo.audioRate &&
    video !== undefined &&
    (expectation.height === undefined || video.height === expectation.height) &&
    (expectation.width === undefined || video.width === expectation.width) &&
    (
      expectation.audio_channels === undefined
        ? audio.channels === 1 || audio.channels === 2
        : audio.channels === expectation.audio_channels
    )
  );
}

export function deriveConcatPolicy(
  segments: readonly { readonly probe: NormalizedProbe }[],
  frameRate: number = canonicalVideo.frameRate,
): {
  readonly audio_channels: 1 | 2;
  readonly duration_ms: number;
  readonly height: number;
  readonly operation: "copy_canonical_segment" | "normalize_and_concat";
  readonly width: number;
} {
  const duration_ms = segments.reduce(
    (total, segment) => total + Math.round(segment.probe.format.duration * 1_000),
    0,
  );
  const audio_channels = segments.some((segment) =>
    segment.probe.streams.some((stream) => stream.codec_type === "audio" && stream.channels > 1),
  )
    ? 2
    : 1;
  const operation =
    segments.length === 1 && isCanonicalVideoProbe(segments[0]!.probe, { frame_rate: frameRate })
      ? "copy_canonical_segment"
      : "normalize_and_concat";
  const firstVideo = segments[0]?.probe.streams.find(
    (stream) => stream.codec_type === "video",
  );
  return {
    audio_channels,
    duration_ms,
    height: firstVideo?.height ?? 0,
    operation,
    width: firstVideo?.width ?? 0,
  };
}

const probeJobSchema = z
  .object({
    kind: z.literal("probe"),
    inspection: z.enum(["composition", "provider-output"]).optional(),
    media: mediaRefSchema,
    operation: z.literal("collect_stable_probe"),
  })
  .strict()
  .refine(job => job.inspection !== "provider-output" || ("kind" in job.media && job.media.kind === "video"),
    "Provider output inspection requires a published video artifact");

const extractFrameJobSchema = z.object({
  kind: z.literal("extractFrame"),
  operation: z.literal("extract_final_frame"),
  output: imageIntendedArtifactSchema,
  video: videoArtifactRefSchema,
}).strict().superRefine((job, context) => {
  if (job.video.task_id !== job.output.task_id) {
    context.addIssue({
      code: "custom",
      message: "Frame extraction input must be owned by the output task",
      path: ["video", "task_id"],
    });
  }
});

const segmentJobSchema = z
  .object({
    audio_channels: z.literal(1),
    duration_ms: positiveMillisecondsSchema,
    height: mediaDimensionSchema,
    kind: z.literal("segment"),
    operation: z.literal("encode_segment"),
    output: videoIntendedArtifactSchema,
    speech: audioMediaRefSchema.optional(),
    video: canonicalVideoSchema,
    visual: visualMediaRefSchema.optional(),
    width: mediaDimensionSchema,
  })
  .strict()
  .superRefine((job, context) => {
    if (job.height * job.width > maxMediaPixels) {
      context.addIssue({ code: "custom", message: "Segment canvas is too large" });
    }
    for (const field of ["speech", "visual"] as const) {
      const ref = job[field];
      if (ref !== undefined && ref.task_id !== job.output.task_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Segment input must be owned by the output task",
          path: [field, "task_id"],
        });
      }
    }
  });

const concatMemberSchema = z
  .object({
    artifact: videoArtifactRefSchema,
    probe: normalizedProbeSchema,
  })
  .strict();

const audioConcatMemberSchema = z.object({
  artifact: audioArtifactRefSchema,
  probe: normalizedProbeSchema,
}).strict().superRefine((value, context) => {
  if (
    value.probe.format.duration <= 0 ||
    !value.probe.streams.some((stream) => stream.codec_type === "audio")
  ) {
    context.addIssue({ code: "custom", message: "Audio concat input requires positive audio probe evidence" });
  }
});

const concatAudioJobSchema = z.object({
  audio: canonicalNarrationAudioSchema,
  duration_ms: positiveMillisecondsSchema,
  inputs: z.array(audioConcatMemberSchema).min(2).max(5),
  kind: z.literal("concatAudio"),
  operation: z.literal("normalize_and_concat"),
  output: audioIntendedArtifactSchema,
  verification: z.literal("reprobe_audio_inputs_and_match"),
}).strict().superRefine((job, context) => {
  if (job.duration_ms !== deriveAudioConcatDuration(job.inputs)) {
    context.addIssue({ code: "custom", message: "Audio concat duration must match probe evidence", path: ["duration_ms"] });
  }
  for (const [index, input] of job.inputs.entries()) {
    if (input.artifact.task_id !== job.output.task_id) {
      context.addIssue({ code: "custom", message: "Audio concat input must be owned by the output task", path: ["inputs", index, "artifact", "task_id"] });
    }
  }
});

const concatJobSchema = z
  .object({
    audio_channels: z.union([z.literal(1), z.literal(2)]),
    duration_ms: positiveMillisecondsSchema,
    height: mediaDimensionSchema,
    kind: z.literal("concat"),
    operation: z.enum(["copy_canonical_segment", "normalize_and_concat"]),
    output: videoIntendedArtifactSchema,
    segments: z.array(concatMemberSchema).min(1),
    verification: z.literal("reprobe_segments_and_match"),
    video: canonicalVideoSchema,
    width: mediaDimensionSchema,
  })
  .strict()
  .superRefine((job, context) => {
    const expected = deriveConcatPolicy(job.segments, job.video.frameRate);
    for (const field of ["audio_channels", "duration_ms", "height", "operation", "width"] as const) {
      if (job[field] !== expected[field]) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Concat ${field} must agree with normalized probe evidence`,
          path: [field],
        });
      }
    }
    if (job.height * job.width > maxMediaPixels) {
      context.addIssue({ code: "custom", message: "Concat canvas is too large" });
    }
    for (const [index, segment] of job.segments.entries()) {
      const video = segment.probe.streams.find((stream) => stream.codec_type === "video");
      if (video?.height !== job.height || video.width !== job.width) {
        context.addIssue({
          code: "custom",
          message: "Concat segments must share one canvas",
          path: ["segments", index, "probe"],
        });
      }
    }
    for (const [index, segment] of job.segments.entries()) {
      if (segment.artifact.task_id !== job.output.task_id) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Concat input must be owned by the output task",
          path: ["segments", index, "artifact", "task_id"],
        });
      }
    }
  });

const mixBgmJobSchema = z
  .object({
    audio_channels: z.union([z.literal(1), z.literal(2)]),
    kind: z.literal("mixBgm"),
    music: audioMediaRefSchema.optional(),
    music_volume: z.number().finite().min(0).max(1),
    operation: z.enum(["preserve_video_audio", "mix_once_apad_trim", "mix_loop_trim"]),
    output: videoIntendedArtifactSchema,
    timeline_ms: positiveMillisecondsSchema,
    video: videoArtifactRefSchema,
    video_probe: normalizedProbeSchema,
    verification: z.literal("reprobe_video_and_match"),
  })
  .strict()
  .superRefine((job, context) => {
    const needsMusic = job.operation !== "preserve_video_audio";
    const expectedTimeline = Math.round(job.video_probe.format.duration * 1_000);
    const expectedInputChannels = job.video_probe.streams.some(
      (stream) => stream.codec_type === "audio" && stream.channels > 1,
    )
      ? 2
      : 1;
    if (needsMusic !== (job.music !== undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "BGM operation and music reference must agree",
        path: ["music"],
      });
    }
    if (job.timeline_ms !== expectedTimeline) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "BGM timeline must agree with the verified video duration",
        path: ["timeline_ms"],
      });
    }
    const expectedChannels = needsMusic ? 2 : expectedInputChannels;
    if (job.audio_channels !== expectedChannels) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "BGM channel policy must agree with the video evidence and operation",
        path: ["audio_channels"],
      });
    }
    if (job.video.task_id !== job.output.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "BGM video must be owned by the output task",
        path: ["video", "task_id"],
      });
    }
    if (job.music !== undefined && job.music.task_id !== job.output.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "BGM music must be owned by the output task",
        path: ["music", "task_id"],
      });
    }
  });

const downloadJobSchema = z
  .object({
    kind: z.literal("download"),
    operation: z.literal("retrieve_granted_resource"),
    output: intendedArtifactSchema,
    resource: resourceRefSchema,
  })
  .strict()
  .superRefine((job, context) => {
    if (job.resource.task_id !== job.output.task_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Download resource must be owned by the output task",
        path: ["resource", "task_id"],
      });
    }
  });

const compositionThumbnailJobSchema = z.object({
  kind: z.literal("compositionThumbnail"), operation: z.literal("extract_verified_frame"),
  video: videoArtifactRefSchema, parent_frames: z.number().int().positive().max(compositionLimits.maxFrames),
  frame: z.number().int().nonnegative().max(compositionLimits.maxFrames - 1), width: mediaDimensionSchema, height: mediaDimensionSchema,
  fit: z.enum(["contain", "cover"]), output: imageIntendedArtifactSchema,
}).strict().superRefine((job, context) => {
  if (job.frame >= job.parent_frames || job.video.task_id !== job.output.task_id || job.width * job.height > 1920 * 1920)
    context.addIssue({ code: "custom", message: "Thumbnail frame, task or pixel budget is invalid" });
});

export const mediaJobSchema = z.discriminatedUnion("kind", [
  z.object({ ...compositionJobFields, output: videoIntendedArtifactSchema }).strict(),
  probeJobSchema,
  z.object({kind:z.literal("imagePreview"),operation:z.literal("decode_bounded_image"),image:mediaRefSchema,output:imageIntendedArtifactSchema}).strict().refine(value=>value.image.task_id===value.output.task_id,"Image preview task mismatch"),
  z.object({kind:z.literal("sampleFrames"),operation:z.literal("sample_native_frames"),video:mediaRefSchema,scope:z.literal("composition").optional(),timestamps_ms:z.array(z.number().int().nonnegative().max(compositionLimits.maxDurationSeconds*1000)).min(1).max(12),outputs:z.array(imageIntendedArtifactSchema).min(1).max(12)}).strict().superRefine((value,ctx)=>{if(value.timestamps_ms.length!==value.outputs.length||new Set(value.outputs.map(output=>output.id)).size!==value.outputs.length||value.outputs.some(output=>output.task_id!==value.video.task_id)||value.timestamps_ms.some((ms,index,all)=>(index>0&&ms<=all[index-1]!)||(!value.scope&&ms>120000)))ctx.addIssue({code:"custom",message:"Invalid frame sampling request"});}),
  z.object({kind:z.literal("detectSceneCuts"),operation:z.literal("detect_native_cut_candidates"),video:mediaRefSchema,threshold:z.number().finite().min(0).max(1),max_candidates:z.number().int().positive().max(12)}).strict(),
  z.object({
    kind: z.literal("extractAudioRange"), operation: z.literal("extract_published_audio_range"), video: mediaRefSchema,
    start_sample: z.number().int().nonnegative(), end_sample: z.number().int().positive().max(compositionLimits.maxDurationSeconds * 48000),
  }).strict().refine(({start_sample,end_sample})=>end_sample>start_sample&&end_sample-start_sample<=30*48000,"Invalid published audio interval"),
  compositionThumbnailJobSchema,
  extractFrameJobSchema,
  segmentJobSchema,
  concatAudioJobSchema,
  concatJobSchema,
  mixBgmJobSchema,
  downloadJobSchema,
]);

export type IntendedArtifact = z.infer<typeof intendedArtifactSchema>;
export type CanonicalVideo = z.infer<typeof canonicalVideoSchema>;
export type CanonicalNarrationAudio = z.infer<typeof canonicalNarrationAudioSchema>;
export type MediaJob = z.infer<typeof mediaJobSchema>;
