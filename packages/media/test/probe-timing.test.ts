import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FfmpegProbeAdapter } from "../src/node/probe-adapter.js";
import { MediaProcessSupervisor, type MediaProcessRunRequest } from "../src/node/process-supervisor.js";
import { FfmpegRuntimeResolver } from "../src/node/runtime-resolver.js";
import { TaskMediaWorkspace } from "../src/node/workspace.js";

const context = {
  correlationId: "correlation_01k00000000000000000000000",
  cwd: "/owned/task",
  signal: new AbortController().signal,
};
function video(index = 0, extra: Record<string, unknown> = {}) {
  return {
    index, codec_type: "video", codec_name: "h264", width: 160, height: 90,
    pix_fmt: "yuv420p", r_frame_rate: "30000/1001", duration: "1.001000",
    time_base: "1/30000", start_pts: 0, duration_ts: 30030,
    nb_frames: "999", nb_read_frames: "30", ...extra,
  };
}
function fixture(streams: Record<string, unknown>[] = [video()]) {
  const run = vi.fn(async (_request: MediaProcessRunRequest) => ({
    ok: true as const, exitCode: 0 as const, stderr: "",
    stdout: JSON.stringify({ format: { duration: "1.001000", format_name: "mov,mp4" }, streams }),
  }));
  return { run, adapter: new FfmpegProbeAdapter({ run }) };
}

