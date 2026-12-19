import { PNG } from "pngjs";

import { mediaLimits } from "../contracts/policy.js";

export interface ExpectedPng {
  readonly height: number;
  readonly maxBytes: number;
  readonly width: number;
}

export interface PngInspection {
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly width: number;
}

const pngSignature = Uint8Array.of(
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
);

export function inspectPng(
  input: Uint8Array,
  expected: ExpectedPng,
): PngInspection {
  return pngInspection(decodeExpectedPng(input, expected));
}

export function inspectProviderPng(input: Uint8Array, expected: ExpectedPng): PngInspection {
  return pngInspection(decodeExpectedPng(input, expected, mediaLimits.maxProviderPngPixels));
}

/** Screens for repeated panels separated by full-frame gutters. Ambiguous scenes remain unclassified. */
export function inspectStoryboardPng(input: Uint8Array, expected: ExpectedPng) {
  const decoded = decodeExpectedPng(input, expected);
  const columns = regularPanels(decoded, true);
  const rows = regularPanels(decoded, false);
  const regularGrid = columns && rows && (
    hasRepeatedPanelSeams(decoded, true, columns, rows) ||
    hasRepeatedPanelSeams(decoded, false, rows, columns)
  );
  return Object.freeze({
    ...pngInspection(decoded),
    layout: regularGrid ? "regular-grid" as const : "undetermined" as const,
  });
}

function decodeExpectedPng(input: Uint8Array, expected: ExpectedPng, maxPixels = mediaLimits.maxCanvasPixels) {
  if (
    !(input instanceof Uint8Array) ||
    input.buffer instanceof SharedArrayBuffer ||
    !Number.isSafeInteger(expected.width) ||
    expected.width <= 0 ||
    !Number.isSafeInteger(expected.height) ||
    expected.height <= 0 ||
    !Number.isSafeInteger(expected.maxBytes) ||
    expected.maxBytes <= 0 ||
    exceedsCanvasPixelLimit(expected.width, expected.height, maxPixels)
  ) {
    throw new TypeError("Invalid PNG inspection input");
  }
  if (input.byteLength === 0) {
    throw new TypeError("PNG is empty");
  }
  if (input.byteLength > expected.maxBytes) {
    throw new TypeError("PNG exceeds its byte budget");
  }

  const bytes = Buffer.from(input);
  if (
    bytes.byteLength < 24 ||
    !pngSignature.every((byte, index) => bytes[index] === byte) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw new TypeError("Invalid PNG");
  }
  const claimedWidth = bytes.readUInt32BE(16);
  const claimedHeight = bytes.readUInt32BE(20);
  if (
    claimedWidth !== expected.width ||
    claimedHeight !== expected.height ||
    exceedsCanvasPixelLimit(claimedWidth, claimedHeight, maxPixels)
  ) {
    throw new TypeError("PNG dimensions are invalid");
  }

  let decoded: ReturnType<typeof PNG.sync.read>;
  try {
    decoded = PNG.sync.read(bytes, { checkCRC: true });
  } catch {
    throw new TypeError("Invalid PNG");
  }
  if (
    decoded.width !== expected.width ||
    decoded.height !== expected.height ||
    decoded.data.byteLength !== expected.width * expected.height * 4
  ) {
    throw new TypeError("PNG dimensions are invalid");
  }
  return decoded;
}

function pngInspection(decoded: ReturnType<typeof PNG.sync.read>): PngInspection {
  let hasAlpha = false;
  for (let index = 3; index < decoded.data.byteLength; index += 4) {
    if (decoded.data[index]! < 255) {
      hasAlpha = true;
      break;
    }
  }
  return Object.freeze({
    hasAlpha,
    height: decoded.height,
    width: decoded.width,
  });
}

type PanelSpan = { start: number; end: number };

