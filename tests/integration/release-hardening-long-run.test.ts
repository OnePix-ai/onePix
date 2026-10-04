import { describe, expect, it } from "vitest";

import {
  createLongRunSchedule,
  runLongRunProtocol,
} from "../../scripts/quality/release-hardening/long-run.mjs";

const candidate = "c".repeat(40);

describe("ReleaseHardening long-run integration", () => {
  it("executes the complete schedule serially before validating stores and cleanup", async () => {
    const lifecycle: string[] = [];
    let active = 0;
    let maximumActive = 0;
    const schedule = createLongRunSchedule();

    const report = await runLongRunProtocol({
      candidateSha: candidate,
      cleanup: async () => {
        lifecycle.push("cleanup");
        return { orphan_process_count: 0 };
      },
      inspectSafety: async () => ({
        external_request_count: 0,
        paid_operation_count: 0,
      }),
      measure: async (phase: "baseline" | "final") => ({
        active_handles: phase === "baseline" ? 40 : 50,
        pid: phase === "baseline" ? 900 : 903,
        rss_bytes: phase === "baseline" ? 300 * 1024 * 1024 : 340 * 1024 * 1024,
      }),
      restartUtility: async (entry: { index: number }) => {
        lifecycle.push(`restart:${entry.index}`);
      },
      runTask: async (entry, controls) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        lifecycle.push(`task:${entry.phase}:${entry.index}:${entry.pipeline_id}:${entry.lifecycle}`);
        if (entry.restart_utility) await controls.restartUtility();
        await Promise.resolve();
        active -= 1;
        return entry.phase === "warmup"
          ? undefined
          : {
              index: entry.index,
              lifecycle: entry.lifecycle,
              pipeline_id: entry.pipeline_id,
              restart_utility: entry.restart_utility,
              status: entry.lifecycle === "cancel" ? "cancelled" : "completed",
            };
      },
      runtimeTarget: "darwin-arm64" as const,
      validateStores: async () => {
        lifecycle.push("stores");
        return { artifacts: true, checkpoints: true, events: true, history: true };
      },
    });

    expect(maximumActive).toBe(1);
    expect(lifecycle.filter((value) => value.startsWith("task:warmup")))
      .toHaveLength(schedule.warmups.length);
    expect(lifecycle.filter((value) => value.startsWith("task:measured")))
      .toHaveLength(schedule.measured.length);
    expect(lifecycle.filter((value) => value.startsWith("restart:"))).toHaveLength(3);
    expect(lifecycle.slice(-2)).toEqual(["stores", "cleanup"]);
    expect(report.status).toBe("PASS");
    expect(report.tasks).toHaveLength(30);
  });

  it("does not produce passing evidence when execution, stores, or cleanup fail", async () => {
    const base = {
      candidateSha: candidate,
      cleanup: async () => ({ orphan_process_count: 0 }),
      inspectSafety: async () => ({ external_request_count: 0, paid_operation_count: 0 }),
      measure: async () => ({ active_handles: 10, pid: 10, rss_bytes: 100_000_000 }),
      restartUtility: async () => undefined,
      runtimeTarget: "darwin-arm64" as const,
      validateStores: async () => ({
        artifacts: true,
        checkpoints: true,
        events: true,
        history: true,
      } as const),
    };
    await expect(runLongRunProtocol({
      ...base,
      runTask: async (entry, controls) => {
        if (entry.phase === "measured" && entry.index === 4) throw new Error("fixture failed");
        if (entry.restart_utility) await controls.restartUtility();
        return entry.phase === "warmup" ? undefined : {
          index: entry.index,
          lifecycle: entry.lifecycle,
          pipeline_id: entry.pipeline_id,
          restart_utility: entry.restart_utility,
          status: entry.lifecycle === "cancel" ? "cancelled" : "completed",
        };
      },
    })).rejects.toThrow(/measured task 4 action-transfer complete failed/iu);
    await expect(runLongRunProtocol({
      ...base,
      cleanup: async () => ({ orphan_process_count: 1 }),
      runTask: async (entry, controls) => {
        if (entry.restart_utility) await controls.restartUtility();
        return entry.phase === "warmup" ? undefined : {
            index: entry.index,
            lifecycle: entry.lifecycle,
            pipeline_id: entry.pipeline_id,
            restart_utility: entry.restart_utility,
            status: entry.lifecycle === "cancel" ? "cancelled" : "completed",
          };
      },
    })).rejects.toThrow(/orphan/iu);
  });
});
