import { compareUtf8Path, type LogicalPath } from "../resource-policy/path.js";
import { validateTemplateCss, validateTemplateHtml } from "../template-bundle/content-policy.js";
import { computeTemplateBundleDigest } from "../template-bundle/digest.js";
import {
  parseTemplateManifest,
  type TemplateBundleManifestV1,
  type TemplateFileRecord,
} from "../template-bundle/schema.js";
import {
  ContentAddressedBlobStore,
  MAX_TEMPLATE_BLOB_BYTES,
  MAX_TEMPLATE_MANIFEST_BYTES,
  openPinnedFile,
  pinResourcesRoot,
} from "./blob-store.js";

const MAX_TEMPLATE_BUNDLE_BYTES = 96 * 1_024 * 1_024;
const bundleIdPattern = /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const semanticVersionPattern = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

export interface LoadedTemplateFile {
  readonly license: string;
  readonly mediaType: TemplateFileRecord["mediaType"];
  readonly path: LogicalPath;
  readBytes(): Uint8Array;
  readonly sha256: string;
  readonly size: number;
}

interface LoadedTemplateFileContents {
  readonly bytes: Uint8Array;
  readonly file: LoadedTemplateFile;
}

export interface LoadedTemplateBundle {
  readonly dependencies: readonly LogicalPath[];
  readonly files: readonly LoadedTemplateFile[];
  readonly manifest: TemplateBundleManifestV1;
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

function validateLookup(bundleId: string, version: string, digest: string): void {
  if (!bundleIdPattern.test(bundleId) || !semanticVersionPattern.test(version) || !sha256Pattern.test(digest)) {
    throw new TypeError("Invalid immutable template bundle identity");
  }
}

function decodeText(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError(`${label} must be valid UTF-8`);
  }
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

function hasAscii(bytes: Uint8Array, offset: number, signature: string): boolean {
  if (offset < 0 || offset + signature.length > bytes.byteLength) {
    return false;
  }
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}

function readUint32BigEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    return undefined;
  }
  return (((bytes[offset]! * 0x100 + bytes[offset + 1]!) * 0x100 + bytes[offset + 2]!) * 0x100) + bytes[offset + 3]!;
}

function readUint32LittleEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    return undefined;
  }
  return bytes[offset]! + bytes[offset + 1]! * 0x100 + bytes[offset + 2]! * 0x10000 + bytes[offset + 3]! * 0x1000000;
}

function readUint16BigEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 2 > bytes.byteLength) return undefined;
  return bytes[offset]! * 0x100 + bytes[offset + 1]!;
}

function readUint16LittleEndian(bytes: Uint8Array, offset: number): number | undefined {
  if (offset < 0 || offset + 2 > bytes.byteLength) return undefined;
  return bytes[offset]! + bytes[offset + 1]! * 0x100;
}

function boundedEnd(start: number, length: number, limit: number): number | undefined {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start > limit || length > limit - start) {
    return undefined;
  }
  return start + length;
}

function isPng(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return false;
  let offset = 8;
  let firstChunk = true;
  while (offset < bytes.byteLength) {
    const length = readUint32BigEndian(bytes, offset);
    if (length === undefined || offset + 8 > bytes.byteLength) return false;
    const dataOffset = offset + 8;
    const dataEnd = boundedEnd(dataOffset, length, bytes.byteLength);
    const chunkEnd = dataEnd === undefined ? undefined : boundedEnd(dataEnd, 4, bytes.byteLength);
    if (chunkEnd === undefined) return false;
    if (firstChunk) {
      if (length !== 13 || !hasAscii(bytes, offset + 4, "IHDR")) return false;
      const width = readUint32BigEndian(bytes, dataOffset);
      const height = readUint32BigEndian(bytes, dataOffset + 4);
      const bitDepth = bytes[dataOffset + 8]!;
      const colorType = bytes[dataOffset + 9]!;
      const allowedDepths: Record<number, readonly number[]> = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16],
      };
      if (
        width === undefined || width === 0 || width > 0x7fff_ffff ||
        height === undefined || height === 0 || height > 0x7fff_ffff ||
        allowedDepths[colorType]?.includes(bitDepth) !== true ||
        bytes[dataOffset + 10] !== 0 || bytes[dataOffset + 11] !== 0 ||
        (bytes[dataOffset + 12] !== 0 && bytes[dataOffset + 12] !== 1)
      ) return false;
      firstChunk = false;
    } else if (hasAscii(bytes, offset + 4, "IHDR")) {
      return false;
    }
    if (hasAscii(bytes, offset + 4, "IEND")) {
      return length === 0 && chunkEnd === bytes.byteLength;
    }
    offset = chunkEnd;
  }
  return false;
}

function isJpegStartOfFrame(marker: number): boolean {
  return (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker));
}

function isJpeg(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, [0xff, 0xd8])) return false;
  let offset = 2;
  let inEntropyData = false;
  let sawFrame = false;
  while (offset < bytes.byteLength) {
    let marker: number;
    if (inEntropyData) {
      while (offset < bytes.byteLength && bytes[offset] !== 0xff) offset += 1;
      if (offset === bytes.byteLength) return false;
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset === bytes.byteLength) return false;
      marker = bytes[offset++]!;
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      inEntropyData = false;
    } else {
      if (bytes[offset++] !== 0xff) return false;
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset === bytes.byteLength) return false;
      marker = bytes[offset++]!;
      if (marker === 0x00) return false;
    }
    if (marker === 0xd9) return sawFrame && offset === bytes.byteLength;
    if (marker === 0xd8) return false;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const segmentLength = readUint16BigEndian(bytes, offset);
    if (segmentLength === undefined || segmentLength < 2) return false;
    const segmentEnd = boundedEnd(offset, segmentLength, bytes.byteLength);
    if (segmentEnd === undefined) return false;
    if (isJpegStartOfFrame(marker)) {
      const height = readUint16BigEndian(bytes, offset + 3);
      const width = readUint16BigEndian(bytes, offset + 5);
      const components = bytes[offset + 7];
      if (
        bytes[offset + 2] === 0 || height === undefined || height === 0 ||
        width === undefined || width === 0 || components === undefined || components === 0 ||
        segmentLength !== 8 + components * 3
      ) return false;
      sawFrame = true;
    }
    offset = segmentEnd;
    if (marker === 0xda) inEntropyData = true;
  }
  return false;
}

