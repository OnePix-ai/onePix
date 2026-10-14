import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsEventStore, FsTaskStore } from "@onepix/persistence";
import { taskRunSchema, taskEventPayloadSchema } from "@onepix/domain";
import { describe, expect, it, vi } from "vitest";

import {
  readTaskEventTail,
  validateDesktopStores,
  createLongRunReport,
  createLongRunSchedule,
  RELEASE_HARDENING_LONG_RUN_PIPELINES,
  RELEASE_HARDENING_LONG_RUN_PROTOCOL,
  selectStableUtilityMetrics,
} from "../../scripts/quality/release-hardening/long-run.mjs";
import {
  discoverOwnedUtilityPid,
  readOwnedUtilityProcessMetrics,
} from "../../scripts/quality/release-hardening/process-metrics.mjs";

const candidate = "b".repeat(40);

function successfulObservations() {
  return createLongRunSchedule().measured.map((entry) => ({
    index: entry.index,
    lifecycle: entry.lifecycle,
    pipeline_id: entry.pipeline_id,
    restart_utility: entry.restart_utility,
    status: entry.lifecycle === "cancel" ? "cancelled" : "completed",
  }));
}

function reportInput() {
  return {
    baseline_metrics: { active_handles: 80, pid: 401, rss_bytes: 400 * 1024 * 1024 },
    candidate_sha: candidate,
    external_request_count: 0,
    final_metrics: { active_handles: 94, pid: 404, rss_bytes: 480 * 1024 * 1024 },
    orphan_process_count: 0,
    paid_operation_count: 0,
    runtime_target: "darwin-arm64",
    store_validation: {
      artifacts: true,
      checkpoints: true,
      events: true,
      history: true,
    },
    tasks: successfulObservations(),
  };
}

