import { describe, expect, it } from "vitest";

import {
  DEFAULT_HISTORY_QUERY,
  RequestGeneration,
  commitHistoryQuery,
  nextFrameLimit,
} from "../src/renderer/src/features/history/history-controller.js";
import {
  formatHistoryDuration,
  formatHistoryTimestamp,
  formatHistoryValue,
  historyPipelineLabel,
  historyStatusLabel,
} from "../src/renderer/src/features/history/history-format.js";

describe("history query model", () => {
  it("freezes the stable default and resets pagination when filters change", () => {
    expect(DEFAULT_HISTORY_QUERY).toEqual({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    });
    expect(Object.isFrozen(DEFAULT_HISTORY_QUERY)).toBe(true);
    expect(commitHistoryQuery(DEFAULT_HISTORY_QUERY, { status: "failed" })).toEqual({
      ...DEFAULT_HISTORY_QUERY,
      page: 1,
      status: "failed",
    });
    expect(commitHistoryQuery({ ...DEFAULT_HISTORY_QUERY, page: 4 }, {
      search: "  launch  ",
    })).toEqual({
      ...DEFAULT_HISTORY_QUERY,
      page: 1,
      search: "launch",
    });
    expect(commitHistoryQuery({ ...DEFAULT_HISTORY_QUERY, page: 4 }, {
      page: 5,
    })).toEqual({ ...DEFAULT_HISTORY_QUERY, page: 5 });
  });

  it("removes empty optional filters and clamps search by Unicode code point", () => {
    const current = {
      ...DEFAULT_HISTORY_QUERY,
      pipeline_id: "standard",
      search: "old",
      status: "completed" as const,
    };
    const cleared = commitHistoryQuery(current, {
      pipeline_id: undefined,
      search: "   ",
      status: undefined,
    });
    expect(cleared).toEqual(DEFAULT_HISTORY_QUERY);
    expect(Object.isFrozen(cleared)).toBe(true);

    const clamped = commitHistoryQuery(DEFAULT_HISTORY_QUERY, {
      search: `  ${"😀".repeat(129)}  `,
    });
    expect([...clamped.search!]).toHaveLength(128);
    expect(clamped.search).toBe("😀".repeat(128));
  });

  it("accepts each supported deterministic sort and resets page size changes", () => {
    for (const sort of [
      "created_desc",
      "created_asc",
      "updated_desc",
      "updated_asc",
    ] as const) {
      expect(commitHistoryQuery(DEFAULT_HISTORY_QUERY, { sort }).sort).toBe(sort);
    }
    expect(commitHistoryQuery({ ...DEFAULT_HISTORY_QUERY, page: 8 }, {
      page_size: 50,
    })).toEqual({
      ...DEFAULT_HISTORY_QUERY,
      page_size: 50,
    });
  });
});

describe("history request generations", () => {
  it("invalidates stale responses and remains monotonic", () => {
    const requests = new RequestGeneration();
    const first = requests.begin();
    const second = requests.begin();
    expect(second).toBeGreaterThan(first);
    expect(requests.isCurrent(first)).toBe(false);
    expect(requests.isCurrent(second)).toBe(true);
    requests.invalidate();
    expect(requests.isCurrent(second)).toBe(false);
    expect(requests.begin()).toBeGreaterThan(second);
  });
});

describe("history frame limits", () => {
  it("reveals at most 24 additional frames within the total", () => {
    expect(nextFrameLimit(0, 0)).toBe(0);
    expect(nextFrameLimit(0, 100)).toBe(24);
    expect(nextFrameLimit(24, 100)).toBe(48);
    expect(nextFrameLimit(96, 100)).toBe(100);
    expect(nextFrameLimit(120, 100)).toBe(100);
    expect(() => nextFrameLimit(-1, 100)).toThrow(TypeError);
  });
});

describe("history display formatting", () => {
  it("formats timestamps in deterministic UTC", () => {
    expect(formatHistoryTimestamp("2026-08-04T12:34:56.789+02:00")).toBe(
      "2026-08-04 10:34:56 UTC",
    );
    expect(formatHistoryTimestamp(null)).toBe("Unavailable");
    expect(formatHistoryTimestamp("not-a-date")).toBe("Unavailable");
  });

  it("formats duration boundaries with compact bounded units", () => {
    expect(formatHistoryDuration(null)).toBe("Unavailable");
    expect(formatHistoryDuration(0)).toBe("0s");
    expect(formatHistoryDuration(59)).toBe("59s");
    expect(formatHistoryDuration(60)).toBe("1m");
    expect(formatHistoryDuration(65)).toBe("1m 5s");
    expect(formatHistoryDuration(3_599)).toBe("59m 59s");
    expect(formatHistoryDuration(3_600)).toBe("1h");
    expect(formatHistoryDuration(3_661)).toBe("1h 1m");
  });

  it("uses stable pipeline and status labels with a safe unknown fallback", () => {
    expect(historyPipelineLabel("standard")).toBe("Standard Video");
    expect(historyPipelineLabel("legacy-history")).toBe("Legacy Video");
    expect(historyPipelineLabel("custom.pipeline")).toBe("custom.pipeline");
    expect(historyPipelineLabel("../unsafe")).toBe("Unknown pipeline");
    expect([
      "pending",
      "running",
      "awaiting_review",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ].map((status) => historyStatusLabel(status as never))).toEqual([
      "Pending",
      "Running",
      "Awaiting review",
      "Completed",
      "Failed",
      "Cancelled",
      "Interrupted",
    ]);
  });

  it("sorts JSON keys recursively and truncates without splitting surrogate pairs", () => {
    expect(formatHistoryValue({ z: 1, a: "x" })).toBe('{"a":"x","z":1}');
    expect(formatHistoryValue({ z: { y: 1, a: 2 }, a: [2, 1] })).toBe(
      '{"a":[2,1],"z":{"a":2,"y":1}}',
    );
    const truncated = formatHistoryValue("😀".repeat(300));
    expect([...truncated]).toHaveLength(256);
    expect(truncated.endsWith("...")).toBe(true);
    expect(truncated).not.toMatch(/[\uD800-\uDFFF](?:\.|$)/u);
  });
});
