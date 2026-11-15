import { describe, expect, it } from "vitest";
import type { RenderTextMeasurement } from "@onepix/media";
import { validateStyleTextMeasurement } from "../src/utility/media/style-text-validation.js";

// Three observed Range fragments describe two visual rows, including a trailing space.
const measured: RenderTextMeasurement = {
  field: "caption", content: "山河 · 一素",
  bounds: [
    { x: 22, y: 50, width: 232.3515625, height: 86.5 },
    { x: 254.3515625, y: 50, width: 16.3515625, height: 86.5 },
    { x: 22, y: 129.1953125, width: 144, height: 86.5 },
  ],
  box: { x: 22, y: 39, width: 316, height: 192 },
  font: { family: "onePixStyle0", size_px: 72, weight: "700", ready: true },
  visible: true, overflow: false,
};
const plane = {
  role: "caption" as const, content: measured.content, region: measured.box,
  safe_area: { x: 18, y: 32, width: 324, height: 550 }, max_lines: 2,
};

describe("actual style plane measurement acceptance", () => {
  it("counts observed visual rows rather than Range fragments and preserves fractional bounds", () => {
    const result = validateStyleTextMeasurement(plane, measured);
    expect(result.line_count).toBe(2);
    expect(result.bounds).toEqual(measured.bounds);
    expect(result.bounds).not.toBe(measured.bounds);
    expect(() => validateStyleTextMeasurement({ ...plane, max_lines: 1 }, measured)).toThrow(/line/i);
  });

  it("counts vertical character columns independently of glyph fragments within a column", () => {
    const intro = {
      ...measured, field: "character", content: "林雨\n夜班站务员",
      bounds: [
        { x: 212, y: 58, width: 22, height: 40 },
        { x: 212, y: 98, width: 22, height: 24 },
        { x: 180, y: 58, width: 22, height: 106 },
      ],
    };
    const layout = { ...plane, role: "character" as const, content: intro.content, writing_mode: "vertical" as const };
    expect(validateStyleTextMeasurement(layout, intro).line_count).toBe(2);
    expect(() => validateStyleTextMeasurement({ ...layout, max_lines: 1 }, intro)).toThrow(/line/i);
  });

  it("rejects substituted, invisible, unready, clipped or out-of-safe-area text", () => {
    for (const patch of [
      { field: "title" }, { content: "another scene" }, { visible: false }, { overflow: true },
      { font: { ...measured.font, ready: false } }, { bounds: [] },
    ]) expect(() => validateStyleTextMeasurement(plane, { ...measured, ...patch })).toThrow();
    expect(() => validateStyleTextMeasurement({ ...plane, region: { ...plane.region, height: 100 } }, measured)).toThrow(/region/i);
    expect(() => validateStyleTextMeasurement({ ...plane, safe_area: { ...plane.safe_area, x: 40 } }, measured)).toThrow(/safe/i);
  });

  it("counts an empty row represented by a zero-width newline fragment and retains the original bounds", () => {
    const withBlankRow = {
      ...measured,
      content: "山河\n\n一素",
      bounds: [
        { x: 22, y: 50, width: 144, height: 86.5 },
        { x: 22, y: 129.1953125, width: 0, height: 86.5 },
        { x: 22, y: 208.390625, width: 144, height: 86.5 },
      ],
      box: { ...measured.box, height: 280 },
    };
    const layout = { ...plane, content: withBlankRow.content, region: withBlankRow.box };
    expect(() => validateStyleTextMeasurement(layout, withBlankRow)).toThrow(/line/i);
    const accepted = validateStyleTextMeasurement({ ...layout, max_lines: 3 }, withBlankRow);
    expect(accepted.line_count).toBe(3);
    expect(accepted.bounds).toEqual(withBlankRow.bounds);
  });
});