describe("exact FFprobe evidence", () => {
  it("allows a full decoded frame count beyond metadata latency without extending ordinary probes", async () => {
    const adapter = new FfmpegProbeAdapter({ run: async request => {
      // A bounded video decode takes 90s; reading only its metadata takes 20s.
      const elapsed = request.argv.includes("-count_frames") ? 90_000 : 20_000;
      if (request.timeoutMs <= elapsed) return { ok: false, diagnostic: {
        code: "MEDIA_TIMEOUT", correlation_id: request.correlationId,
        detail: "Media process timed out", retryable: false, stage: "media",
      } };
      return { ok: true, exitCode: 0, stderr: "", stdout: JSON.stringify({
        format: { duration: "120", format_name: "mov,mp4" },
        streams: [video(0, { duration: "120", duration_ts: 3_600_000, nb_read_frames: "3600" })],
      }) };
    } });
    const counted = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(counted.timing.videoExact?.decoded_frames).toBe("3600");
    await expect(adapter.inspect("/owned/input.mp4", context)).rejects.toMatchObject({ diagnostic: { code: "MEDIA_TIMEOUT" } });
  });

  it("retains ticks and only acknowledges counts requested by this inspection", async () => {
    const { adapter, run } = fixture();
    const normal = await adapter.inspect("/owned/input.mp4", context);
    expect(normal.timing.videoExact).toEqual({
      schema_version: 1, stream_index: 0,
      time_base: { numerator: 1, denominator: 30000 }, start_ticks: "0", duration_ticks: "30030",
    });
    expect(run.mock.calls[0]?.[0].argv).not.toContain("-count_frames");
    const counted = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(counted.timing.videoExact?.decoded_frames).toBe("30");
    expect(counted.probe).toEqual(normal.probe);
    expect(run.mock.calls[1]?.[0].argv).toContain("-count_frames");
    expect(Object.isFrozen(counted.timing.videoExact)).toBe(true);
    expect(Object.isFrozen(counted.timing.videoExact?.time_base)).toBe(true);
  });

  it("uses the lowest-index stream without borrowing timing from another stream", async () => {
    const audio = (index: number, extra: Record<string, unknown> = {}) => ({
      index, codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000",
      duration: "1.001000", time_base: "1/48000", start_pts: 0, duration_ts: 48048,
      nb_read_frames: "48", ...extra,
    });
    const { adapter } = fixture([audio(5), video(0), audio(2, {
      duration_ts: "N/A", time_base: "N/A", nb_read_frames: "N/A",
    })]);
    const result = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(result.timing.audioExact).toBeUndefined();
    expect(result.timing.videoExact?.decoded_frames).toBe("30");
  });

  it.each([
    { duration_ts: -1 },
    { duration_ts: Number.MAX_SAFE_INTEGER + 1 },
    { duration_ts: "9223372036854775808" },
    { duration_ts: "N/A" },
    { time_base: "1/0" },
    { time_base: "N/A" },
  ])("does not turn unavailable duration into precise evidence", async (extra) => {
    const { adapter } = fixture([video(0, extra)]);
    const result = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(result.timing.videoExact?.duration_ticks).toBeUndefined();
    expect(result.timing.videoExact?.decoded_frames).toBe("30");
    expect(result.probe.format.duration).toBe(1.001);
  });

  it("retains exact integer strings beyond safe numeric precision and negative start ticks", async () => {
    const { adapter } = fixture([video(0, { duration_ts: "9007199254740993", start_pts: "-1024" })]);
    const result = await adapter.inspect("/owned/input.mp4", context);
    expect(result.timing.videoExact).toMatchObject({ duration_ticks: "9007199254740993", start_ticks: "-1024" });
  });

  it("does not substitute container frame metadata for a decoded count", async () => {
    const { adapter } = fixture([video(0, { nb_read_frames: "N/A" })]);
    const result = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(result.timing.videoExact?.decoded_frames).toBeUndefined();
    expect(result.timing.videoExact?.duration_ticks).toBe("30030");
  });

  it("retains audio timing independently from the visual stream", async () => {
    const { adapter } = fixture([video(1), {
      index: 0, codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000",
      time_base: "1/48000", start_pts: -1024, duration_ts: 48048, nb_read_frames: "48",
    }]);
    const result = await adapter.inspect("/owned/input.mp4", { ...context, countFrames: true });
    expect(result.timing.audioExact).toEqual({
      schema_version: 1, stream_index: 0, time_base: { numerator: 1, denominator: 48000 },
      start_ticks: "-1024", duration_ticks: "48048", decoded_frames: "48",
    });
    expect(result.timing.videoExact?.stream_index).toBe(1);
  });

  it("excludes attached cover pictures from both composition streams and their exact timing", async () => {
    const cover = video(1, { codec_name: "mjpeg", disposition: { attached_pic: 1 }, nb_read_frames: "1" });
    const audio = { index: 0, codec_type: "audio", codec_name: "mp3", channels: 2, sample_rate: "48000",
      time_base: "1/48000", start_pts: 0, duration_ts: 48048, nb_read_frames: "42" };
    const { adapter, run } = fixture([audio, cover]);
    const composition = await adapter.inspect("/owned/track.mp3", { ...context, countFrames: true, excludeAttachedPictures: true });
    expect(composition.probe.streams.map(stream => stream.codec_type)).toEqual(["audio"]);
    expect(composition.timing.audioExact?.decoded_frames).toBe("42");
    expect(composition.timing.videoExact).toBeUndefined();
    expect(run.mock.calls[0]?.[0].argv.join(" ")).toContain("stream_disposition=attached_pic");

    const ordinary = await adapter.inspect("/owned/track.mp3", context);
    expect(ordinary.probe.streams.map(stream => stream.codec_type)).toEqual(["audio", "video"]);
    expect(run.mock.calls[1]?.[0].argv.join(" ")).not.toContain("stream_disposition=attached_pic");
  });

  it("keeps the real video stream identity when a cover has a lower index", async () => {
    const cover = video(0, { codec_name: "mjpeg", disposition: { attached_pic: 1 }, nb_read_frames: "1" });
    const { adapter } = fixture([cover, video(2)]);
    const result = await adapter.inspect("/owned/video.mp4", { ...context, countFrames: true, excludeAttachedPictures: true });
    expect(result.probe.streams).toMatchObject([{ codec_type: "video", codec_name: "h264" }]);
    expect(result.timing.videoExact).toMatchObject({ stream_index: 2, decoded_frames: "30" });
  });

  it("pins the counting request before awaiting the process", async () => {
    const { adapter } = fixture();
    const mutable = { ...context, countFrames: false };
    const pending = adapter.inspect("/owned/input.mp4", mutable);
    mutable.countFrames = true;
    expect((await pending).timing.videoExact?.decoded_frames).toBeUndefined();
  });

  it("matches the normalizer's accepted numeric-text stream index", async () => {
    const { adapter } = fixture([video(0, { index: "0" })]);
    const result = await adapter.inspect("/owned/input.mp4", context);
    expect(result.timing.videoExact?.stream_index).toBe(0);
    expect(result.timing.videoExact?.duration_ticks).toBe("30030");
  });

  it("propagates supervised cancellation without a timing success", async () => {
    const diagnostic = {
      code: "MEDIA_CANCELLED" as const, correlation_id: context.correlationId,
      detail: "Media process cancelled", retryable: false, stage: "media" as const,
    };
    const adapter = new FfmpegProbeAdapter({ run: async () => ({ ok: false, diagnostic }) });
    await expect(adapter.inspect("/owned/input.mp4", { ...context, countFrames: true })).rejects.toMatchObject({ diagnostic });
  });

  it.each([
    { detail: "Media process failed", expected: { code: "MEDIA_INPUT_INVALID", detail: "Media input probe is invalid" } },
    { detail: "Media process could not start", expected: { code: "MEDIA_PROCESS_FAILED", detail: "Media process could not start" } },
  ])("preserves the stable process-failure diagnostic contract: $detail", async ({ detail, expected }) => {
    const diagnostic = {
      code: "MEDIA_PROCESS_FAILED" as const, correlation_id: context.correlationId,
      detail, retryable: false, stage: "media" as const,
    };
    const run = vi.fn(async (_request: MediaProcessRunRequest) => ({ ok: false as const, diagnostic }));
    const adapter = new FfmpegProbeAdapter({ run });
    await expect(adapter.inspect("/owned/input.mp4", { ...context, countFrames: true })).rejects.toMatchObject({
      diagnostic: { ...expected, correlation_id: context.correlationId }, probeFailureKind: "process",
    });
    expect(run.mock.calls[0]?.[0].argv).toContain("-count_frames");
  });
});

