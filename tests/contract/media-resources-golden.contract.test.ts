import { describe, expect, test } from "vitest";

import {
  canonicalVideo,
  mediaJobSchema,
  normalizeProbe,
  planBgm,
  planConcat,
  planSegment,
  type MediaJob,
} from "@onepix/media";

const digest = "e".repeat(64);
const task_id = "task_01j00000000000000000000000";
const other_task_id = "task_01j00000000000000000000001";
const artifact = {
  digest,
  id: "art_01j00000000000000000000000",
  kind: "video" as const,
  schema_version: 1 as const,
  task_id,
};
const audioArtifact = {
  ...artifact,
  id: "art_01j00000000000000000000002",
  kind: "audio" as const,
};
const resource = {
  digest,
  id: "res_01j00000000000000000000000",
  schema_version: 1 as const,
  task_id,
};
const output = {
  id: "art_01j00000000000000000000009",
  kind: "video" as const,
  schema_version: 1 as const,
  task_id,
};
const probe = {
  format: { duration: 1, format_name: "mp4" },
  streams: [
    { channels: 1, codec_name: "aac", codec_type: "audio" as const, sample_rate: 48_000 },
    {
      codec_name: "h264",
      codec_type: "video" as const,
      height: 360,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 640,
    },
  ],
};

function planKeys(value: unknown): readonly string[] {
  if (Array.isArray(value)) {
    return value.flatMap(planKeys);
  }
  if (value === null || typeof value !== "object") {
    return [];
  }
  return Object.entries(value).flatMap(([key, nested]) => [key, ...planKeys(nested)]);
}

function allVariants(): readonly MediaJob[] {
  return [
    mediaJobSchema.parse({
      kind: "probe",
      media: resource,
      operation: "collect_stable_probe",
    }),
    planSegment({ duration: 1, output, speech: audioArtifact }),
    planConcat({ output, segments: [{ artifact, probe }] }),
    planBgm({
      mode: "none",
      musicVolume: 0,
      output,
      video: artifact,
      videoProbe: probe,
    }),
    mediaJobSchema.parse({
      kind: "download",
      operation: "retrieve_granted_resource",
      output: { ...output, kind: "audio" },
      resource,
    }),
  ];
}

