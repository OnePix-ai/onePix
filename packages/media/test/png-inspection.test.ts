import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";

import { inspectPng } from "../src/node/png-inspection.js";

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