function isWebpPayload(bytes: Uint8Array, typeOffset: number, dataOffset: number, length: number): boolean {
  if (hasAscii(bytes, typeOffset, "VP8 ")) {
    const width = readUint16LittleEndian(bytes, dataOffset + 6);
    const height = readUint16LittleEndian(bytes, dataOffset + 8);
    return length >= 10 && (bytes[dataOffset]! & 1) === 0 && hasAscii(bytes, dataOffset + 3, "\u009d\u0001*") &&
      width !== undefined && (width & 0x3fff) > 0 && height !== undefined && (height & 0x3fff) > 0;
  }
  if (hasAscii(bytes, typeOffset, "VP8L")) {
    return length >= 5 && bytes[dataOffset] === 0x2f && (bytes[dataOffset + 4]! & 0xe0) === 0;
  }
  if (hasAscii(bytes, typeOffset, "VP8X")) {
    return length === 10 && (bytes[dataOffset]! & 0xc1) === 0 && bytes[dataOffset + 1] === 0 &&
      bytes[dataOffset + 2] === 0 && bytes[dataOffset + 3] === 0;
  }
  return false;
}

function isWebp(bytes: Uint8Array): boolean {
  const riffSize = readUint32LittleEndian(bytes, 4);
  if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WEBP") || riffSize !== bytes.byteLength - 8) return false;
  let offset = 12;
  let sawImage = false;
  while (offset < bytes.byteLength) {
    const length = readUint32LittleEndian(bytes, offset + 4);
    if (length === undefined) return false;
    const dataOffset = offset + 8;
    const dataEnd = boundedEnd(dataOffset, length, bytes.byteLength);
    const chunkEnd = dataEnd === undefined ? undefined : boundedEnd(dataEnd, length % 2, bytes.byteLength);
    if (chunkEnd === undefined) return false;
    if (isWebpPayload(bytes, offset, dataOffset, length)) sawImage = true;
    offset = chunkEnd;
  }
  return offset === bytes.byteLength && sawImage;
}

function isWoff(bytes: Uint8Array): boolean {
  const declaredLength = readUint32BigEndian(bytes, 8);
  const numTables = readUint16BigEndian(bytes, 12);
  const totalSfntSize = readUint32BigEndian(bytes, 16);
  if (!hasAscii(bytes, 0, "wOFF") || bytes.byteLength < 44 || declaredLength !== bytes.byteLength ||
    numTables === undefined || numTables === 0 || readUint16BigEndian(bytes, 14) !== 0 || totalSfntSize === undefined) return false;
  const directoryEnd = boundedEnd(44, numTables * 20, bytes.byteLength);
  if (directoryEnd === undefined) return false;
  const tables: Array<{ readonly length: number; readonly offset: number }> = [];
  let expectedSfntSize = 12 + numTables * 16;
  for (let index = 0; index < numTables; index += 1) {
    const entry = 44 + index * 20;
    const tableOffset = readUint32BigEndian(bytes, entry + 4);
    const compressedLength = readUint32BigEndian(bytes, entry + 8);
    const originalLength = readUint32BigEndian(bytes, entry + 12);
    if (tableOffset === undefined || compressedLength === undefined || originalLength === undefined ||
      tableOffset < directoryEnd || tableOffset % 4 !== 0 || compressedLength > originalLength ||
      boundedEnd(tableOffset, compressedLength, bytes.byteLength) === undefined) return false;
    tables.push({ length: compressedLength, offset: tableOffset });
    expectedSfntSize += Math.ceil(originalLength / 4) * 4;
    if (!Number.isSafeInteger(expectedSfntSize)) return false;
  }
  tables.sort((left, right) => left.offset - right.offset);
  let expectedOffset = directoryEnd;
  for (const table of tables) {
    if (table.offset !== expectedOffset) return false;
    const tableEnd = boundedEnd(table.offset, table.length, bytes.byteLength);
    if (tableEnd === undefined) return false;
    const paddedEnd = align4Offset(tableEnd);
    if (!hasZeroPadding(bytes, tableEnd, paddedEnd)) return false;
    expectedOffset = paddedEnd;
  }
  const metaOffset = readUint32BigEndian(bytes, 24)!;
  const metaLength = readUint32BigEndian(bytes, 28)!;
  const metaOriginalLength = readUint32BigEndian(bytes, 32)!;
  const privateOffset = readUint32BigEndian(bytes, 36)!;
  const privateLength = readUint32BigEndian(bytes, 40)!;
  const hasMetadata = metaOffset !== 0;
  if (hasMetadata ? metaLength === 0 || metaOriginalLength === 0 : metaLength !== 0 || metaOriginalLength !== 0) return false;
  const hasPrivateData = privateOffset !== 0;
  if (hasPrivateData ? privateLength === 0 : privateLength !== 0) return false;
  if (totalSfntSize !== expectedSfntSize) return false;

  if (hasMetadata) {
    if (metaOffset !== expectedOffset) return false;
    const metadataEnd = boundedEnd(metaOffset, metaLength, bytes.byteLength);
    if (metadataEnd === undefined) return false;
    expectedOffset = metadataEnd;
  }
  if (hasPrivateData) {
    const alignedOffset = align4Offset(expectedOffset);
    if (privateOffset !== alignedOffset || !hasZeroPadding(bytes, expectedOffset, alignedOffset)) return false;
    const privateEnd = boundedEnd(privateOffset, privateLength, bytes.byteLength);
    return privateEnd === bytes.byteLength;
  }
  return expectedOffset === bytes.byteLength;
}

