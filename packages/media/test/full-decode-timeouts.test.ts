import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resourceRefSchema } from "@onepix/domain";
import { FsArtifactStore } from "@onepix/persistence";
import { executeTimedExtraction } from "../src/node/timed-extraction.js";
import { TaskMediaWorkspace } from "../src/node/workspace.js";
import type { MediaProcessRunner } from "../src/node/probe-adapter.js";

it.each(["count", "clock", "scene"])("finishes an admitted two-minute source when the %s decode needs 90 seconds", async slowStage => {
  const root = await mkdtemp(join(tmpdir(), "onepix-full-decode-budget-"));
  try {
    const taskId = "task_01k00000000000000000000000";
    const context = { taskId, correlationId: "correlation_01k00000000000000000000000", signal: new AbortController().signal };
    const workspace = await TaskMediaWorkspace.create(root, taskId);
    const runner: MediaProcessRunner = { async run(request) {
      request.signal.throwIfAborted();
      const stage = request.argv.includes("-count_frames") ? "count" : request.argv.includes("-show_frames") ? "clock" : "scene";
      if (request.timeoutMs <= (stage === slowStage ? 90_000 : 1_000)) return {
        ok: false, diagnostic: { code: "MEDIA_TIMEOUT", detail: "Media process timed out", correlation_id: context.correlationId, retryable: false, stage: "media" },
      };
      const stdout = stage === "count" ? JSON.stringify({
        format: { duration: "120", format_name: "mov,mp4" },
        streams: [{ index: 0, codec_type: "video", codec_name: "h264", width: 160, height: 90, pix_fmt: "yuv420p", r_frame_rate: "30/1", time_base: "1/30", start_pts: 0, duration_ts: 3600, nb_read_frames: "3600" }],
      }) : stage === "clock" ? Array.from({ length: 3600 }, (_, i) => `best_effort_timestamp=${i}|duration=1`).join("\n") : "";
      return { ok: true, exitCode: 0, stdout, stderr: stage === "scene" ? "config in time_base: 1/30" : "" };
    } };
    const video = resourceRefSchema.parse({ schema_version: 1, task_id: taskId, id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) });
    const result = await executeTimedExtraction({ kind: "detectSceneCuts", operation: "detect_native_cut_candidates", video, threshold: 0.1, max_candidates: 12 }, {
      workspace, runner, context, snapshot: async () => ({ path: join(root, "source.mp4"), bytes: new Uint8Array([1, 2, 3]) }),
    }, new FsArtifactStore(join(root, "artifacts"), { now: () => new Date() }));
    expect(result).toMatchObject({ kind: "scene-cut-candidates", decoded_frames: 3600, coverage: "full-decoded-clock", candidates: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});
