import { expect, it } from "vitest";
import { resourceRefSchema } from "@onepix/domain";
import type { MediaJob } from "@onepix/media";
import { PNG } from "pngjs";
import { context, digest, harness, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { executeTimedExtraction } from "../../../../packages/media/src/node/timed-extraction.js";
import {
  planTransitionSamples,
  planVideoFrameRange,
  verifyTransitionObservations,
} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-video-transitions.js";

const fps = { numerator: 30, denominator: 1 };
// Two cuts from the Chibi review record, expressed in its 30 fps output clock.
const clips = [
  { shot_id: "opening", start_frame: 0, duration_frames: 168 },
  { shot_id: "reaction", start_frame: 168, duration_frames: 1752 },
  { shot_id: "ending", start_frame: 1920, duration_frames: 330 },
];

it("samples the exact last and first timeline frames at the requested cuts", () => {
  const plan = planTransitionSamples(clips, fps, [168, 1920], 4);
  expect(plan.frames).toEqual([167, 168, 1919, 1920]);
  expect(plan.timestamps_ms).toEqual([5567, 5600, 63967, 64000]);
  expect(plan.pairs).toEqual([
    { cut_frame: 168, left_shot_id: "opening", right_shot_id: "reaction", left_sample: 0, right_sample: 1 },
    { cut_frame: 1920, left_shot_id: "reaction", right_shot_id: "ending", left_sample: 2, right_sample: 3 },
  ]);
  expect(planTransitionSamples(clips, { numerator: 30000, denominator: 1001 }, [168], 2).timestamps_ms).toEqual([5573, 5606]);
});

it("rejects non-cuts, gaps and windows beyond the authorized frame budget", () => {
  expect(() => planTransitionSamples(clips, fps, [169], 4)).toThrow("analysis_transition_boundary_unavailable");
  expect(() => planTransitionSamples([clips[0]!, { ...clips[1]!, start_frame: 169 }], fps, [169], 2))
    .toThrow("analysis_transition_boundary_unavailable");
  expect(() => planTransitionSamples(clips, fps, [168, 1920], 3)).toThrow("analysis_transition_budget_exceeded");
});

it("rejects either cut around a shot with no frames in the delivery cadence", () => {
  const brief = [
    { shot_id: "opening", start_frame: 0, duration_frames: 1 },
    { shot_id: "flash", start_frame: 1, duration_frames: 1 },
    { shot_id: "ending", start_frame: 2, duration_frames: 10 },
  ];
  const authored = { numerator: 4, denominator: 1 };
  const delivered = { numerator: 1, denominator: 1 };
  for (const cut of [1, 2]) {
    expect(() => planTransitionSamples(brief, authored, [cut], 2, delivered))
      .toThrow("analysis_transition_delivery_pair_unavailable");
  }
});

it("keeps findings tied to host-owned exact cuts and rejects invented or missing evidence", () => {
  const { pairs } = planTransitionSamples(clips, fps, [1920], 2);
  const finding = { cut_frame: 1920, status: "concern" as const, explanation: "The hand holding the cup changes across the cut." };
  expect(verifyTransitionObservations(pairs, [finding])).toEqual([{ ...pairs[0], ...finding }]);
  expect(() => verifyTransitionObservations(pairs, [{ ...finding, cut_frame: 1919 }])).toThrow("analysis_transition_observation_mismatch");
  expect(() => verifyTransitionObservations(pairs, [])).toThrow("analysis_transition_observation_mismatch");
});

it("samples only the asked-for half-open range around the Chibi dialogue gap", () => {
  expect(planVideoFrameRange({ start_frame: 1410, end_frame: 1470 }, fps, 2250, 3)).toEqual({
    frames: [1410, 1439, 1469], timestamps_ms: [47000, 47967, 48967], pairs: [],
  });
  expect(() => planVideoFrameRange({ start_frame: 2249, end_frame: 2251 }, fps, 2250, 3))
    .toThrow("analysis_video_frame_range_unavailable");
});

it("decodes the actual adjacent frames past two minutes on a published composition clock", async () => {
  const h = await harness();
  try {
    const fixture = await h.run([
      "-f", "lavfi", "-i", "color=c=red:s=64x48:r=4:d=122",
      "-f", "lavfi", "-i", "color=c=blue:s=64x48:r=4:d=1",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
      "-map", "[v]", "-c:v", "libx264",
    ], "mp4");
    const video = resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: digest(fixture.bytes) });
    h.values.set(video.digest, fixture.bytes);
    const outputs = ["b", "c"].map(key => ({ schema_version: 1 as const, task_id: taskId, id: `art_${key.repeat(26)}`, kind: "image" as const }));
    const job = { kind: "sampleFrames", operation: "sample_native_frames", video, timestamps_ms: [121750, 122000], outputs } satisfies MediaJob;
    await expect(h.executor.execute(job, context)).rejects.toThrow();
    let nativeDecodes = 0;
    const result = await executeTimedExtraction({ ...job, scope: "composition" }, {
      workspace: h.workspace, context, snapshot: async () => fixture,
      runner: { run: request => {
        if (request.executable === "ffmpeg") nativeDecodes++;
        return h.runner.run(request);
      } },
    }, {
      get: async () => undefined, list: async () => h.records,
      put: async request => {
        const record = { schema_version: 1 as const, task_id: request.task_id, path: request.path, kind: request.kind,
          sha256: digest(request.bytes), size: request.bytes.byteLength, created_at: "2026-11-23T00:00:00Z" };
        h.published.set(record.sha256, request.bytes);
        return record;
      },
    });
    expect(result).toMatchObject({ kind: "sampled-frames", source_digest: video.digest, frames: [{ frame_index: 487 }, { frame_index: 488 }] });
    if (result.kind !== "sampled-frames") throw Error("Expected samples");
    const first = PNG.sync.read(Buffer.from(h.published.get(result.frames[0]!.artifact.digest)!));
    const second = PNG.sync.read(Buffer.from(h.published.get(result.frames[1]!.artifact.digest)!));
    expect(first.data[0]).toBeGreaterThan(first.data[2]!);
    expect(second.data[2]).toBeGreaterThan(second.data[0]!);
    expect(nativeDecodes).toBe(1);
  } finally {
    await h.workspace.cleanup();
  }
}, 30_000);
