import { createHash } from "node:crypto";

import { PNG, type PNGWithMetadata } from "pngjs";
import { ssim as calculateSsim } from "ssim.js";

const hashImageSize = 32;
const hashFrequencySize = 8;
const hashMask = 0xffff_ffff_ffff_ffffn;
const lowFrequencyDctCoordinates = Object.freeze(
  Array.from({ length: hashFrequencySize ** 2 }, (_value, index) =>
    Object.freeze({
      horizontal: index % hashFrequencySize,
      vertical: Math.floor(index / hashFrequencySize),
    }),
  ),
);

export interface VisualDiagnostics {
  readonly assets: readonly string[];
  readonly console: readonly string[];
  readonly fonts: readonly string[];
  readonly network: readonly string[];
  readonly protocol: readonly string[];
}

export interface TemplatePngIdentity {
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly phash: bigint;
  readonly width: number;
}

export interface TemplatePngComparison {
  readonly actual: TemplatePngIdentity;
  readonly alphaMatch: boolean;
  readonly baseline: TemplatePngIdentity;
  readonly diagnostics: VisualDiagnostics;
  readonly dimensionsMatch: boolean;
  readonly phashDistance: number;
  readonly ssim: number | null;
}

export interface ReviewedTemplatePngComparison {
  readonly actualSha256: string;
  readonly baselineSha256: string;
  readonly metrics: TemplatePngComparison | null;
}

export interface ReviewedTemplateThresholds {
  readonly maximumPhashDistance: number;
  readonly minimumSsim: number;
}

const emptyDiagnostics: VisualDiagnostics = Object.freeze({
  assets: Object.freeze([]),
  console: Object.freeze([]),
  fonts: Object.freeze([]),
  network: Object.freeze([]),
  protocol: Object.freeze([]),
});

export function compareTemplatePng(
  baselineBytes: Uint8Array,
  actualBytes: Uint8Array,
  diagnostics: VisualDiagnostics = emptyDiagnostics,
): TemplatePngComparison {
  const baseline = decodePng(baselineBytes);
  const actual = decodePng(actualBytes);
  const baselineIdentity = imageIdentity(baseline);
  const actualIdentity = imageIdentity(actual);
  const dimensionsMatch =
    baseline.width === actual.width && baseline.height === actual.height;

  return Object.freeze({
    actual: actualIdentity,
    alphaMatch: baselineIdentity.hasAlpha === actualIdentity.hasAlpha,
    baseline: baselineIdentity,
    diagnostics: freezeDiagnostics(diagnostics),
    dimensionsMatch,
    phashDistance: hammingDistance64(
      baselineIdentity.phash,
      actualIdentity.phash,
    ),
    ssim: dimensionsMatch
      ? calculateSsim(toImageData(baseline), toImageData(actual), {
          downsample: false,
          rgb2grayVersion: "integer",
          ssim: "original",
          windowSize: Math.min(11, baseline.width, baseline.height),
        }).mssim
      : null,
  });
}

export function compareReviewedTemplatePng(
  baselineBytes: Uint8Array,
  actualBytes: Uint8Array,
  diagnostics: VisualDiagnostics = emptyDiagnostics,
): ReviewedTemplatePngComparison {
  const baselineSha256 = pngSha256(baselineBytes);
  const actualSha256 = pngSha256(actualBytes);
  return Object.freeze({
    actualSha256,
    baselineSha256,
    metrics:
      baselineSha256 === actualSha256
        ? null
        : compareTemplatePng(baselineBytes, actualBytes, diagnostics),
  });
}

export function reviewedTemplateThresholds(
  platform: "macos" | "windows",
): ReviewedTemplateThresholds {
  return Object.freeze({
    maximumPhashDistance: 4,
    minimumSsim: platform === "macos" ? 0.75 : 0.99,
  });
}

export function perceptualHash64(bytes: Uint8Array): bigint {
  return perceptualHashFromPng(decodePng(bytes));
}

export function hashAcCoefficients64(
  coefficients: readonly number[],
): bigint {
  if (
    coefficients.length !== 64 ||
    coefficients.some((coefficient) => !Number.isFinite(coefficient))
  ) {
    throw new TypeError("pHash requires exactly 64 AC coefficients");
  }
  const sortedAc = coefficients
    .slice(1)
    .sort((left, right) => left - right);
  const median = sortedAc[31]!;
  let hash = 0n;
  for (const [index, coefficient] of coefficients.entries()) {
    if (coefficient > median) {
      hash |= 1n << BigInt(index);
    }
  }
  return hash;
}

export function lowFrequencyDctCoordinates64(): readonly {
  readonly horizontal: number;
  readonly vertical: number;
}[] {
  return lowFrequencyDctCoordinates;
}

