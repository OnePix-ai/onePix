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
  if (
    !(input instanceof Uint8Array) ||
    input.buffer instanceof SharedArrayBuffer ||
    !Number.isSafeInteger(expected.width) ||
    expected.width <= 0 ||
    !Number.isSafeInteger(expected.height) ||
    expected.height <= 0 ||
    !Number.isSafeInteger(expected.maxBytes) ||
    expected.maxBytes <= 0 ||
    exceedsCanvasPixelLimit(expected.width, expected.height)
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
    exceedsCanvasPixelLimit(claimedWidth, claimedHeight)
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

function exceedsCanvasPixelLimit(width: number, height: number): boolean {
  return (
    height > mediaLimits.maxCanvasPixels ||
    width > Math.floor(mediaLimits.maxCanvasPixels / height)
  );
}