interface Base128Result { readonly next: number; readonly value: number }

interface Uint255Result { readonly next: number; readonly value: number }

type Woff2SemanticTag = "glyf" | "hmtx" | "loca" | "other";

interface Woff2TableDescriptor {
  readonly directoryIndex: number;
  readonly semanticTag: Woff2SemanticTag;
  readonly transformed: boolean;
  readonly transformVersion: number;
}

function readBase128(bytes: Uint8Array, offset: number): Base128Result | undefined {
  let value = 0;
  for (let count = 0; count < 5; count += 1) {
    const byte = bytes[offset + count];
    if (byte === undefined || (count === 0 && byte === 0x80) || value > 0x01ff_ffff) return undefined;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { next: offset + count + 1, value };
  }
  return undefined;
}

function read255Uint16(bytes: Uint8Array, offset: number): Uint255Result | undefined {
  const code = bytes[offset];
  if (code === undefined) return undefined;
  if (code === 253) {
    const value = readUint16BigEndian(bytes, offset + 1);
    return value === undefined ? undefined : { next: offset + 3, value };
  }
  if (code === 255) {
    const next = bytes[offset + 1];
    return next === undefined ? undefined : { next: offset + 2, value: next + 253 };
  }
  if (code === 254) {
    const next = bytes[offset + 1];
    return next === undefined ? undefined : { next: offset + 2, value: next + 506 };
  }
  return { next: offset + 1, value: code };
}

function hasValidWoff2CollectionPairs(tables: readonly Woff2TableDescriptor[]): boolean {
  for (const table of tables) {
    if (table.semanticTag === "glyf") {
      const loca = tables[table.directoryIndex + 1];
      if (loca?.semanticTag !== "loca" || loca.transformed !== table.transformed) return false;
    } else if (table.semanticTag === "loca") {
      const glyf = tables[table.directoryIndex - 1];
      if (glyf?.semanticTag !== "glyf" || glyf.transformed !== table.transformed) return false;
    }
  }
  return true;
}

function readWoff2CollectionDirectory(
  bytes: Uint8Array,
  offset: number,
  globalTables: readonly Woff2TableDescriptor[],
): number | undefined {
  if (!hasValidWoff2CollectionPairs(globalTables)) return undefined;
  const globalNumTables = globalTables.length;
  const version = readUint32BigEndian(bytes, offset);
  if (version !== 0x0001_0000 && version !== 0x0002_0000) return undefined;
  const numFonts = read255Uint16(bytes, offset + 4);
  if (numFonts === undefined || numFonts.value === 0 ||
    numFonts.value > Math.floor((bytes.byteLength - numFonts.next) / 6)) return undefined;
  let cursor = numFonts.next;
  for (let fontIndex = 0; fontIndex < numFonts.value; fontIndex += 1) {
    const numTables = read255Uint16(bytes, cursor);
    if (numTables === undefined || numTables.value === 0 || numTables.value > globalNumTables) return undefined;
    cursor = numTables.next;
    const flavorEnd = boundedEnd(cursor, 4, bytes.byteLength);
    if (flavorEnd === undefined || numTables.value > bytes.byteLength - flavorEnd) return undefined;
    cursor = flavorEnd;
    const indices = new Set<number>();
    for (let tableIndex = 0; tableIndex < numTables.value; tableIndex += 1) {
      const index = read255Uint16(bytes, cursor);
      if (index === undefined || index.value >= globalNumTables || indices.has(index.value)) return undefined;
      indices.add(index.value);
      cursor = index.next;
    }
    let hasGlyf = false;
    let hasTransformedHmtx = false;
    for (const index of indices) {
      const table = globalTables[index]!;
      if (table.semanticTag === "glyf") {
        if (!indices.has(table.directoryIndex + 1)) return undefined;
        hasGlyf = true;
      } else if (table.semanticTag === "loca") {
        if (!indices.has(table.directoryIndex - 1)) return undefined;
      } else if (table.semanticTag === "hmtx" && table.transformed) {
        hasTransformedHmtx = true;
      }
    }
    if (hasTransformedHmtx && !hasGlyf) return undefined;
  }
  return cursor;
}

function align4Offset(offset: number): number {
  return offset + ((4 - (offset % 4)) % 4);
}

function hasZeroPadding(bytes: Uint8Array, start: number, end: number): boolean {
  if (end < start || end > bytes.byteLength) return false;
  for (let offset = start; offset < end; offset += 1) {
    if (bytes[offset] !== 0) return false;
  }
  return true;
}

