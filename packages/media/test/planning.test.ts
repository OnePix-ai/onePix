import { describe, expect, test } from "vitest";

import {
  canonicalVideo,
  isCanonicalVideoProbe,
  mediaJobSchema,
  mediaLimits,
  normalizedProbeSchema,
  normalizeProbe,
  planBgm,
  planConcat,
  planExtractFrame,
  planSegment,
  type NormalizedProbe,
} from "@onepix/media";

const digest = "d".repeat(64);
const task_id = "task_01j00000000000000000000000";
const other_task_id = "task_01j00000000000000000000001";

function resource(id = "res_01j00000000000000000000000", owner = task_id) {
  return { digest, id, schema_version: 1 as const, task_id: owner };
}

function artifact(
  id = "art_01j00000000000000000000000",
  kind: "audio" | "image" | "video" = "video",
  owner = task_id,
) {
  return { digest, id, kind, schema_version: 1 as const, task_id: owner };
}

function output(
  id = "art_01j00000000000000000000009",
  kind: "audio" | "image" | "video" = "video",
  owner = task_id,
) {
  return { id, kind, schema_version: 1 as const, task_id: owner };
}

const canonicalProbe: NormalizedProbe = {
  format: { duration: 1, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  streams: [
    { channels: 1, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
    {
      codec_name: "h264",
      codec_type: "video",
      height: 360,
      pixel_format: "yuv420p",
      r_frame_rate: "30/1",
      width: 640,
    },
  ],
};

describe("media-resources planning", () => {
  test.each([
    [1, 1.5, 2000],
    [24, 1.01, 1042],
    [30, 1.01, 1033],
    [30000 / 1001, 1, 1001],
  ])("aligns %s fps speech duration %s to complete video frames", (frameRate, duration, expected) => {
    expect(planSegment({ duration, frameRate, output: output() }).duration_ms).toBe(expected);
  });

  test.each([24, 25, 60, 120])("plans and verifies the requested %s fps", (frameRate) => {
    const segment = planSegment({ duration: 1, frameRate, output: output() });
    expect(segment.video.frameRate).toBe(frameRate);
    const probe = {
      ...canonicalProbe,
      streams: canonicalProbe.streams.map((stream) => stream.codec_type === "video"
        ? { ...stream, r_frame_rate: `${frameRate}/1` } : stream),
    };
    const concat = planConcat({ frameRate, output: output(),
      segments: [{ artifact: artifact(), probe }] });
    expect(concat.video.frameRate).toBe(frameRate);
    expect(concat.operation).toBe("copy_canonical_segment");
    expect(isCanonicalVideoProbe(probe, { frame_rate: frameRate })).toBe(true);
    expect(isCanonicalVideoProbe(canonicalProbe, { frame_rate: frameRate })).toBe(false);
  });

  test.each([0, -1, 121, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects unsupported requested frame rate %s", (frameRate) => {
      expect(() => planSegment({ duration: 1, frameRate, output: output() })).toThrow();
      expect(() => planConcat({ frameRate, output: output(),
        segments: [{ artifact: artifact(), probe: canonicalProbe }] })).toThrow();
    },
  );

  test("compares equivalent rational frame-rate evidence without accepting a different rate", () => {
    const probe = { ...canonicalProbe, streams: canonicalProbe.streams.map((stream) =>
      stream.codec_type === "video" ? { ...stream, r_frame_rate: "60000/2002" } : stream) };
    expect(isCanonicalVideoProbe(probe, { frame_rate: 30000 / 1001 })).toBe(true);
    expect(isCanonicalVideoProbe(probe, { frame_rate: 30 })).toBe(false);
  });

  test("plans a task-owned final-frame extraction with an image output", () => {
    expect(planExtractFrame({
      output: output(undefined, "image"),
      video: artifact(),
    })).toEqual({
      kind: "extractFrame",
      operation: "extract_final_frame",
      output: output(undefined, "image"),
      video: artifact(),
    });
    expect(() => planExtractFrame({
      output: output(undefined, "image"),
      video: artifact(undefined, "video", other_task_id),
    })).toThrow();
  });

  test("shares canonical positive MP4 and duration tolerance policy", () => {
    expect(isCanonicalVideoProbe(canonicalProbe, {
      audio_channels: 1,
      duration_ms: 1_000,
    })).toBe(true);
    expect(isCanonicalVideoProbe({
      ...canonicalProbe,
      format: { ...canonicalProbe.format, duration: 1.2 },
    }, {
      audio_channels: 1,
      duration_ms: 1_000,
    })).toBe(true);
    expect(isCanonicalVideoProbe({
      ...canonicalProbe,
      format: { ...canonicalProbe.format, duration: 1.201 },
    }, {
      audio_channels: 1,
      duration_ms: 1_000,
    })).toBe(false);
    expect(isCanonicalVideoProbe({
      ...canonicalProbe,
      format: { ...canonicalProbe.format, duration: 0 },
    }, {
      audio_channels: 1,
      duration_ms: 1,
    })).toBe(false);
  });

  test("allows image only for the generic intended download artifact", () => {
    expect(
      mediaJobSchema.parse({
        kind: "download",
        operation: "retrieve_granted_resource",
        output: output("art_01j00000000000000000000008", "image"),
        resource: resource(),
      }),
    ).toMatchObject({ output: { kind: "image" } });
    expect(() =>
      mediaJobSchema.parse({
        audio_channels: 1,
        duration_ms: 1_000,
        kind: "segment",
        operation: "encode_segment",
        output: output("art_01j00000000000000000000008", "image"),
        video: canonicalVideo,
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        audio_channels: 1,
        duration_ms: 1_000,
        kind: "concat",
        operation: "copy_canonical_segment",
        output: output("art_01j00000000000000000000008", "image"),
        segments: [{ artifact: artifact(), probe: canonicalProbe }],
        verification: "reprobe_segments_and_match",
        video: canonicalVideo,
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        audio_channels: 1,
        kind: "mixBgm",
        music_volume: 0,
        operation: "preserve_video_audio",
        output: output("art_01j00000000000000000000008", "image"),
        timeline_ms: 1_000,
        verification: "reprobe_video_and_match",
        video: artifact(),
        video_probe: canonicalProbe,
      }),
    ).toThrow();
  });

  test("normalizes stable probe fields in exact Python codec_type/index order", () => {
    const raw = {
      format: {
        duration: "1.23456",
        filename: "/private/input.mp4",
        format_name: "mov,mp4,m4a,3gp,3g2,mj2",
        tags: { creation_time: "2026-07-17T00:00:00Z", encoder: "machine" },
      },
      streams: [
        { channels: "2", codec_name: "aac", codec_type: "audio", index: 4, sample_rate: "48000" },
        { channels: 1, codec_name: "opus", codec_type: "audio", index: 2, sample_rate: "44100" },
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
    };

    const normalized = normalizeProbe(raw);
    raw.format.duration = "9";

    expect(normalized).toEqual({
      format: { duration: 1.235, format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
      streams: [
        { channels: 1, codec_name: "opus", codec_type: "audio", sample_rate: 44_100 },
        { channels: 2, codec_name: "aac", codec_type: "audio", sample_rate: 48_000 },
        {
          codec_name: "h264",
          codec_type: "video",
          height: 360,
          pixel_format: "yuv420p",
          r_frame_rate: "30/1",
          width: 640,
        },
      ],
    });
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.format)).toBe(true);
    expect(Object.isFrozen(normalized.streams)).toBe(true);
    expect(Object.isFrozen(normalized.streams[0])).toBe(true);
    expect(Object.keys(normalized.format)).not.toContain("filename");
  });

  test.each([
    null,
    {},
    { format: { duration: 1 }, streams: [] },
    { format: { format_name: "mp4" }, streams: [] },
    { format: { duration: "NaN", format_name: "mp4" }, streams: [] },
    { format: { duration: Number.POSITIVE_INFINITY, format_name: "mp4" }, streams: [] },
    { format: { duration: -1, format_name: "mp4" }, streams: [] },
    {
      format: { duration: 1, format_name: "mp4" },
      streams: [
        { channels: 1, codec_name: "aac", codec_type: "audio", index: 0, sample_rate: 48_000 },
        { channels: 1, codec_name: "opus", codec_type: "audio", index: 0, sample_rate: 48_000 },
      ],
    },
    {
      format: { duration: 1, format_name: "mp4" },
      streams: [{ codec_name: "h264", codec_type: "video", height: 1_921, index: 0, width: 1_920 }],
    },
  ])("rejects malformed or above-policy raw probe evidence", (raw) => {
    expect(() => normalizeProbe(raw)).toThrow();
  });

  test("enforces probe policy in the public normalized schema itself", () => {
    const video = canonicalProbe.streams[1]!;
    const audio = canonicalProbe.streams[0]!;
    expect(() =>
      normalizedProbeSchema.parse({
        ...canonicalProbe,
        format: { ...canonicalProbe.format, duration: 1.23456 },
      }),
    ).toThrow();
    expect(() =>
      normalizedProbeSchema.parse({
        ...canonicalProbe,
        streams: [video, audio],
      }),
    ).toThrow();
    expect(() =>
      normalizedProbeSchema.parse({
        ...canonicalProbe,
        streams: [{ ...video, height: 1_921, width: 1_920 }],
      }),
    ).toThrow();
    expect(() =>
      normalizedProbeSchema.parse({
        ...canonicalProbe,
        streams: [video, { ...video, codec_name: "hevc" }],
      }),
    ).toThrow();
    expect(mediaLimits.maxCanvasPixels).toBe(1_920 * 1_920);
  });

  test.each([
    ["1.2345", 1.234],
    ["1.2355", 1.236],
    ["1.2365", 1.236],
    ["0.0005", 0.001],
    ["0.0625", 0.062],
    ["0.3125", 0.312],
  ])("matches Python millisecond rounding for %s", (duration, expected) => {
    expect(
      normalizeProbe({
        format: { duration, format_name: "mp4" },
        streams: [],
      }).format.duration,
    ).toBe(expected);
  });

  test("copies only one exact canonical audio/video segment", () => {
    const plan = planConcat({
      output: output(),
      segments: [{ artifact: artifact(), probe: canonicalProbe }],
    });

    expect(plan).toMatchObject({
      audio_channels: 1,
      duration_ms: 1_000,
      kind: "concat",
      operation: "copy_canonical_segment",
      output: output(),
      verification: "reprobe_segments_and_match",
      video: canonicalVideo,
    });
    expect(Object.isFrozen(plan)).toBe(true);
  });

  test.each([
    [
      "a container without mp4",
      {
        ...canonicalProbe,
        format: {
          ...canonicalProbe.format,
          format_name: "matroska,webm",
        },
      },
    ],
    [
      "an audio codec other than AAC",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "audio"
            ? { ...stream, codec_name: "opus" }
            : stream,
        ),
      },
    ],
    [
      "an audio sample rate other than 48000",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "audio"
            ? { ...stream, sample_rate: 44_100 }
            : stream,
        ),
      },
    ],
    [
      "a video codec other than H.264",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "video"
            ? { ...stream, codec_name: "hevc" }
            : stream,
        ),
      },
    ],
    [
      "a pixel format other than yuv420p",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "video"
            ? { ...stream, pixel_format: "yuv444p" }
            : stream,
        ),
      },
    ],
    [
      "a frame rate other than 30/1",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "video"
            ? { ...stream, r_frame_rate: "24/1" }
            : stream,
        ),
      },
    ],
    [
      "an extra audio stream",
      {
        ...canonicalProbe,
        streams: [
          canonicalProbe.streams[0]!,
          { channels: 2, codec_name: "aac", codec_type: "audio" as const, sample_rate: 48_000 },
          canonicalProbe.streams[1]!,
        ],
      },
    ],
    [
      "six-channel audio",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.map((stream) =>
          stream.codec_type === "audio" ? { ...stream, channels: 6 } : stream,
        ),
      },
    ],
    [
      "a missing audio stream",
      {
        ...canonicalProbe,
        streams: canonicalProbe.streams.filter((stream) => stream.codec_type === "video"),
      },
    ],
  ])("normalizes a single segment with %s", (_label, probe) => {
    expect(
      planConcat({ output: output(), segments: [{ artifact: artifact(), probe }] }),
    ).toMatchObject({ operation: "normalize_and_concat" });
  });

  test("copies canonical stereo evidence while preserving mono plan correlation", () => {
    const stereoProbe: NormalizedProbe = {
      ...canonicalProbe,
      streams: canonicalProbe.streams.map((stream) =>
        stream.codec_type === "audio"
          ? { ...stream, channels: 2 }
          : stream,
      ),
    };

    expect(isCanonicalVideoProbe(stereoProbe)).toBe(true);
    expect(isCanonicalVideoProbe(stereoProbe, { audio_channels: 1 })).toBe(
      false,
    );
    expect(
      planConcat({
        output: output(),
        segments: [{ artifact: artifact(), probe: stereoProbe }],
      }),
    ).toMatchObject({
      audio_channels: 2,
      operation: "copy_canonical_segment",
    });
  });

  test("normalizes multi-segment concat and records final duration and stereo policy", () => {
    const plan = planConcat({
      output: output(),
      segments: [
        { artifact: artifact(), probe: canonicalProbe },
        {
          artifact: artifact("art_01j00000000000000000000001"),
          probe: {
            ...canonicalProbe,
            format: { ...canonicalProbe.format, duration: 2 },
            streams: canonicalProbe.streams.map((stream) =>
              stream.codec_type === "audio"
                ? { ...stream, channels: 6, sample_rate: 44_100 }
                : stream,
            ),
          },
        },
      ],
    });

    expect(plan).toMatchObject({
      audio_channels: 2,
      duration_ms: 3_000,
      kind: "concat",
      operation: "normalize_and_concat",
      video: canonicalVideo,
    });
  });

  test("keeps speech-only segments mono and isolates caller-owned inputs", () => {
    const speech = resource();
    const plan = planSegment({ duration: 1, output: output(), speech });
    speech.task_id = other_task_id;

    expect(plan).toMatchObject({
      audio_channels: 1,
      height: 360,
      kind: "segment",
      operation: "encode_segment",
      speech: { task_id },
      video: canonicalVideo,
      width: 640,
    });
    expect(Object.isFrozen(plan.speech)).toBe(true);
  });

  test("plans bounded portrait segments without changing the canonical codec policy", () => {
    expect(planSegment({
      duration: 1,
      height: 1_920,
      output: output(),
      width: 1_080,
    })).toMatchObject({
      height: 1_920,
      video: canonicalVideo,
      width: 1_080,
    });
    expect(() => planSegment({
      duration: 1,
      height: 20_000,
      output: output(),
      width: 20_000,
    })).toThrow();
  });

  test("builds exact none, truncate, and loop BGM operations at the video boundary", () => {
    const video = artifact();
    const monoVideoProbe = {
      ...canonicalProbe,
      format: { ...canonicalProbe.format, duration: 1.25 },
    };
    const stereoVideoProbe = {
      ...monoVideoProbe,
      streams: monoVideoProbe.streams.map((stream) =>
        stream.codec_type === "audio" ? { ...stream, channels: 2 } : stream,
      ),
    };
    expect(
      planBgm({
        mode: "none",
        musicVolume: 0,
        output: output(),
        video,
        videoProbe: stereoVideoProbe,
      }),
    ).toMatchObject({
      audio_channels: 2,
      kind: "mixBgm",
      music_volume: 0,
      operation: "preserve_video_audio",
      timeline_ms: 1_250,
      verification: "reprobe_video_and_match",
    });
    expect(
      planBgm({
        mode: "truncate",
        music: resource(),
        musicVolume: 0.375,
        output: output(),
        video,
        videoProbe: monoVideoProbe,
      }),
    ).toMatchObject({
      audio_channels: 2,
      kind: "mixBgm",
      music_volume: 0.375,
      operation: "mix_once_apad_trim",
      timeline_ms: 1_250,
    });
    expect(
      planBgm({
        mode: "loop",
        music: resource(),
        musicVolume: 1,
        output: output(),
        video,
        videoProbe: monoVideoProbe,
      }),
    ).toMatchObject({
      audio_channels: 2,
      kind: "mixBgm",
      music_volume: 1,
      operation: "mix_loop_trim",
      timeline_ms: 1_250,
    });
  });

  test("rejects BGM mode/music disagreement", () => {
    const video = artifact();
    expect(() =>
      planBgm({
        mode: "none",
        music: resource(),
        musicVolume: 0,
        output: output(),
        video,
        videoProbe: canonicalProbe,
      }),
    ).toThrow();
    expect(() =>
      planBgm({
        mode: "loop",
        musicVolume: 0.2,
        output: output(),
        video,
        videoProbe: canonicalProbe,
      }),
    ).toThrow();
  });

  test.each([-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects non-canonical BGM volume %s",
    (musicVolume) => {
      expect(() =>
        planBgm({
          mode: "loop",
          music: resource(),
          musicVolume,
          output: output(),
          video: artifact(),
          videoProbe: canonicalProbe,
        }),
      ).toThrow();
    },
  );

  test("rejects cross-task inputs and media artifact kinds by role", () => {
    expect(() =>
      planSegment({
        duration: 1,
        output: output(),
        speech: artifact(undefined, "audio", other_task_id),
      }),
    ).toThrow();
    expect(() =>
      planSegment({ duration: 1, output: output(), speech: artifact(undefined, "image") }),
    ).toThrow();
    expect(() =>
      planSegment({ duration: 1, output: output(), visual: artifact(undefined, "audio") }),
    ).toThrow();
    expect(() =>
      planConcat({
        output: output(),
        segments: [{ artifact: artifact(undefined, "video", other_task_id), probe: canonicalProbe }],
      }),
    ).toThrow();
    expect(() =>
      planConcat({
        output: output(),
        segments: [{ artifact: artifact(undefined, "audio"), probe: canonicalProbe }],
      }),
    ).toThrow();
    expect(() =>
      planBgm({
        mode: "loop",
        music: artifact(undefined, "image"),
        musicVolume: 0.2,
        output: output(),
        video: artifact(),
        videoProbe: canonicalProbe,
      }),
    ).toThrow();
    expect(() =>
      planBgm({
        mode: "none",
        musicVolume: 0,
        output: output(),
        video: artifact(undefined, "video", other_task_id),
        videoProbe: canonicalProbe,
      }),
    ).toThrow();
    expect(() =>
      mediaJobSchema.parse({
        kind: "download",
        operation: "retrieve_granted_resource",
        output: output(undefined, "audio"),
        resource: resource(undefined, other_task_id),
      }),
    ).toThrow();
  });
});