const repositoryRoot = new URL("../../..", import.meta.url).pathname;
const cacheRoot = join(repositoryRoot, ".cache", "ffmpeg", `${process.platform}-${process.arch}`);
const suffix = process.platform === "win32" ? ".exe" : "";
const provisioned = await Promise.all([access(join(cacheRoot, `ffmpeg${suffix}`)), access(join(cacheRoot, `ffprobe${suffix}`))])
  .then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

it.runIf(provisioned)("measures a real silent 30-frame rational-rate file", async () => {
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot });
  const root = await mkdtemp(join(tmpdir(), "onepix-exact-timing-"));
  roots.push(root);
  const workspace = await TaskMediaWorkspace.create(root, "task_01k00000000000000000000000");
  const supervisor = new MediaProcessSupervisor({ runtime, workspaceRoot: workspace.root });
  const candidate = await workspace.createCandidate("mp4");
  const output = candidate.path;
  const result = await supervisor.run({
    argv: ["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i",
      "testsrc2=s=160x90:r=30000/1001", "-frames:v", "30", "-an", "-c:v", "libx264",
      "-pix_fmt", "yuv420p", "-y", output],
    executable: "ffmpeg", cwd: workspace.work, signal: context.signal,
    candidateRoot: candidate.root, candidatePaths: [candidate.path],
    correlationId: context.correlationId, timeoutMs: 15000, logBudgetBytes: 262144,
  });
  expect(result).toMatchObject({ ok: true });
  const inspected = await new FfmpegProbeAdapter(supervisor).inspect(output, { ...context, cwd: workspace.work, countFrames: true });
  expect(inspected.timing.videoExact?.decoded_frames).toBe("30");
  expect(inspected.timing.audioExact).toBeUndefined();
  expect(inspected.probe.streams).toEqual([expect.objectContaining({ width: 160, height: 90, r_frame_rate: "30000/1001" })]);
  const { exactSourceRangeFits } = await import("../src/contracts/exact-timing.js");
  expect(exactSourceRangeFits(inspected.timing.videoExact!, {
    source_in_frame: 0, duration_frames: 30, fps: { numerator: 30000, denominator: 1001 },
  })).toBe(true);
  expect(exactSourceRangeFits(inspected.timing.videoExact!, {
    source_in_frame: 0, duration_frames: 31, fps: { numerator: 30000, denominator: 1001 },
  })).toBe(false);
}, 30000);