function isWoff2(bytes: Uint8Array): boolean {
  const declaredLength = readUint32BigEndian(bytes, 8);
  const numTables = readUint16BigEndian(bytes, 12);
  const totalSfntSize = readUint32BigEndian(bytes, 16);
  const compressedSize = readUint32BigEndian(bytes, 20);
  if (!hasAscii(bytes, 0, "wOF2") || bytes.byteLength < 48 || declaredLength !== bytes.byteLength ||
    numTables === undefined || numTables === 0 || readUint16BigEndian(bytes, 14) !== 0 ||
    totalSfntSize === undefined || totalSfntSize < 12 + numTables * 16 || compressedSize === undefined || compressedSize === 0) return false;
  const isCollection = hasAscii(bytes, 4, "ttcf");
  let offset = 48;
  const tables: Woff2TableDescriptor[] = [];
  for (let index = 0; index < numTables; index += 1) {
    const flags = bytes[offset++];
    if (flags === undefined) return false;
    const tagIndex = flags & 0x3f;
    let semanticTag: Woff2SemanticTag;
    if (tagIndex === 0x3f) {
      const explicitTagEnd = boundedEnd(offset, 4, bytes.byteLength);
      if (explicitTagEnd === undefined) return false;
      semanticTag = hasAscii(bytes, offset, "glyf") ? "glyf" :
        hasAscii(bytes, offset, "loca") ? "loca" :
          hasAscii(bytes, offset, "hmtx") ? "hmtx" : "other";
      offset = explicitTagEnd;
    } else {
      semanticTag = tagIndex === 10 ? "glyf" : tagIndex === 11 ? "loca" : tagIndex === 3 ? "hmtx" : "other";
    }
    const originalLength = readBase128(bytes, offset);
    if (originalLength === undefined || originalLength.value === 0) return false;
    offset = originalLength.next;
    const transformVersion = flags >> 6;
    let transformed: boolean;
    if (semanticTag === "glyf" || semanticTag === "loca") {
      if (transformVersion !== 0 && transformVersion !== 3) return false;
      transformed = transformVersion === 0;
    } else if (semanticTag === "hmtx") {
      if (transformVersion !== 0 && transformVersion !== 1) return false;
      transformed = transformVersion === 1;
    } else {
      if (transformVersion !== 0) return false;
      transformed = false;
    }
    if (transformed) {
      const transformedLength = readBase128(bytes, offset);
      if (transformedLength === undefined ||
        (semanticTag === "glyf" && transformedLength.value < 36) ||
        (semanticTag === "hmtx" && transformedLength.value < 1) ||
        (semanticTag === "loca" && transformedLength.value !== 0)) return false;
      offset = transformedLength.next;
    }
    tables.push({ directoryIndex: index, semanticTag, transformed, transformVersion });
  }
  if (!isCollection) {
    let glyf: Woff2TableDescriptor | undefined;
    let loca: Woff2TableDescriptor | undefined;
    let hasTransformedHmtx = false;
    for (const table of tables) {
      if (table.semanticTag === "glyf") {
        if (glyf !== undefined) return false;
        glyf = table;
      } else if (table.semanticTag === "loca") {
        if (loca !== undefined) return false;
        loca = table;
      } else if (table.semanticTag === "hmtx" && table.transformed) {
        hasTransformedHmtx = true;
      }
    }
    if (hasTransformedHmtx && glyf === undefined) return false;
    if (loca !== undefined && (glyf === undefined ||
      glyf.directoryIndex >= loca.directoryIndex || glyf.transformed !== loca.transformed)) return false;
    if (glyf?.transformed === true && loca?.transformed !== true) return false;
  }
  if (isCollection) {
    const collectionEnd = readWoff2CollectionDirectory(bytes, offset, tables);
    if (collectionEnd === undefined) return false;
    offset = collectionEnd;
  }
  const compressedEnd = boundedEnd(offset, compressedSize, bytes.byteLength);
  if (compressedEnd === undefined) return false;
  const metaOffset = readUint32BigEndian(bytes, 28)!;
  const metaLength = readUint32BigEndian(bytes, 32)!;
  const metaOriginalLength = readUint32BigEndian(bytes, 36)!;
  const privateOffset = readUint32BigEndian(bytes, 40)!;
  const privateLength = readUint32BigEndian(bytes, 44)!;
  const hasMetadata = metaOffset !== 0;
  if (hasMetadata ? metaLength === 0 || metaOriginalLength === 0 : metaLength !== 0 || metaOriginalLength !== 0) return false;
  const hasPrivateData = privateOffset !== 0;
  if (hasPrivateData ? privateLength === 0 : privateLength !== 0) return false;

  let expectedOffset = compressedEnd;
  if (hasMetadata) {
    const alignedOffset = align4Offset(expectedOffset);
    if (metaOffset !== alignedOffset || !hasZeroPadding(bytes, expectedOffset, alignedOffset)) return false;
    const metadataEnd = boundedEnd(metaOffset, metaLength, bytes.byteLength);
    if (metadataEnd === undefined) return false;
    expectedOffset = metadataEnd;
  }
  if (hasPrivateData) {
    const alignedOffset = align4Offset(expectedOffset);
    if (privateOffset !== alignedOffset || !hasZeroPadding(bytes, expectedOffset, alignedOffset)) return false;
    const privateEnd = boundedEnd(privateOffset, privateLength, bytes.byteLength);
    return privateEnd === bytes.byteLength;
  }
  if (!hasMetadata) {
    const alignedOffset = align4Offset(expectedOffset);
    return (bytes.byteLength === expectedOffset || bytes.byteLength === alignedOffset) &&
      hasZeroPadding(bytes, expectedOffset, bytes.byteLength);
  }
  return expectedOffset === bytes.byteLength;
}

function isPrintableBrand(bytes: Uint8Array, offset: number): boolean {
  if (offset + 4 > bytes.byteLength) return false;
  for (let index = 0; index < 4; index += 1) {
    if (bytes[offset + index]! < 0x20 || bytes[offset + index]! > 0x7e) return false;
  }
  return true;
}

