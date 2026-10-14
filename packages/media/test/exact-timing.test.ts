import { describe, expect, it } from "vitest";
import * as domain from "@onepix/domain";

import { exactMediaTimingSchema, exactSourceRangeFits } from "../src/contracts/exact-timing.js";

const timing = {
  schema_version: 1,
  stream_index: 0,
  time_base: { numerator: 1, denominator: 30_000 },
  duration_ticks: "30030",
} as const;
const fps = { numerator: 30_000, denominator: 1001 };

describe("exact source timing", () => {
  it("shares the domain timing contract with media without an application dependency cycle", () => {
    expect(domain).toHaveProperty("exactMediaTimingSchema", exactMediaTimingSchema);
    expect(domain).toHaveProperty("exactSourceRangeFits", exactSourceRangeFits);
  });

  it("accepts an exact rational boundary and rejects a source one tick too short", () => {
    const range = { source_in_frame: 29, duration_frames: 1, fps };
    expect(exactSourceRangeFits(timing, range)).toBe(true);
    expect(exactSourceRangeFits({ ...timing, duration_ticks: "30029" }, range)).toBe(false);
    expect(exactSourceRangeFits(timing, { ...range, source_in_frame: 30 })).toBe(false);
    expect(exactSourceRangeFits(timing, {
      ...range, fps: { numerator: 60_000, denominator: 2002 },
    })).toBe(true);
  });

  it("compares tick products without floating-point rounding", () => {
    const large = {
      ...timing,
      time_base: { numerator: 1, denominator: 2 },
      duration_ticks: "18014398509481981",
    };
    const range = {
      source_in_frame: Number.MAX_SAFE_INTEGER - 1,
      duration_frames: 1,
      fps: { numerator: 1, denominator: 1 },
    };
    expect(exactSourceRangeFits(large, range)).toBe(false);
    expect(exactSourceRangeFits({ ...large, duration_ticks: "18014398509481982" }, range)).toBe(true);
  });

  it("keeps decoded count independent of unavailable duration", () => {
    const count = exactMediaTimingSchema.parse({ schema_version: 1, stream_index: 0, decoded_frames: "30" });
    expect(exactSourceRangeFits(count, { source_in_frame: 0, duration_frames: 1, fps })).toBe(false);
    expect(exactSourceRangeFits({ ...timing, start_ticks: "-1024" }, {
      source_in_frame: 0, duration_frames: 30, fps,
    })).toBe(true);
  });

  it.each([
    { source_in_frame: -1, duration_frames: 1, fps },
    { source_in_frame: 0, duration_frames: 0, fps },
    { source_in_frame: 0.5, duration_frames: 1, fps },
    { source_in_frame: Number.MAX_SAFE_INTEGER, duration_frames: 1, fps },
    { source_in_frame: 0, duration_frames: 1, fps: { numerator: 121, denominator: 1 } },
    { source_in_frame: 0, duration_frames: 1, fps: { numerator: 30, denominator: 0 } },
  ])("rejects an invalid work frame range", (range) => {
    expect(() => exactSourceRangeFits(timing, range)).toThrow();
  });

  it.each([
    { duration_ticks: "0" },
    { duration_ticks: "-1" },
    { duration_ticks: "030030" },
    { duration_ticks: "9223372036854775808" },
    { start_ticks: "-9223372036854775809" },
    { decoded_frames: "1e3" },
    { time_base: undefined },
    { time_base: { numerator: 1, denominator: 0 } },
    { time_base: { numerator: 1, denominator: Number.MAX_SAFE_INTEGER + 1 } },
    { stream_index: -1 },
    { path: "/private/internal-source.mp4" },
  ])("rejects malformed or unrelated exact evidence", (change) => {
    expect(exactMediaTimingSchema.safeParse({ ...timing, ...change }).success).toBe(false);
  });
});
