import { describe, expect, it } from "vitest";

import {
  evaluateLongRunBudget,
  evaluatePackageSizeBudget,
  evaluatePairedPerformanceBudget,
  evaluateStartupBudget,
  percentile,
  releasePackageSizeBudgets,
} from "../src/budgets.js";

describe("release budgets", () => {
  it("uses binary MiB ceilings and rejects one byte over budget", () => {
    expect(releasePackageSizeBudgets.app_asar).toBe(8 * 1024 * 1024);
    expect(releasePackageSizeBudgets.native_fs_guard).toBe(16 * 1024 * 1024);
    expect(evaluatePackageSizeBudget("native_fs_guard", 16 * 1024 * 1024).pass).toBe(true);
    expect(evaluatePackageSizeBudget("native_fs_guard", 16 * 1024 * 1024 + 1).pass).toBe(false);
    expect(evaluatePackageSizeBudget("app_asar", 8 * 1024 * 1024).pass).toBe(true);
    expect(evaluatePackageSizeBudget("app_asar", 8 * 1024 * 1024 + 1).pass).toBe(false);
    expect(evaluatePackageSizeBudget("installed_app", 600 * 1024 * 1024).pass).toBe(true);
    expect(evaluatePackageSizeBudget("dmg", 400 * 1024 * 1024 + 1).pass).toBe(false);
  });

  it("computes nearest-rank percentiles without discarding slow samples", () => {
    expect(percentile([5, 1, 4, 2, 100, 3], 0.95)).toBe(100);
    expect(percentile(Array.from({ length: 30 }, (_, index) => index + 1), 0.95))
      .toBe(29);
    expect(() => percentile([], 0.95)).toThrow();
    expect(() => percentile([1, Number.NaN], 0.95)).toThrow();
  });

  it("gates paired p95 ratios at their inclusive ceilings", () => {
    expect(evaluatePairedPerformanceBudget({
      baseline_ms: Array.from({ length: 30 }, () => 100),
      candidate_ms: Array.from({ length: 30 }, () => 115),
      max_ratio: 1.15,
    })).toMatchObject({ pass: true, ratio: 1.15 });
    expect(evaluatePairedPerformanceBudget({
      baseline_ms: Array.from({ length: 30 }, () => 100),
      candidate_ms: Array.from({ length: 30 }, () => 116),
      max_ratio: 1.15,
    }).pass).toBe(false);
  });

  it("requires ten cold and warm startup samples under both budgets", () => {
    expect(evaluateStartupBudget({
      cold_ms: [10_000, 11_000, 12_000, 13_000, 14_000, 14_100, 14_200, 14_300, 14_400, 15_000],
      warm_ms: Array.from({ length: 10 }, () => 9_000),
    }).pass).toBe(true);
    expect(evaluateStartupBudget({
      cold_ms: Array.from({ length: 10 }, () => 15_001),
      warm_ms: Array.from({ length: 10 }, () => 9_000),
    }).pass).toBe(false);
    expect(() => evaluateStartupBudget({
      cold_ms: [1],
      warm_ms: Array.from({ length: 10 }, () => 1),
    })).toThrow();
  });

  it("requires both absolute and relative long-run resource bounds", () => {
    expect(evaluateLongRunBudget({
      active_handles_after: 26,
      active_handles_baseline: 10,
      rss_after_bytes: 600 * 1024 * 1024,
      rss_baseline_bytes: 500 * 1024 * 1024,
      unexpected_failures: 0,
      orphan_processes: 0,
    }).pass).toBe(true);
    expect(evaluateLongRunBudget({
      active_handles_after: 27,
      active_handles_baseline: 10,
      rss_after_bytes: 500 * 1024 * 1024,
      rss_baseline_bytes: 500 * 1024 * 1024,
      unexpected_failures: 0,
      orphan_processes: 0,
    }).pass).toBe(false);
    expect(evaluateLongRunBudget({
      active_handles_after: 10,
      active_handles_baseline: 10,
      rss_after_bytes: 230 * 1024 * 1024,
      rss_baseline_bytes: 100 * 1024 * 1024,
      unexpected_failures: 0,
      orphan_processes: 0,
    }).pass).toBe(false);
  });
});