function isIsoBmff(bytes: Uint8Array, kind: "avif" | "mp4"): boolean {
  let offset = 0;
  let boxIndex = 0;
  let hasAvifBrand = false;
  let hasMediaBox = false;
  while (offset < bytes.byteLength) {
    const size32 = readUint32BigEndian(bytes, offset);
    if (size32 === undefined || offset + 8 > bytes.byteLength) return false;
    let headerSize = 8;
    let boxSize = size32;
    if (size32 === 1) {
      const high = readUint32BigEndian(bytes, offset + 8);
      const low = readUint32BigEndian(bytes, offset + 12);
      if (high !== 0 || low === undefined) return false;
      headerSize = 16;
      boxSize = low;
    } else if (size32 === 0) {
      boxSize = bytes.byteLength - offset;
    }
    if (hasAscii(bytes, offset + 4, "uuid")) headerSize += 16;
    const boxEnd = boxSize < headerSize ? undefined : boundedEnd(offset, boxSize, bytes.byteLength);
    if (boxEnd === undefined) return false;
    if (boxIndex === 0) {
      if (!hasAscii(bytes, offset + 4, "ftyp") || boxSize < headerSize + 8 || (boxSize - headerSize - 8) % 4 !== 0 ||
        !isPrintableBrand(bytes, offset + headerSize)) return false;
      for (let brandOffset = offset + headerSize; brandOffset + 4 <= boxEnd; brandOffset += brandOffset === offset + headerSize ? 8 : 4) {
        if (!isPrintableBrand(bytes, brandOffset)) return false;
        if (hasAscii(bytes, brandOffset, "avif") || hasAscii(bytes, brandOffset, "avis")) hasAvifBrand = true;
      }
    } else if (kind === "avif") {
      if (hasAscii(bytes, offset + 4, "meta") || hasAscii(bytes, offset + 4, "moov") || hasAscii(bytes, offset + 4, "mdat")) hasMediaBox = true;
    } else if (hasAscii(bytes, offset + 4, "moov") || hasAscii(bytes, offset + 4, "mdat")) {
      hasMediaBox = true;
    }
    offset = boxEnd;
    boxIndex += 1;
  }
  return boxIndex >= 2 && hasMediaBox && (kind === "avif" ? hasAvifBrand : !hasAvifBrand);
}

interface EbmlSize { readonly length: number; readonly unknown: boolean; readonly value: number }

interface EbmlId { readonly length: number; readonly value: number }

function readEbmlId(bytes: Uint8Array, offset: number): EbmlId | undefined {
  const first = bytes[offset];
  if (first === undefined || first === 0) return undefined;
  let length = 1;
  let marker = 0x80;
  while ((first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  if (length > 4 || offset + length > bytes.byteLength) return undefined;
  let value = first;
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + bytes[offset + index]!;
  }
  return { length, value };
}

function readEbmlSize(bytes: Uint8Array, offset: number): EbmlSize | undefined {
  const first = bytes[offset];
  if (first === undefined || first === 0) return undefined;
  let length = 1;
  let marker = 0x80;
  while ((first & marker) === 0) {
    marker >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > bytes.byteLength) return undefined;
  let value = first & (marker - 1);
  let unknown = value === marker - 1;
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[offset + index]!;
    if (byte !== 0xff) unknown = false;
    value = value * 256 + byte;
    if (!Number.isSafeInteger(value)) return undefined;
  }
  return { length, unknown, value };
}

function isWebm(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return false;
  const ebmlSize = readEbmlSize(bytes, 4);
  if (ebmlSize === undefined || ebmlSize.unknown) return false;
  const ebmlEnd = boundedEnd(4 + ebmlSize.length, ebmlSize.value, bytes.byteLength);
  if (ebmlEnd === undefined) return false;
  let offset = 4 + ebmlSize.length;
  let sawDocType = false;
  while (offset < ebmlEnd) {
    const id = readEbmlId(bytes, offset);
    if (id === undefined) return false;
    const size = readEbmlSize(bytes, offset + id.length);
    if (size === undefined || size.unknown) return false;
    const dataOffset = offset + id.length + size.length;
    const elementEnd = boundedEnd(dataOffset, size.value, ebmlEnd);
    if (elementEnd === undefined) return false;
    if (id.value === 0x4282) {
      if (sawDocType || size.value !== 4 || !hasAscii(bytes, dataOffset, "webm")) return false;
      sawDocType = true;
    }
    offset = elementEnd;
  }
  if (!sawDocType || !startsWith(bytes.subarray(ebmlEnd), [0x18, 0x53, 0x80, 0x67])) return false;
  const segmentSize = readEbmlSize(bytes, ebmlEnd + 4);
  if (segmentSize === undefined) return false;
  if (segmentSize.unknown) return true;
  return boundedEnd(ebmlEnd + 4 + segmentSize.length, segmentSize.value, bytes.byteLength) === bytes.byteLength;
}

