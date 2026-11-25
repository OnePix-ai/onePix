import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";

import { inspectPng, inspectStoryboardPng } from "../src/node/png-inspection.js";

function png(alpha: number): Buffer {
  const image = new PNG({ height: 2, width: 3 });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = 20;
    image.data[index + 1] = 40;
    image.data[index + 2] = 60;
    image.data[index + 3] = alpha;
  }
  return PNG.sync.write(image);
}

describe("PNG inspection", () => {
  it("requires repeated panel content and seams in addition to full-span gutters", () => {
    const width = 250, height = 150;
    const raster = (vertical: number[], horizontal: number[], panelReset = false, gutter = 250) => {
      const image = new PNG({ width, height });
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * 4;
          const separator = vertical.includes(x) || horizontal.includes(y);
          const across = panelReset ? (x % 50) / 50 : x / width;
          const down = panelReset ? (y % 50) / 50 : y / height;
          image.data.set(separator ? [gutter, gutter, gutter, 255] : [30 + Math.floor(across * 150), 55 + Math.floor(across * 90), 50 + Math.floor(down * 145), 255], offset);
        }
      }
      return PNG.sync.write(image);
    };
    const expected = { width, height, maxBytes: 100_000 };
    expect(inspectStoryboardPng(raster([50, 100, 150, 200], [50, 100], true), expected).layout).toBe("regular-grid");
    expect(inspectStoryboardPng(raster([125], [75]), expected).layout).toBe("undetermined");
    expect(inspectStoryboardPng(raster([50, 60, 180, 200], [50, 100]), expected).layout).toBe("undetermined");
    expect(inspectStoryboardPng(raster([83, 167], [50, 100], false, 15), expected).layout).toBe("undetermined");
    expect(inspectStoryboardPng(raster([83, 167], [50, 100]), expected).layout).toBe("undetermined");
  });

  it("derives transparency from decoded PNG pixels", () => {
    expect(
      inspectPng(png(255), { height: 2, maxBytes: 10_000, width: 3 }),
    ).toEqual({ hasAlpha: false, height: 2, width: 3 });
    expect(
      inspectPng(png(254), { height: 2, maxBytes: 10_000, width: 3 }),
    ).toEqual({ hasAlpha: true, height: 2, width: 3 });
  });

  it("rejects invalid bytes, dimensions, and byte budgets before decoding", () => {
    const valid = png(255);

    expect(() =>
      inspectPng(valid, { height: 2, maxBytes: valid.byteLength - 1, width: 3 }),
    ).toThrow(/budget/iu);
    expect(() =>
      inspectPng(valid, { height: 2, maxBytes: 10_000, width: 4 }),
    ).toThrow(/dimensions/iu);
    expect(() =>
      inspectPng(Buffer.from("not png"), {
        height: 2,
        maxBytes: 10_000,
        width: 3,
      }),
    ).toThrow(/PNG/iu);
  });

  it("rejects a compressed PNG with a hostile huge IHDR before pngjs allocation", () => {
    const hostile = Buffer.from(png(255));
    hostile.writeUInt32BE(50_000, 16);
    hostile.writeUInt32BE(50_000, 20);
    const decode = vi.spyOn(PNG.sync, "read").mockImplementation(() => {
      throw new Error("PNG.sync.read must not be reached");
    });

    try {
      expect(() => inspectPng(hostile, {
        height: 50_000,
        maxBytes: 10_000,
        width: 50_000,
      })).toThrow();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });
});
