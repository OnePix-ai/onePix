import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { CompositionError } from "../contracts/composition.js";
import { mediaLimits } from "../contracts/policy.js";
import { inspectPng } from "./png-inspection.js";

const invalid = (detail: string): never => { throw new CompositionError("SOURCE_TIMING", [], detail); };
function exifOrientation(bytes: Buffer): number {
  const base = bytes.subarray(0, 6).equals(Buffer.from("Exif\0\0", "binary")) ? 6 : 0;
  const order = bytes.toString("ascii", base, base + 2);
  if (order !== "II" && order !== "MM") return invalid("Still-image EXIF byte order is invalid");
  const short = (offset: number) => { if (offset < base || offset + 2 > bytes.length) return invalid("Still-image EXIF exceeds its metadata extent"); return order === "II" ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset); };
  const long = (offset: number) => { if (offset < base || offset + 4 > bytes.length) return invalid("Still-image EXIF exceeds its metadata extent"); return order === "II" ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset); };
  if (short(base + 2) !== 42) return invalid("Still-image EXIF header is invalid");
  const ifd = base + long(base + 4); const count = short(ifd);
  if (count > 512 || ifd + 2 + count * 12 + 4 > bytes.length) return invalid("Still-image EXIF directory exceeds its bounded extent");
  let orientation = 1; let found = false;
  for (let index = 0; index < count; index++) {
    const entry = ifd + 2 + index * 12;
    if (short(entry) !== 0x112) continue;
    const value = short(entry + 8);
    if (found || short(entry + 2) !== 3 || long(entry + 4) !== 1 || value < 1 || value > 8) return invalid("Still-image EXIF orientation is invalid or ambiguous");
    found = true; orientation = value;
  }
  return orientation;
}

/** Container metadata only selects a bounded decode; it is never pixel evidence. */
export function identifyCompositionStill(input: Uint8Array): { format: "png" | "jpeg" | "webp"; orientation: number } | undefined {
  const bytes = Buffer.from(input);
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset); const type = bytes.toString("ascii", offset + 4, offset + 8);
      if (offset + length + 12 > bytes.length) return invalid("PNG chunk exceeds the source extent");
      if (type === "acTL") throw new CompositionError("MISSING_CONTENT", [], "Animated PNG is not a supported still-image source");
      offset += length + 12;
    }
    return { format: "png", orientation: 1 };
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    let orientation = 1; let foundExif = false;
    for (let offset = 2; offset < bytes.length;) {
      if (bytes[offset++] !== 255) return invalid("JPEG marker structure is invalid");
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === undefined || offset + 2 > bytes.length) return invalid("JPEG metadata is truncated");
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return invalid("JPEG segment exceeds the source extent");
      const payload = bytes.subarray(offset + 2, offset + length);
      if (marker === 0xe1 && payload.subarray(0, 6).equals(Buffer.from("Exif\0\0", "binary"))) {
        if (foundExif) return invalid("JPEG has ambiguous EXIF metadata");
        foundExif = true; orientation = exifOrientation(payload);
      }
      offset += length;
    }
    return { format: "jpeg", orientation };
  }
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) return invalid("WebP container extent is invalid");
    let orientation = 1; let foundExif = false;
    for (let offset = 12; offset < bytes.length;) {
      if (offset + 8 > bytes.length) return invalid("WebP chunk is truncated");
      const type = bytes.toString("ascii", offset, offset + 4); const length = bytes.readUInt32LE(offset + 4);
      if (offset + 8 + length + (length % 2) > bytes.length) return invalid("WebP chunk exceeds its source extent");
      const payload = bytes.subarray(offset + 8, offset + 8 + length);
      if (type === "ANIM" || type === "ANMF" || (type === "VP8X" && (payload[0]! & 2) !== 0)) throw new CompositionError("MISSING_CONTENT", [], "Animated WebP requires an explicit animation source contract");
      if (type === "EXIF") { if (foundExif) return invalid("WebP has ambiguous EXIF metadata"); foundExif = true; orientation = exifOrientation(payload); }
      offset += 8 + length + (length % 2);
    }
    return { format: "webp", orientation };
  }
  return undefined;
}

export function inspectedStillPixels(input: Uint8Array, orientation: number) {
  const bytes = Buffer.from(input);
  if (bytes.length < 24) return invalid("Decoded still image is truncated");
  const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
  inspectPng(bytes, { width, height, maxBytes: mediaLimits.maxPngBytes });
  const pixels = PNG.sync.read(bytes, { checkCRC: true }).data;
  return { kind: "image" as const, width, height, orientation, pixel_digest: createHash("sha256").update(pixels).digest("hex") };
}
export function orientationFilter(orientation: number): string {
  return ["", "", "hflip", "hflip,vflip", "vflip", "transpose=clock,hflip", "transpose=clock", "transpose=clock,vflip", "transpose=cclock"][orientation]!;
}