const mpeg1Bitrates = [
  [],
  [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
] as const;
const mpeg2Bitrates = [
  [],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
] as const;

function isMp3(bytes: Uint8Array): boolean {
  let offset = 0;
  if (hasAscii(bytes, 0, "ID3")) {
    if (bytes.byteLength < 10 || bytes[3]! < 2 || bytes[3]! > 4 || bytes[4] === 0xff ||
      [bytes[6]!, bytes[7]!, bytes[8]!, bytes[9]!].some((byte) => (byte & 0x80) !== 0)) return false;
    const tagSize = bytes[6]! * 0x20_0000 + bytes[7]! * 0x4000 + bytes[8]! * 0x80 + bytes[9]!;
    const footerSize = bytes[3] === 4 && (bytes[5]! & 0x10) !== 0 ? 10 : 0;
    const tagEnd = boundedEnd(10, tagSize + footerSize, bytes.byteLength);
    if (tagEnd === undefined) return false;
    offset = tagEnd;
  }
  if (offset + 4 > bytes.byteLength || bytes[offset] !== 0xff || (bytes[offset + 1]! & 0xe0) !== 0xe0) return false;
  const version = (bytes[offset + 1]! >> 3) & 0x03;
  const layer = (bytes[offset + 1]! >> 1) & 0x03;
  const bitrateIndex = (bytes[offset + 2]! >> 4) & 0x0f;
  const sampleRateIndex = (bytes[offset + 2]! >> 2) & 0x03;
  if (version === 1 || layer === 0 || bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return false;
  const bitrate = (version === 3 ? mpeg1Bitrates : mpeg2Bitrates)[4 - layer]?.[bitrateIndex];
  const baseSampleRates = [44_100, 48_000, 32_000] as const;
  const divisor = version === 3 ? 1 : version === 2 ? 2 : 4;
  const sampleRate = baseSampleRates[sampleRateIndex]! / divisor;
  if (bitrate === undefined || bitrate === 0) return false;
  const padding = (bytes[offset + 2]! >> 1) & 1;
  const frameLength = layer === 3
    ? Math.floor(12 * bitrate * 1_000 / sampleRate + padding) * 4
    : Math.floor((layer === 1 && version !== 3 ? 72 : 144) * bitrate * 1_000 / sampleRate) + padding;
  return boundedEnd(offset, frameLength, bytes.byteLength) !== undefined;
}

function readInt32LittleEndian(bytes: Uint8Array, offset: number): number | undefined {
  const value = readUint32LittleEndian(bytes, offset);
  return value === undefined ? undefined : value > 0x7fff_ffff ? value - 0x1_0000_0000 : value;
}

function isOpusIdentification(packet: Uint8Array, length: number): boolean {
  const version = packet[8];
  const channels = packet[9];
  if (!hasAscii(packet, 0, "OpusHead") || version === undefined || version === 0 || version > 15 ||
    channels === undefined || channels === 0 || length < 19) return false;
  const mappingFamily = packet[18];
  if (mappingFamily === 0) return length === 19 && channels <= 2;
  if (mappingFamily === undefined || length !== 21 + channels) return false;
  const streams = packet[19]!;
  const coupledStreams = packet[20]!;
  if (streams === 0 || coupledStreams > streams || streams + coupledStreams > 255) return false;
  for (let index = 0; index < channels; index += 1) {
    const mapping = packet[21 + index]!;
    if (mapping !== 255 && mapping >= streams + coupledStreams) return false;
  }
  return true;
}

function isVorbisIdentification(packet: Uint8Array, length: number): boolean {
  if (length !== 30 || packet[0] !== 1 || !hasAscii(packet, 1, "vorbis") ||
    readUint32LittleEndian(packet, 7) !== 0 || packet[11] === 0 ||
    readUint32LittleEndian(packet, 12) === 0 || packet[29] !== 1) return false;
  const blockSizes = packet[28]!;
  const smallBlock = blockSizes & 0x0f;
  const largeBlock = blockSizes >> 4;
  return smallBlock >= 6 && largeBlock <= 13 && smallBlock <= largeBlock;
}

function isSpeexIdentification(packet: Uint8Array, length: number): boolean {
  const versionId = readInt32LittleEndian(packet, 28);
  const headerSize = readInt32LittleEndian(packet, 32);
  const rate = readInt32LittleEndian(packet, 36);
  const mode = readInt32LittleEndian(packet, 40);
  const modeVersion = readInt32LittleEndian(packet, 44);
  const channels = readInt32LittleEndian(packet, 48);
  const bitrate = readInt32LittleEndian(packet, 52);
  const frameSize = readInt32LittleEndian(packet, 56);
  const vbr = readInt32LittleEndian(packet, 60);
  const framesPerPacket = readInt32LittleEndian(packet, 64);
  const extraHeaders = readInt32LittleEndian(packet, 68);
  return length === 80 && hasAscii(packet, 0, "Speex   ") &&
    versionId === 1 && headerSize === 80 && rate !== undefined && rate > 0 &&
    mode !== undefined && mode >= 0 && mode <= 2 && modeVersion !== undefined && modeVersion >= 0 &&
    channels !== undefined && channels > 0 && channels <= 2 &&
    bitrate !== undefined && (bitrate === -1 || bitrate > 0) &&
    frameSize !== undefined && frameSize > 0 && (vbr === 0 || vbr === 1) &&
    framesPerPacket !== undefined && framesPerPacket > 0 &&
    extraHeaders !== undefined && extraHeaders >= 0 &&
    readInt32LittleEndian(packet, 72) === 0 && readInt32LittleEndian(packet, 76) === 0;
}

function isFlacIdentification(packet: Uint8Array, length: number): boolean {
  const headerPackets = readUint16BigEndian(packet, 7);
  const metadataLength = packet[14] === undefined ? undefined :
    packet[14]! * 0x10000 + packet[15]! * 0x100 + packet[16]!;
  const minimumBlockSize = readUint16BigEndian(packet, 17);
  const maximumBlockSize = readUint16BigEndian(packet, 19);
  const sampleRate = packet[27] === undefined ? 0 :
    packet[27]! * 0x1000 + packet[28]! * 0x10 + (packet[29]! >> 4);
  return length === 51 && packet[0] === 0x7f && hasAscii(packet, 1, "FLAC") &&
    packet[5] === 1 && packet[6] === 0 && headerPackets !== undefined && headerPackets > 0 &&
    hasAscii(packet, 9, "fLaC") && packet[13] === 0 && metadataLength === 34 &&
    minimumBlockSize !== undefined && minimumBlockSize >= 16 &&
    maximumBlockSize !== undefined && maximumBlockSize >= minimumBlockSize &&
    sampleRate > 0;
}

function isOggAudioIdentification(packet: Uint8Array, length: number): boolean {
  return isOpusIdentification(packet, length) ||
    isVorbisIdentification(packet, length) ||
    isSpeexIdentification(packet, length) ||
    isFlacIdentification(packet, length);
}

function isOgg(bytes: Uint8Array): boolean {
  let offset = 0;
  let pages = 0;
  let serial: number | undefined;
  let priorPageContinues = false;
  let sawEos = false;
  let firstPacketLength = 0;
  let firstPacketComplete = false;
  const firstPacketPrefix = new Uint8Array(276);
  while (offset < bytes.byteLength) {
    if (sawEos) return false;
    if (!hasAscii(bytes, offset, "OggS") || bytes[offset + 4] !== 0 || offset + 27 > bytes.byteLength) return false;
    const headerType = bytes[offset + 5]!;
    const continued = (headerType & 0x01) !== 0;
    const bos = (headerType & 0x02) !== 0;
    const pageSerial = readUint32LittleEndian(bytes, offset + 14);
    const sequence = readUint32LittleEndian(bytes, offset + 18);
    if ((headerType & ~0x07) !== 0 || pageSerial === undefined || sequence === undefined) return false;
    if (pages === 0) {
      if (!bos || continued || sequence !== 0) return false;
      serial = pageSerial;
    } else if (bos || pageSerial !== serial || sequence !== pages || continued !== priorPageContinues) {
      return false;
    }
    const segmentCount = bytes[offset + 26]!;
    if (continued && segmentCount === 0) return false;
    const bodyOffset = offset + 27 + segmentCount;
    if (bodyOffset > bytes.byteLength) return false;
    let bodyLength = 0;
    for (let index = 0; index < segmentCount; index += 1) bodyLength += bytes[offset + 27 + index]!;
    const pageEnd = boundedEnd(bodyOffset, bodyLength, bytes.byteLength);
    if (pageEnd === undefined) return false;
    let bodyCursor = bodyOffset;
    for (let index = 0; index < segmentCount; index += 1) {
      const lace = bytes[offset + 27 + index]!;
      if (pages === 0 && !firstPacketComplete) {
        const copyOffset = Math.min(firstPacketLength, firstPacketPrefix.byteLength);
        const copied = Math.min(lace, firstPacketPrefix.byteLength - copyOffset);
        if (copied > 0) firstPacketPrefix.set(bytes.subarray(bodyCursor, bodyCursor + copied), copyOffset);
        firstPacketLength += lace;
        if (!Number.isSafeInteger(firstPacketLength)) return false;
        if (lace < 255) {
          if (!isOggAudioIdentification(firstPacketPrefix, firstPacketLength)) return false;
          firstPacketComplete = true;
          if (isOpusIdentification(firstPacketPrefix, firstPacketLength) && index !== segmentCount - 1) return false;
        }
      }
      bodyCursor += lace;
    }
    if (pages === 0 && !firstPacketComplete) return false;
    priorPageContinues = segmentCount > 0 && bytes[offset + 26 + segmentCount] === 255;
    sawEos = (headerType & 0x04) !== 0;
    if (sawEos && priorPageContinues) return false;
    offset = pageEnd;
    pages += 1;
  }
  return pages > 0 && firstPacketComplete && sawEos;
}

function isWav(bytes: Uint8Array): boolean {
  const riffSize = readUint32LittleEndian(bytes, 4);
  if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WAVE") || riffSize !== bytes.byteLength - 8) return false;
  let offset = 12;
  let sawFormat = false;
  let sawData = false;
  while (offset < bytes.byteLength) {
    const length = readUint32LittleEndian(bytes, offset + 4);
    if (length === undefined) return false;
    const dataOffset = offset + 8;
    const dataEnd = boundedEnd(dataOffset, length, bytes.byteLength);
    const chunkEnd = dataEnd === undefined ? undefined : boundedEnd(dataEnd, length % 2, bytes.byteLength);
    if (chunkEnd === undefined) return false;
    if (hasAscii(bytes, offset, "fmt ")) {
      const format = readUint16LittleEndian(bytes, dataOffset);
      const channels = readUint16LittleEndian(bytes, dataOffset + 2);
      const sampleRate = readUint32LittleEndian(bytes, dataOffset + 4);
      const byteRate = readUint32LittleEndian(bytes, dataOffset + 8);
      const blockAlign = readUint16LittleEndian(bytes, dataOffset + 12);
      const bitsPerSample = readUint16LittleEndian(bytes, dataOffset + 14);
      if (sawFormat || length < 16 || format === undefined || format === 0 || channels === undefined || channels === 0 ||
        sampleRate === undefined || sampleRate === 0 || byteRate === undefined || byteRate === 0 ||
        blockAlign === undefined || blockAlign === 0 || bitsPerSample === undefined || bitsPerSample === 0) return false;
      sawFormat = true;
    } else if (hasAscii(bytes, offset, "data")) {
      sawData = true;
    }
    offset = chunkEnd;
  }
  return offset === bytes.byteLength && sawFormat && sawData;
}

/** Reuses the actual bundle parser for immutable style font/reference sources. */
export function validateStyleSourceBinary(mediaType: string, bytes: Uint8Array): void {
  if (mediaType !== "font/woff" && mediaType !== "font/woff2" && mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "image/webp") {
    throw new TypeError("Unsupported style source media type");
  }
  assertMediaConsistency({ mediaType }, bytes);
}

function assertMediaConsistency(record: Pick<TemplateFileRecord, "mediaType">, bytes: Uint8Array): void {
  switch (record.mediaType) {
    case "image/avif":
      if (!isIsoBmff(bytes, "avif")) throw new TypeError("Invalid AVIF blob");
      break;
    case "image/png":
      if (!isPng(bytes)) throw new TypeError("Invalid PNG blob");
      break;
    case "image/jpeg":
      if (!isJpeg(bytes)) throw new TypeError("Invalid JPEG blob");
      break;
    case "image/webp":
      if (!isWebp(bytes)) throw new TypeError("Invalid WebP blob");
      break;
    case "font/woff":
      if (!isWoff(bytes)) throw new TypeError("Invalid WOFF blob");
      break;
    case "font/woff2":
      if (!isWoff2(bytes)) throw new TypeError("Invalid WOFF2 blob");
      break;
    case "video/mp4":
      if (!isIsoBmff(bytes, "mp4")) throw new TypeError("Invalid MP4 blob");
      break;
    case "video/webm":
      if (!isWebm(bytes)) throw new TypeError("Invalid WebM blob");
      break;
    case "audio/mpeg":
      if (!isMp3(bytes)) throw new TypeError("Invalid MP3 blob");
      break;
    case "audio/ogg":
      if (!isOgg(bytes)) throw new TypeError("Invalid Ogg blob");
      break;
    case "audio/wav":
      if (!isWav(bytes)) throw new TypeError("Invalid WAV blob");
      break;
    case "image/svg+xml":
      throw new TypeError("Active SVG template assets are not supported");
    case "text/css":
    case "text/html":
      decodeText(bytes, record.mediaType);
      break;
  }
}

function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value !== null && typeof value === "object" && !ArrayBuffer.isView(value) && !seen.has(value)) {
    seen.add(value);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if ("value" in descriptor) {
        deepFreeze(descriptor.value, seen);
      }
    }
    Object.freeze(value);
  }
  return value;
}