function regularPanels(image: ReturnType<typeof PNG.sync.read>, vertical: boolean): PanelSpan[] | undefined {
  const span = vertical ? image.width : image.height;
  const length = vertical ? image.height : image.width;
  if (span < 96 || length < 96) return undefined;
  const margin = Math.floor(span / 12);
  const gutters: PanelSpan[] = [];
  let start = -1;
  for (let position = margin; position <= span - margin; position++) {
    if (position < span - margin && isNeutralGutter(image, vertical, position, length)) {
      if (start === -1) start = position;
    } else if (start !== -1) {
      if (position - start <= Math.max(2, span * 0.015)) gutters.push({ start, end: position });
      start = -1;
    }
  }
  if (gutters.length < 2 || gutters.length > 7) return undefined;
  const spacing = span / (gutters.length + 1);
  if (gutters.some((gutter, index) => Math.abs((gutter.start + gutter.end - 1) / 2 - spacing * (index + 1)) > span * 0.015)) return undefined;
  return Array.from({ length: gutters.length + 1 }, (_, index) => ({
    start: gutters[index - 1]?.end ?? 0,
    end: gutters[index]?.start ?? span,
  }));
}

function hasRepeatedPanelSeams(image: ReturnType<typeof PNG.sync.read>, vertical: boolean, panels: PanelSpan[], crossPanels: PanelSpan[]): boolean {
  let strongSeams = 0;
  for (const [index, before] of panels.slice(0, -1).entries()) {
    const after = panels[index + 1]!;
    let seam = 0, neighboring = 0, resemblance = 0, variation = 0, samples = 0;
    for (const crossPanel of crossPanels) {
      for (const fraction of [0.15, 0.3, 0.5, 0.7, 0.85]) {
        const cross = panelPosition(crossPanel, fraction);
        const distance = (first: number, second: number) => pixelDistance(image, vertical, cross, first, second);
        const beforeEdge = panelPosition(before, 0.98), afterEdge = panelPosition(after, 0.02);
        seam += distance(beforeEdge, afterEdge);
        neighboring += (distance(beforeEdge, panelPosition(before, 0.94)) + distance(afterEdge, panelPosition(after, 0.06))) / 2;
        for (const at of [0.15, 0.3, 0.5, 0.7, 0.85]) {
          const left = panelPosition(before, at), right = panelPosition(after, at);
          resemblance += distance(left, right);
          variation += (distance(left, panelPosition(before, 1 - at)) + distance(right, panelPosition(after, 1 - at))) / 2;
        }
        samples++;
      }
    }
    // A gutter alone could be a window mullion. Require both an abrupt content reset
    // across it and closer color samples at corresponding positions in the panels.
    if (seam >= Math.max(24 * samples, 2 * neighboring + 10 * samples) &&
        variation >= 60 * samples && resemblance <= 0.65 * variation) strongSeams++;
  }
  return strongSeams >= 2;
}

function panelPosition(panel: PanelSpan, fraction: number): number {
  return panel.start + Math.round((panel.end - panel.start - 1) * fraction);
}

function pixelDistance(image: ReturnType<typeof PNG.sync.read>, vertical: boolean, cross: number, first: number, second: number): number {
  const firstOffset = 4 * (vertical ? cross * image.width + first : first * image.width + cross);
  const secondOffset = 4 * (vertical ? cross * image.width + second : second * image.width + cross);
  return (Math.abs(image.data[firstOffset]! - image.data[secondOffset]!) +
    Math.abs(image.data[firstOffset + 1]! - image.data[secondOffset + 1]!) +
    Math.abs(image.data[firstOffset + 2]! - image.data[secondOffset + 2]!)) / 3;
}

function isNeutralGutter(image: ReturnType<typeof PNG.sync.read>, vertical: boolean, position: number, length: number): boolean {
  let bright = 0, dark = 0;
  const samples = 64;
  for (let index = 0; index < samples; index++) {
    const cross = Math.floor((index + 0.5) * length / samples);
    const offset = 4 * (vertical ? cross * image.width + position : position * image.width + cross);
    const red = image.data[offset]!, green = image.data[offset + 1]!, blue = image.data[offset + 2]!;
    if (image.data[offset + 3]! < 248) continue;
    if (Math.min(red, green, blue) >= 230 && Math.max(red, green, blue) - Math.min(red, green, blue) <= 12) bright++;
    if (Math.max(red, green, blue) <= 20) dark++;
  }
  return Math.max(bright, dark) >= 61;
}

function exceedsCanvasPixelLimit(width: number, height: number, maxPixels: number): boolean {
  return height > maxPixels || width > Math.floor(maxPixels / height);
}