export function hammingDistance64(left: bigint, right: bigint): number {
  if (
    left < 0n ||
    right < 0n ||
    left > hashMask ||
    right > hashMask
  ) {
    throw new RangeError("pHash values must be unsigned 64-bit integers");
  }
  let difference = left ^ right;
  let distance = 0;
  while (difference !== 0n) {
    distance += 1;
    difference &= difference - 1n;
  }
  return distance;
}

function decodePng(bytes: Uint8Array): PNGWithMetadata {
  return PNG.sync.read(Buffer.from(bytes));
}

function pngSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function imageIdentity(image: PNGWithMetadata): TemplatePngIdentity {
  return Object.freeze({
    hasAlpha: hasVisibleAlpha(image.data),
    height: image.height,
    phash: perceptualHashFromPng(image),
    width: image.width,
  });
}

function hasVisibleAlpha(data: Uint8Array): boolean {
  for (let offset = 3; offset < data.byteLength; offset += 4) {
    if (data[offset] !== 255) {
      return true;
    }
  }
  return false;
}

function toImageData(image: PNGWithMetadata): {
  readonly data: Uint8ClampedArray;
  readonly height: number;
  readonly width: number;
} {
  return {
    data: new Uint8ClampedArray(
      image.data.buffer,
      image.data.byteOffset,
      image.data.byteLength,
    ),
    height: image.height,
    width: image.width,
  };
}

function perceptualHashFromPng(image: PNGWithMetadata): bigint {
  const grayscale = resizeGrayscale(image);
  return hashAcCoefficients64(
    lowFrequencyDctCoordinates.map(({ horizontal, vertical }) =>
      dctCoefficient(grayscale, horizontal, vertical),
    ),
  );
}

function resizeGrayscale(image: PNGWithMetadata): Float64Array {
  const pixels = new Float64Array(hashImageSize * hashImageSize);
  for (let targetY = 0; targetY < hashImageSize; targetY += 1) {
    const sourceY =
      ((targetY + 0.5) * image.height) / hashImageSize - 0.5;
    const top = clamp(Math.floor(sourceY), 0, image.height - 1);
    const bottom = clamp(top + 1, 0, image.height - 1);
    const verticalWeight = sourceY - Math.floor(sourceY);
    for (let targetX = 0; targetX < hashImageSize; targetX += 1) {
      const sourceX =
        ((targetX + 0.5) * image.width) / hashImageSize - 0.5;
      const left = clamp(Math.floor(sourceX), 0, image.width - 1);
      const right = clamp(left + 1, 0, image.width - 1);
      const horizontalWeight = sourceX - Math.floor(sourceX);
      const topValue =
        grayscaleAt(image, left, top) * (1 - horizontalWeight) +
        grayscaleAt(image, right, top) * horizontalWeight;
      const bottomValue =
        grayscaleAt(image, left, bottom) * (1 - horizontalWeight) +
        grayscaleAt(image, right, bottom) * horizontalWeight;
      pixels[targetY * hashImageSize + targetX] =
        topValue * (1 - verticalWeight) +
        bottomValue * verticalWeight;
    }
  }
  return pixels;
}

function grayscaleAt(
  image: PNGWithMetadata,
  x: number,
  y: number,
): number {
  const offset = (y * image.width + x) * 4;
  const alpha = image.data[offset + 3]! / 255;
  return (
    (image.data[offset]! * 0.299 +
      image.data[offset + 1]! * 0.587 +
      image.data[offset + 2]! * 0.114) *
    alpha
  );
}

function dctCoefficient(
  pixels: Float64Array,
  horizontal: number,
  vertical: number,
): number {
  let coefficient = 0;
  for (let y = 0; y < hashImageSize; y += 1) {
    const verticalCosine = Math.cos(
      ((2 * y + 1) * vertical * Math.PI) / (2 * hashImageSize),
    );
    for (let x = 0; x < hashImageSize; x += 1) {
      coefficient +=
        pixels[y * hashImageSize + x]! *
        Math.cos(
          ((2 * x + 1) * horizontal * Math.PI) / (2 * hashImageSize),
        ) *
        verticalCosine;
    }
  }
  return coefficient;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function freezeDiagnostics(
  diagnostics: VisualDiagnostics,
): VisualDiagnostics {
  return Object.freeze({
    assets: Object.freeze([...diagnostics.assets]),
    console: Object.freeze([...diagnostics.console]),
    fonts: Object.freeze([...diagnostics.fonts]),
    network: Object.freeze([...diagnostics.network]),
    protocol: Object.freeze([...diagnostics.protocol]),
  });
}