function collectDependencies(
  manifest: TemplateBundleManifestV1,
  loadedFiles: readonly LoadedTemplateFileContents[],
): readonly LogicalPath[] {
  const fileRecords = manifest.files;
  const loadedByPath = new Map(loadedFiles.map((contents) => [contents.file.path, contents]));
  const contentPaths = manifest.files
    .filter((file) => file.mediaType === "text/css" || file.mediaType === "text/html")
    .map((file) => file.path)
    .sort(compareUtf8Path);
  const orderedPaths = [manifest.entry, ...contentPaths.filter((path) => path !== manifest.entry)];
  const seen = new Set<LogicalPath>();
  const dependencies: LogicalPath[] = [];
  for (const path of orderedPaths) {
    const file = loadedByPath.get(path);
    if (file === undefined) {
      throw new TypeError(`Missing loaded logical file: ${path}`);
    }
    const source = decodeText(file.bytes, file.file.mediaType);
    const current = file.file.mediaType === "text/html"
      ? validateTemplateHtml(source, fileRecords, path)
      : validateTemplateCss(source, fileRecords, path);
    for (const dependency of current) {
      if (!seen.has(dependency)) {
        seen.add(dependency);
        dependencies.push(dependency);
      }
    }
  }
  return Object.freeze(dependencies);
}