describe("Media resources media public-plan boundary", () => {
  test("accepts all five closed MediaJob variants without executable details", () => {
    const variants = allVariants();

    expect(variants.map((plan) => plan.kind)).toEqual([
      "probe",
      "segment",
      "concat",
      "mixBgm",
      "download",
    ]);
    for (const plan of variants) {
      expect(mediaJobSchema.parse(plan)).toEqual(plan);
      expect(planKeys(plan)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/path|url|argv|command|shell/iu)]),
      );
      expect(() => mediaJobSchema.parse({ ...plan, command: "ffmpeg" })).toThrow();
      expect(() =>
        mediaJobSchema.parse({ ...plan, source_url: "https://example.invalid/video" }),
      ).toThrow();
    }
  });

  test("keeps the exact frozen canonical encoder policy", () => {
    expect(canonicalVideo).toEqual({
      audioCodec: "aac",
      audioRate: 48_000,
      container: "mp4",
      crf: 23,
      frameRate: 30,
      pixelFormat: "yuv420p",
      preset: "medium",
      videoCodec: "libx264",
    });
    expect(Object.isFrozen(canonicalVideo)).toBe(true);
  });

  test("returns deeply immutable, stable plans isolated from caller mutation", () => {
    const mutableResource = { ...resource };
    const first = planBgm({
      mode: "loop",
      music: mutableResource,
      musicVolume: 0.2,
      output,
      video: artifact,
      videoProbe: { ...probe, format: { ...probe.format, duration: 2 } },
    });
    mutableResource.task_id = other_task_id;
    const second = planBgm({
      mode: "loop",
      music: resource,
      musicVolume: 0.2,
      output,
      video: artifact,
      videoProbe: { ...probe, format: { ...probe.format, duration: 2 } },
    });

    expect(first).toEqual(second);
    expect(first.music?.task_id).toBe(task_id);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.video)).toBe(true);
    expect(Object.isFrozen(first.output)).toBe(true);
    expect(Object.isFrozen(first.music)).toBe(true);
  });

  test("rejects cross-task ownership, wrong artifact roles, and schema bypasses", () => {
    const crossTaskResource = { ...resource, task_id: other_task_id };
    const wrongVideo = { ...artifact, kind: "audio" as const };

    expect(() =>
      mediaJobSchema.parse({
        kind: "segment",
        operation: "encode_segment",
        audio_channels: 1,
        duration_ms: 1_000,
        output,
        speech: crossTaskResource,
        video: canonicalVideo,
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        kind: "concat",
        operation: "copy_canonical_segment",
        audio_channels: 1,
        duration_ms: 1_000,
        output,
        segments: [{ artifact: wrongVideo, probe }],
        video: canonicalVideo,
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        kind: "mixBgm",
        music_volume: 0,
        operation: "preserve_video_audio",
        audio_channels: 1,
        output,
        timeline_ms: 1_000,
        video: { ...artifact, task_id: other_task_id },
        video_probe: probe,
        verification: "reprobe_video_and_match",
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        kind: "download",
        operation: "retrieve_granted_resource",
        output: { ...output, kind: "audio" },
        resource: crossTaskResource,
      }),
    ).toThrow();
  });

  test("rejects operation tokens and policy fields that disagree with their evidence", () => {
    const concat = planConcat({ output, segments: [{ artifact, probe }] });
    const secondArtifact = {
      ...artifact,
      id: "art_01j00000000000000000000003",
    };

    expect(() =>
      mediaJobSchema.parse({
        ...concat,
        segments: [...concat.segments, { artifact: secondArtifact, probe }],
      }),
    ).toThrow();
    expect(() => mediaJobSchema.parse({ ...concat, duration_ms: 999 })).toThrow();
    expect(() => mediaJobSchema.parse({ ...concat, audio_channels: 2 })).toThrow();
    expect(() =>
      mediaJobSchema.parse({ ...concat, verification: "trust_supplied_probe" }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({ ...concat, operation: "normalize_and_concat" }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        ...concat,
        segments: [
          {
            artifact,
            probe: {
              ...probe,
              streams: probe.streams.map((stream) =>
                stream.codec_type === "audio"
                  ? { ...stream, sample_rate: 44_100 }
                  : stream,
              ),
            },
          },
        ],
      }),
    ).toThrow();

    const segment = planSegment({ duration: 1, output, speech: audioArtifact });
    expect(() => mediaJobSchema.parse({ ...segment, audio_channels: 2 })).toThrow();

    const mix = planBgm({
      mode: "loop",
      music: resource,
      musicVolume: 0.2,
      output,
      video: artifact,
      videoProbe: probe,
    });
    expect(() => mediaJobSchema.parse({ ...mix, audio_channels: 1 })).toThrow();
    expect(() => mediaJobSchema.parse({ ...mix, timeline_ms: 2_000 })).toThrow();
    expect(() =>
      mediaJobSchema.parse({ ...mix, verification: "trust_supplied_probe" }),
    ).toThrow();
  });

  test("normalization returns a stable immutable projection with no machine metadata", () => {
    const normalized = normalizeProbe({
      format: {
        duration: "1.0004",
        filename: "/machine/private.mp4",
        format_name: "mp4",
      },
      streams: [
        {
          channels: "1",
          codec_name: "aac",
          codec_type: "audio",
          index: 1,
          sample_rate: "48000",
          tags: { encoder: "machine" },
        },
        {
          codec_name: "h264",
          codec_type: "video",
          height: "360",
          index: 0,
          pix_fmt: "yuv420p",
          r_frame_rate: "30/1",
          width: "640",
        },
      ],
    });

    expect(normalized.format.duration).toBe(1);
    expect(planKeys(normalized)).not.toEqual(
      expect.arrayContaining(["filename", "tags", "encoder", "index"]),
    );
    expect(Object.isFrozen(normalized)).toBe(true);
  });
});
