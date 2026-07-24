import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";

import {
  compareReviewedTemplatePng,
  compareTemplatePng,
  hashAcCoefficients64,
  hammingDistance64,
  lowFrequencyDctCoordinates64,
  perceptualHash64,
  reviewedTemplateThresholds,
} from "../support/png-metrics.js";

function png(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Buffer {
  const image = new PNG({ height, width });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const [red, green, blue, alpha] = pixel(x, y);
      image.data.set([red, green, blue, alpha], offset);
    }
  }
  return PNG.sync.write(image);
}

const opaqueFixture = png(8, 8, (x, y) => [
  x * 24,
  y * 24,
  (x + y) * 12,
  255,
]);

describe("template PNG metrics", () => {
  it("keeps strict Windows pixels while tolerating reviewed macOS color shifts", () => {
    expect(reviewedTemplateThresholds("macos")).toEqual({
      maximumPhashDistance: 4,
      minimumSsim: 0.75,
    });
    expect(reviewedTemplateThresholds("windows")).toEqual({
      maximumPhashDistance: 4,
      minimumSsim: 0.99,
    });
  });

  it("skips perceptual metrics when reviewed and actual PNG bytes are identical", () => {
    const result = compareReviewedTemplatePng(opaqueFixture, opaqueFixture);

    expect(result).toMatchObject({
      actualSha256: result.baselineSha256,
      metrics: null,
    });
    expect(result.actualSha256).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps perceptual metrics for PNGs with different reviewed bytes", () => {
    const changed = png(8, 8, (x, y) =>
      x === 3 && y === 4
        ? [255, 0, 0, 255]
        : [x * 24, y * 24, (x + y) * 12, 255],
    );
    const result = compareReviewedTemplatePng(opaqueFixture, changed);

    expect(result.actualSha256).not.toBe(result.baselineSha256);
    expect(result.metrics).not.toBeNull();
    expect(result.metrics?.ssim).toBeLessThan(1);
  });

  it("reports exact identity for equal PNGs", () => {
    const result = compareTemplatePng(opaqueFixture, opaqueFixture);

    expect(result).toMatchObject({
      actual: { hasAlpha: false, height: 8, width: 8 },
      baseline: { hasAlpha: false, height: 8, width: 8 },
      dimensionsMatch: true,
      alphaMatch: true,
      phashDistance: 0,
      ssim: 1,
    });
    expect(result.actual.phash).toBe(result.baseline.phash);
  });

  it("detects a one-pixel color change", () => {
    const changed = png(8, 8, (x, y) =>
      x === 3 && y === 4
        ? [255, 0, 0, 255]
        : [x * 24, y * 24, (x + y) * 12, 255],
    );

    const result = compareTemplatePng(opaqueFixture, changed);

    expect(result.dimensionsMatch).toBe(true);
    expect(result.alphaMatch).toBe(true);
    expect(result.ssim).toBeLessThan(1);
  });

  it("reports resized images without calculating incompatible SSIM", () => {
    const resized = png(4, 8, (x, y) => [x * 24, y * 24, 0, 255]);

    const result = compareTemplatePng(opaqueFixture, resized);

    expect(result.dimensionsMatch).toBe(false);
    expect(result.ssim).toBeNull();
  });

  it("detects alpha-channel usage changes", () => {
    const transparent = png(8, 8, (x, y) => [
      x * 24,
      y * 24,
      (x + y) * 12,
      x === 0 && y === 0 ? 128 : 255,
    ]);

    const result = compareTemplatePng(opaqueFixture, transparent);

    expect(result.baseline.hasAlpha).toBe(false);
    expect(result.actual.hasAlpha).toBe(true);
    expect(result.alphaMatch).toBe(false);
  });

  it("separates perceptually different images with a 64-bit hash", () => {
    const vertical = png(32, 32, (x) =>
      x < 16 ? [250, 250, 250, 255] : [5, 5, 5, 255],
    );
    const horizontal = png(32, 32, (_x, y) =>
      y < 16 ? [250, 250, 250, 255] : [5, 5, 5, 255],
    );
    const verticalHash = perceptualHash64(vertical);
    const horizontalHash = perceptualHash64(horizontal);

    expect(verticalHash).toBeTypeOf("bigint");
    expect(verticalHash).toBeGreaterThanOrEqual(0n);
    expect(verticalHash).toBeLessThanOrEqual(0xffff_ffff_ffff_ffffn);
    expect(hammingDistance64(verticalHash, horizontalHash)).toBeGreaterThan(0);
    expect(compareTemplatePng(vertical, horizontal).phashDistance).toBeGreaterThan(0);
  });

  it("maps exactly 64 AC coefficients onto all 64 bigint bits", () => {
    const coefficients = Array<number>(64).fill(0);
    coefficients[0] = 2;
    coefficients[63] = 2;

    expect(hashAcCoefficients64(coefficients)).toBe(
      1n | (1n << 63n),
    );
    expect(() => hashAcCoefficients64(coefficients.slice(1))).toThrow(
      /64 AC coefficients/u,
    );
    expect(() => hashAcCoefficients64([...coefficients, 0])).toThrow(
      /64 AC coefficients/u,
    );
  });

  it("excludes the DC coefficient from the low-frequency median", () => {
    const coefficients = [
      -1_000,
      ...Array.from({ length: 63 }, (_value, index) => index),
    ];
    const hash = hashAcCoefficients64(coefficients);

    expect(hash & (1n << 32n)).toBe(0n);
    expect(hash & (1n << 33n)).toBe(1n << 33n);
  });

  it("selects the complete top-left 8x8 DCT block", () => {
    const coordinates = lowFrequencyDctCoordinates64();

    expect(coordinates).toHaveLength(64);
    expect(coordinates[0]).toEqual({ horizontal: 0, vertical: 0 });
    expect(
      coordinates.every(
        ({ horizontal, vertical }) =>
          horizontal >= 0 &&
          horizontal < 8 &&
          vertical >= 0 &&
          vertical < 8,
      ),
    ).toBe(true);
    expect(
      new Set(
        coordinates.map(
          ({ horizontal, vertical }) => `${horizontal}:${vertical}`,
        ),
      ),
    ).toHaveLength(64);
  });

  it("returns immutable protocol diagnostics with the visual metrics", () => {
    const protocol = ["onepix-render://host/render/bundle/missing.png:404"];
    const result = compareTemplatePng(opaqueFixture, opaqueFixture, {
      assets: [],
      console: [],
      fonts: [],
      network: [],
      protocol,
    });

    protocol.push("mutated");
    expect(result.diagnostics.protocol).toEqual([
      "onepix-render://host/render/bundle/missing.png:404",
    ]);
    expect(Object.isFrozen(result.diagnostics.protocol)).toBe(true);
  });
});