/**
 * Reads immutable manifests from
 * templates/builtin/<bundleId>/<version>/<digest>/manifest.json beneath the
 * configured resources root. Returned values contain logical names only.
 */
export class ImmutableTemplateBundleLoader {
  readonly #blobStore: ContentAddressedBlobStore;
  readonly #resourcesRoot: string;

  constructor(resourcesRoot: string) {
    this.#resourcesRoot = pinResourcesRoot(resourcesRoot);
    this.#blobStore = new ContentAddressedBlobStore(this.#resourcesRoot);
  }

  async load(
    bundleId: string,
    version: string,
    digest: string,
    signal?: AbortSignal,
  ): Promise<LoadedTemplateBundle> {
    validateLookup(bundleId, version, digest);
    checkAbort(signal);
    const manifestFile = await openPinnedFile(
      this.#resourcesRoot,
      ["templates", "builtin", bundleId, version, digest, "manifest.json"],
      MAX_TEMPLATE_MANIFEST_BYTES,
      undefined,
      signal,
    );
    let manifest: TemplateBundleManifestV1;
    try {
      checkAbort(signal);
      const input: unknown = JSON.parse(decodeText(manifestFile.bytes, "Template manifest"));
      manifest = parseTemplateManifest(input);
      if (manifest.id !== bundleId || manifest.version !== version || manifest.digest !== digest) {
        throw new TypeError("Template manifest identity does not match immutable lookup");
      }
      if ((await computeTemplateBundleDigest(manifest)) !== digest) {
        throw new TypeError("Template manifest digest does not match its records");
      }
      checkAbort(signal);
    } finally {
      await manifestFile.close();
    }

    let totalBytes = 0;
    for (const record of manifest.files) {
      if (!Number.isSafeInteger(record.size) || record.size > MAX_TEMPLATE_BLOB_BYTES) {
        throw new TypeError("Template file exceeds the byte budget");
      }
      totalBytes += record.size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_TEMPLATE_BUNDLE_BYTES) {
        throw new TypeError("Template bundle exceeds the byte budget");
      }
    }

    const loadedFiles: LoadedTemplateFileContents[] = [];
    for (const record of manifest.files) {
      checkAbort(signal);
      const blob = await this.#blobStore.openVerified(record.sha256, record.size, signal);
      try {
        checkAbort(signal);
        assertMediaConsistency(record, blob.bytes);
        const bytes = new Uint8Array(blob.bytes);
        const readBytes = Object.freeze(() => new Uint8Array(bytes));
        const file = Object.freeze({
          license: record.license,
          mediaType: record.mediaType,
          path: record.path,
          readBytes,
          sha256: record.sha256,
          size: record.size,
        });
        loadedFiles.push({ bytes, file });
      } finally {
        await blob.close();
      }
    }
    if (loadedFiles.length !== manifest.files.length) {
      throw new TypeError("Template manifest records were not loaded exhaustively");
    }
    checkAbort(signal);
    return deepFreeze({
      dependencies: collectDependencies(manifest, loadedFiles),
      files: loadedFiles.map(({ file }) => file),
      manifest,
    });
  }
}