describe("ReleaseHardening long-run policy", () => {
  it("validates current task stores and diagnostics without reading damaged old tasks", async () => {
    const home = await mkdtemp(join(tmpdir(), "onepix-long-run-layout-"));
    try {
      const root = join(home, ".onepix");
      const currentTasks = join(root, "runtime-v1", "data", "tasks");
      const oldTask = join(root, "data", "tasks", "task_current_store");
      await mkdir(oldTask, { recursive: true });
      await writeFile(join(oldTask, "run.json"), "broken old run");
      await writeFile(join(oldTask, "events.ndjson"), "broken old events");
      const taskId = "task_current_store";
      const taskStore = new FsTaskStore(currentTasks);
      await taskStore.saveRun(taskRunSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "cancelled", created_at: "2026-10-13T00:00:00Z", updated_at: "2026-10-13T00:00:00Z" }));
      const eventStore = new FsEventStore(currentTasks);
      for (let sequence = 0; sequence < 2; sequence += 1) {
        await eventStore.append(taskId, taskEventPayloadSchema.parse({ kind: "pipeline", event: { pipeline_id: "standard", pipeline_version: "1.0.0", schema_version: 1, sequence, timestamp: "2026-10-13T00:00:00Z", type: "pipeline.started" } }));
      }
      let calls = 0;
      const page = { evaluate: async () => calls++ === 0
        ? { items: [], page_size: 100, stats: { total: 0 }, total: 0, total_pages: 0 }
        : { summary: { task_id: taskId, status: "cancelled" } } };
      await expect(validateDesktopStores(root, [taskId], page)).resolves.toEqual({ artifacts: true, checkpoints: true, events: true, history: true });
      await expect(readTaskEventTail(root, taskId)).resolves.toBe("pipeline.started>pipeline.started");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("defines five warmups, thirty serial tasks, ten cancellation/resume exercises, and three restarts", () => {
    expect(RELEASE_HARDENING_LONG_RUN_PROTOCOL).toEqual({
      cancel_cycles: 10,
      measured_tasks: 30,
      resume_cycles: 10,
      utility_restart_cycles: 3,
      warmup_tasks: 5,
    });
    expect(RELEASE_HARDENING_LONG_RUN_PIPELINES).toEqual([
      "standard",
      "asset-based",
      "digital-human",
      "image-to-video",
      "action-transfer",
    ]);

    const schedule = createLongRunSchedule();
    expect(schedule.warmups).toHaveLength(5);
    expect(schedule.measured).toHaveLength(30);
    expect(new Set(schedule.measured.map(({ pipeline_id }) => pipeline_id)))
      .toEqual(new Set(RELEASE_HARDENING_LONG_RUN_PIPELINES));
    expect(schedule.measured.filter(({ lifecycle }) => lifecycle === "cancel"))
      .toHaveLength(10);
    expect(schedule.measured.filter(({ lifecycle }) => lifecycle === "resume"))
      .toHaveLength(10);
    expect(schedule.measured.filter(({ restart_utility }) => restart_utility))
      .toHaveLength(3);
  });

  it("gates handles, absolute and relative RSS growth, stores, safety counters, and cleanup", () => {
    const report = createLongRunReport(reportInput());
    expect(report.metrics).toMatchObject({
      active_handle_delta: 14,
      active_handle_limit: 16,
      rss_growth_bytes: 80 * 1024 * 1024,
      rss_growth_fraction: 0.2,
      rss_growth_limit_bytes: 128 * 1024 * 1024,
      rss_growth_limit_fraction: 0.25,
    });
    expect(report.status).toBe("PASS");

    for (const final_metrics of [
      { active_handles: 97, pid: 404, rss_bytes: 480 * 1024 * 1024 },
      { active_handles: 94, pid: 404, rss_bytes: 529 * 1024 * 1024 },
      { active_handles: 94, pid: 404, rss_bytes: 505 * 1024 * 1024 },
    ]) {
      expect(() => createLongRunReport({ ...reportInput(), final_metrics }))
        .toThrow(/handle|rss/iu);
    }

    expect(() => createLongRunReport({
      ...reportInput(),
      store_validation: { ...reportInput().store_validation, checkpoints: false },
    })).toThrow(/store/iu);
    expect(() => createLongRunReport({ ...reportInput(), external_request_count: 1 }))
      .toThrow(/network/iu);
    expect(() => createLongRunReport({ ...reportInput(), paid_operation_count: 1 }))
      .toThrow(/paid/iu);
    expect(() => createLongRunReport({ ...reportInput(), orphan_process_count: 1 }))
      .toThrow(/orphan/iu);
  });

  it("uses a same-process median window instead of a single RSS outlier", () => {
    expect(selectStableUtilityMetrics([
      { active_handles: 45, pid: 401, rss_bytes: 300 * 1024 * 1024 },
      { active_handles: 46, pid: 401, rss_bytes: 302 * 1024 * 1024 },
      { active_handles: 90, pid: 401, rss_bytes: 700 * 1024 * 1024 },
      { active_handles: 44, pid: 401, rss_bytes: 301 * 1024 * 1024 },
      { active_handles: 47, pid: 401, rss_bytes: 303 * 1024 * 1024 },
    ], "baseline")).toEqual({
      active_handles: 46,
      pid: 401,
      rss_bytes: 302 * 1024 * 1024,
    });
    expect(() => selectStableUtilityMetrics([
      { active_handles: 45, pid: 401, rss_bytes: 300 * 1024 * 1024 },
      { active_handles: 45, pid: 401, rss_bytes: 301 * 1024 * 1024 },
      { active_handles: 45, pid: 402, rss_bytes: 302 * 1024 * 1024 },
      { active_handles: 45, pid: 401, rss_bytes: 303 * 1024 * 1024 },
      { active_handles: 45, pid: 401, rss_bytes: 304 * 1024 * 1024 },
    ], "final")).toThrow(/same Utility process/iu);
  });

  it("rejects missing, reordered, unexpected, or failed task observations", () => {
    const input = reportInput();
    expect(() => createLongRunReport({ ...input, tasks: input.tasks.slice(1) }))
      .toThrow(/thirty/iu);
    expect(() => createLongRunReport({ ...input, tasks: [...input.tasks].reverse() }))
      .toThrow(/schedule/iu);
    expect(() => createLongRunReport({
      ...input,
      tasks: input.tasks.map((task, index) => index === 8
        ? { ...task, status: "failed" }
        : task),
    })).toThrow(/unexpected task failure/iu);
  });

  it("discovers one owned Utility descendant and reads macOS metrics with ps and lsof", async () => {
    const run = vi.fn(async (command: string, args: readonly string[]) => {
      if (command === "/bin/ps" && args.includes("-axo")) {
        return {
          stderr: "",
          stdout: [
            "100 1 /Applications/onePix",
            "101 100 /Applications/onePix --type=renderer",
            "102 100 /Applications/onePix --type=utility --utility-sub-type=node.mojom.NodeService",
          ].join("\n"),
        };
      }
      if (command === "/bin/ps") return { stderr: "", stdout: "524288\n" };
      if (command === "/usr/sbin/lsof") {
        return { stderr: "", stdout: "COMMAND PID FD\nonePix 102 cwd\nonePix 102 txt\n" };
      }
      throw new Error(`Unexpected command ${command}`);
    });

    await expect(discoverOwnedUtilityPid({ parentPid: 100, platform: "darwin", run }))
      .resolves.toBe(102);
    await expect(readOwnedUtilityProcessMetrics({ pid: 102, platform: "darwin", run }))
      .resolves.toEqual({
        active_handles: 2,
        pid: 102,
        rss_bytes: 524_288 * 1024,
      });
    expect(run.mock.calls.map(([command]) => command)).toEqual([
      "/bin/ps",
      "/bin/ps",
      "/usr/sbin/lsof",
    ]);
  });

  it("uses Get-Process for Windows metrics and rejects ambiguous ownership", async () => {
    const run = vi.fn(async (_command: string, args: readonly string[]) => {
      const source = args.at(-1) ?? "";
      if (source.includes("Get-CimInstance")) {
        return {
          stderr: "",
          stdout: JSON.stringify([
            { CommandLine: "onePix.exe", ParentProcessId: 1, ProcessId: 200 },
            {
              CommandLine: "onePix.exe --type=utility --utility-sub-type=node.mojom.NodeService",
              ParentProcessId: 200,
              ProcessId: 201,
            },
          ]),
        };
      }
      return {
        stderr: "",
        stdout: JSON.stringify({ HandleCount: 42, Id: 201, WorkingSet64: 268435456 }),
      };
    });

    await expect(discoverOwnedUtilityPid({ parentPid: 200, platform: "win32", run }))
      .resolves.toBe(201);
    await expect(readOwnedUtilityProcessMetrics({ pid: 201, platform: "win32", run }))
      .resolves.toEqual({ active_handles: 42, pid: 201, rss_bytes: 268_435_456 });
    expect(run.mock.calls.at(-1)?.[1].at(-1)).toContain("Get-Process");

    const ambiguous = vi.fn(async () => ({
      stderr: "",
      stdout: "201 200 app --type=utility\n202 200 app --type=utility\n",
    }));
    await expect(discoverOwnedUtilityPid({
      parentPid: 200,
      platform: "darwin",
      run: ambiguous,
    })).rejects.toThrow(/exactly one owned Utility/iu);
  });
});
