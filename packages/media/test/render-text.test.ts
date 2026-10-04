import { describe, expect, it } from "vitest";

import { renderRequestSchema } from "../src/contracts/render.js";
import { parseRenderTextMeasurements } from "../src/contracts/render-text.js";

const request = {
  bundle: { digest: "a".repeat(64), id: "onepix.320x180.text", version: "1.0.0" },
  correlation_id: "correlation_01j00000000000000000000000",
  expected_canvas: { width: 320, height: 180 },
  max_png_bytes: 1024,
  parameters: { title: "山河 · 2026", flag: true },
  purpose: "frame",
  request_id: "render_01j00000000000000000000000",
  resource_grants: {},
  schema_version: 1,
  task_id: "task_01j00000000000000000000000",
  timeout_ms: 1000,
  measure_text: ["title"],
} as const;

const measured = {
  field: "title",
  content: "山河 · 2026",
  bounds: [{ x: 20.25, y: 30.5, width: 190.5, height: 25.25 }],
  box: { x: 20, y: 25, width: 280, height: 40 },
  font: { family: "onePixSansSC", size_px: 24, weight: "400", ready: true },
  visible: true,
  overflow: false,
};

describe("render text evidence", () => {
  it("accepts bounded named string bindings and retains subpixel layout evidence", () => {
    const parsed = renderRequestSchema.parse(request);
    expect(parseRenderTextMeasurements(parsed, [measured])).toEqual([measured]);
    for (const fields of [["missing"], ["flag"], ["title", "title"], ["#title"], Array(9).fill("title")]) {
      expect(() => renderRequestSchema.parse({ ...request, measure_text: fields })).toThrow();
    }
    expect(() => renderRequestSchema.parse({ ...request, parameters: { title: "" } })).toThrow();
  });

  it("rejects missing, substituted, duplicate and unrequested measurement evidence", () => {
    const parsed = renderRequestSchema.parse(request);
    for (const value of [undefined, [], [measured, measured], [{ ...measured, content: "Hidden sample" }], [{ ...measured, field: "caption" }]]) {
      expect(() => parseRenderTextMeasurements(parsed, value)).toThrow();
    }
    expect(() => parseRenderTextMeasurements({ ...parsed, measure_text: [] }, [measured])).toThrow();
    expect(() => parseRenderTextMeasurements(parsed, [{ ...measured, bounds: [{ ...measured.bounds[0], x: Infinity }] }])).toThrow();
    expect(() => parseRenderTextMeasurements(parsed, [{ ...measured, bounds: Array(257).fill(measured.bounds[0]) }])).toThrow();
  });

  it("preserves overflow and hidden text as failed-layout evidence without inventing successful rendering", () => {
    const parsed = renderRequestSchema.parse(request);
    const source = [{ ...measured, bounds: [], visible: false, overflow: true }];
    const evidence = parseRenderTextMeasurements(parsed, source);
    expect(evidence?.[0]).toMatchObject({ visible: false, overflow: true, bounds: [] });
    source[0]!.content = "mutated";
    expect(evidence?.[0]?.content).toBe("山河 · 2026");
  });
});
