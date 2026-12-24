import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { computeTemplateBundleDigest } from "@onepix/resources";
import {
  BundleStorageError,
  ContentAddressedBlobStore,
  ImmutableTemplateCatalog,
  ImmutableTemplateBundleLoader,
  MAX_TEMPLATE_BLOB_BYTES,
} from "@onepix/resources/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TemplateFileRecord } from "../src/template-bundle/schema.js";
import { minimalBundleManifest } from "./fixtures/minimal-bundle.js";

const fsAudit = vi.hoisted(() => ({
  abortAfterReadPath: undefined as string | undefined,
  abortController: undefined as AbortController | undefined,
  afterRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterReadPath: undefined as string | undefined,
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined,
  beforeOpenPath: undefined as string | undefined,
  closeAttempts: [] as string[],
  closeFailures: new Map<string, number>(),
  corruptFirstReadPath: undefined as string | undefined,
  forceCloses: new Map<string, () => Promise<void>>(),
  operations: [] as Array<{ flags?: number; kind: "close" | "open"; path: string }>,
  persistentCloseFailures: new Set<string>(),
  readCalls: 0,
  readFileCalls: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (fsAudit.beforeOpen !== undefined && fsAudit.beforeOpenPath === path) {
        const callback = fsAudit.beforeOpen;
        fsAudit.beforeOpen = undefined;
        fsAudit.beforeOpenPath = undefined;
        await callback(path);
      }
      const handle = await actual.open(...args);
      fsAudit.operations.push({ flags: Number(args[1]), kind: "open", path });
      const originalClose = handle.close.bind(handle);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      const forceClose = async () => {
        await originalClose();
        fsAudit.operations.push({ kind: "close", path });
        fsAudit.forceCloses.delete(path);
      };
      fsAudit.forceCloses.set(path, forceClose);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            fsAudit.closeAttempts.push(path);
            const failuresRemaining = fsAudit.closeFailures.get(path) ?? 0;
            if (failuresRemaining > 0) {
              fsAudit.closeFailures.set(path, failuresRemaining - 1);
              throw new Error("Injected first close failure");
            }
            if (fsAudit.persistentCloseFailures.has(path)) {
              throw new Error("Injected persistent close failure");
            }
            await forceClose();
          },
        },
        read: {
          configurable: true,
          value: async (
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: number,
          ) => {
            fsAudit.readCalls += 1;
            const result = await originalRead(buffer, offset, length, position);
            if (fsAudit.corruptFirstReadPath === path && result.bytesRead > 0) {
              fsAudit.corruptFirstReadPath = undefined;
              buffer[offset] = buffer[offset]! ^ 0xff;
            }
            if (fsAudit.afterRead !== undefined && fsAudit.afterReadPath === path) {
              const callback = fsAudit.afterRead;
              fsAudit.afterRead = undefined;
              fsAudit.afterReadPath = undefined;
              await callback(path);
            }
            if (fsAudit.abortAfterReadPath === path) {
              fsAudit.abortAfterReadPath = undefined;
              fsAudit.abortController?.abort();
            }
            return result;
          },
        },
        readFile: {
          configurable: true,
          value: async (...args: Parameters<typeof handle.readFile>) => {
            fsAudit.readFileCalls += 1;
            return originalReadFile(...args);
          },
        },
      });
      return handle;
    },
  };
});

const BUNDLE_ID = "onepix.1080x1920.image-default";
const VERSION = "1.0.0";
const MAX_TEMPLATE_BUNDLE_BYTES = 96 * 1_024 * 1_024;

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function blobPath(root: string, digest: string): string {
  return join(root, "templates", "blobs", "sha256", digest.slice(0, 2), digest);
}

async function put(path: string, bytes: Uint8Array | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

async function writeBundle(root: string, overrides: Record<string, unknown> = {}) {
  const contents = new Map<string, Uint8Array>([
    [
      "index.html",
      Buffer.from(
        "<!doctype html><link rel='stylesheet' href='styles/base.css'><main data-onepix-field='title'><img src='assets/cover.png'></main>",
      ),
    ],
    ["styles/base.css", Buffer.from("@font-face{font-family:Local;src:url(../fonts/local.woff2)}")],
    ["assets/cover.png", minimalPng()],
    ["fonts/local.woff2", minimalWoff2()],
    ["unused.webp", minimalWebp()],
  ]);
  const mediaTypes = new Map<string, "font/woff2" | "image/png" | "image/webp" | "text/css" | "text/html">([
    ["index.html", "text/html"],
    ["styles/base.css", "text/css"],
    ["assets/cover.png", "image/png"],
    ["fonts/local.woff2", "font/woff2"],
    ["unused.webp", "image/webp"],
  ] as const);
  const files = [...contents].map(([path, bytes]) => ({
    license: "Apache-2.0",
    mediaType: mediaTypes.get(path)!,
    path,
    sha256: sha256(bytes),
    size: bytes.byteLength,
  }));
  const base = minimalBundleManifest({
    assets: [{ path: "assets/cover.png", role: "decoration" }],
    files,
    fonts: [{ family: "Local", path: "fonts/local.woff2", style: "normal", weight: 400 }],
  });
  const candidate = { ...base, ...overrides, digest: undefined };
  const digest = await computeTemplateBundleDigest(candidate);
  const manifest = { ...candidate, digest };

  for (const record of files) {
    await put(blobPath(root, record.sha256), contents.get(record.path)!);
  }
  const manifestPath = join(
    root,
    "templates",
    "builtin",
    BUNDLE_ID,
    VERSION,
    digest,
    "manifest.json",
  );
  await put(manifestPath, `${JSON.stringify(manifest)}\n`);
  return { contents, digest, files, manifest, manifestPath };
}

async function writeCatalogBundle(root: string, overrides: Record<string, unknown> = {}) {
  const fixture = await writeBundle(root, overrides);
  const target = join(
    root,
    "templates",
    "builtin",
    fixture.manifest.id,
    fixture.manifest.version,
    fixture.digest,
  );
  const source = dirname(fixture.manifestPath);
  if (source !== target) {
    await mkdir(dirname(target), { recursive: true });
    await rename(source, target);
  }
  return { ...fixture, manifestPath: join(target, "manifest.json") };
}

function expectAllOpenedHandlesClosed(): void {
  const opens = fsAudit.operations.filter(({ kind }) => kind === "open").length;
  const closes = fsAudit.operations.filter(({ kind }) => kind === "close").length;
  expect(closes).toBe(opens);
}

function uint32BigEndian(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function uint32LittleEndian(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function isoBmffBox(type: string, payload = Buffer.alloc(0)): Buffer {
  return Buffer.concat([uint32BigEndian(payload.byteLength + 8), Buffer.from(type), payload]);
}

function minimalIsoBmff(majorBrand: string, mediaBox: "mdat" | "meta"): Uint8Array {
  return Buffer.concat([
    isoBmffBox("ftyp", Buffer.concat([Buffer.from(majorBrand), Buffer.alloc(4), Buffer.from(majorBrand)])),
    isoBmffBox(mediaBox),
  ]);
}

function minimalPng(): Uint8Array {
  const chunk = (type: string, payload: Uint8Array) => Buffer.concat([
    uint32BigEndian(payload.byteLength),
    Buffer.from(type),
    payload,
    Buffer.alloc(4),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function minimalJpeg(): Uint8Array {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

function minimalWebp(): Uint8Array {
  const payload = Buffer.from([0x10, 0, 0, 0x9d, 0x01, 0x2a, 0x01, 0, 0x01, 0]);
  return Buffer.concat([
    Buffer.from("RIFF"),
    uint32LittleEndian(4 + 8 + payload.byteLength),
    Buffer.from("WEBPVP8 "),
    uint32LittleEndian(payload.byteLength),
    payload,
  ]);
}

interface WoffTableFixture {
  readonly data: Uint8Array;
  readonly originalLength?: number;
  readonly tag: string;
}

interface WoffFixtureOptions {
  readonly directoryOrder?: readonly number[];
  readonly metadata?: Uint8Array;
  readonly privateData?: Uint8Array;
  readonly tables?: readonly WoffTableFixture[];
}

function woffFixture(options: WoffFixtureOptions = {}): Uint8Array {
  const tables: readonly WoffTableFixture[] = options.tables ?? [{ data: Buffer.alloc(4), tag: "head" }];
  const directoryOrder = options.directoryOrder ?? tables.map((_table, index) => index);
  const directoryEnd = 44 + tables.length * 20;
  const tableOffsets: number[] = [];
  let cursor = align4(directoryEnd);
  for (const table of tables) {
    tableOffsets.push(cursor);
    cursor = align4(cursor + table.data.byteLength);
  }
  const metadata = options.metadata ?? Buffer.alloc(0);
  const metadataOffset = metadata.byteLength === 0 ? 0 : cursor;
  if (metadataOffset !== 0) cursor = metadataOffset + metadata.byteLength;
  const privateData = options.privateData ?? Buffer.alloc(0);
  const privateOffset = privateData.byteLength === 0 ? 0 : align4(cursor);
  if (privateOffset !== 0) cursor = privateOffset + privateData.byteLength;

  const bytes = Buffer.alloc(cursor);
  bytes.write("wOFF", 0);
  bytes.writeUInt32BE(0x0001_0000, 4);
  bytes.writeUInt32BE(bytes.byteLength, 8);
  bytes.writeUInt16BE(tables.length, 12);
  bytes.writeUInt32BE(
    12 + tables.length * 16 + tables.reduce((size, table) => size + align4(table.originalLength ?? table.data.byteLength), 0),
    16,
  );
  bytes.writeUInt32BE(metadataOffset, 24);
  bytes.writeUInt32BE(metadata.byteLength, 28);
  bytes.writeUInt32BE(metadata.byteLength, 32);
  bytes.writeUInt32BE(privateOffset, 36);
  bytes.writeUInt32BE(privateData.byteLength, 40);
  directoryOrder.forEach((tableIndex, directoryIndex) => {
    const table = tables[tableIndex]!;
    const entry = 44 + directoryIndex * 20;
    bytes.write(table.tag, entry);
    bytes.writeUInt32BE(tableOffsets[tableIndex]!, entry + 4);
    bytes.writeUInt32BE(table.data.byteLength, entry + 8);
    bytes.writeUInt32BE(table.originalLength ?? table.data.byteLength, entry + 12);
  });
  tables.forEach((table, index) => bytes.set(table.data, tableOffsets[index]));
  if (metadataOffset !== 0) bytes.set(metadata, metadataOffset);
  if (privateOffset !== 0) bytes.set(privateData, privateOffset);
  return bytes;
}

function minimalWoff(): Uint8Array {
  return woffFixture();
}

function encodeBase128(value: number): Uint8Array {
  const encoded = [value & 0x7f];
  for (let remaining = Math.floor(value / 128); remaining > 0; remaining = Math.floor(remaining / 128)) {
    encoded.unshift((remaining & 0x7f) | 0x80);
  }
  return Buffer.from(encoded);
}

interface Woff2TableFixture {
  readonly explicitTag?: string;
  readonly originalLength?: number;
  readonly tagIndex: number;
  readonly transformLength?: number;
  readonly transformVersion?: number;
}

function woff2Directory(tables: readonly Woff2TableFixture[]): Uint8Array {
  return Buffer.concat(tables.flatMap((table) => [
    Buffer.from([table.tagIndex | ((table.transformVersion ?? 0) << 6)]),
    ...(table.tagIndex === 63 ? [Buffer.from(table.explicitTag ?? "test")] : []),
    encodeBase128(table.originalLength ?? 1),
    ...(table.transformLength === undefined ? [] : [encodeBase128(table.transformLength)]),
  ]));
}

function woff2Fixture(tables: readonly Woff2TableFixture[]): Uint8Array {
  const directory = woff2Directory(tables);
  const compressedData = Buffer.from([0]);
  const bytes = Buffer.concat([Buffer.alloc(48), directory, compressedData]);
  bytes.write("wOF2", 0);
  bytes.writeUInt32BE(0x0001_0000, 4);
  bytes.writeUInt32BE(bytes.byteLength, 8);
  bytes.writeUInt16BE(tables.length, 12);
  bytes.writeUInt32BE(
    12 + tables.length * 16 + tables.reduce((size, table) => size + align4(table.originalLength ?? 1), 0),
    16,
  );
  bytes.writeUInt32BE(compressedData.byteLength, 20);
  return bytes;
}

function minimalWoff2(): Uint8Array {
  return woff2Fixture([{ tagIndex: 1 }]);
}

function sparseWoff2Header(size: number): Uint8Array {
  const bytes = Buffer.alloc(50);
  bytes.write("wOF2", 0);
  bytes.writeUInt32BE(0x0001_0000, 4);
  bytes.writeUInt32BE(size, 8);
  bytes.writeUInt16BE(1, 12);
  bytes.writeUInt32BE(32, 16);
  bytes.writeUInt32BE(size - bytes.byteLength, 20);
  bytes[48] = 0x01;
  bytes[49] = 0x01;
  return bytes;
}

function sha256ZeroPadded(prefix: Uint8Array, size: number): string {
  const hash = createHash("sha256").update(prefix);
  const zeros = Buffer.alloc(64 * 1_024);
  for (let remaining = size - prefix.byteLength; remaining > 0; remaining -= zeros.byteLength) {
    hash.update(zeros.subarray(0, Math.min(remaining, zeros.byteLength)));
  }
  return hash.digest("hex");
}

async function writeSparseWoff2(root: string, size: number): Promise<string> {
  const header = sparseWoff2Header(size);
  const digest = sha256ZeroPadded(header, size);
  const path = blobPath(root, digest);
  await put(path, header);
  await truncate(path, size);
  return digest;
}

function encode255Uint16(value: number): Uint8Array {
  if (value < 253) return Buffer.from([value]);
  if (value <= 505) return Buffer.from([255, value - 253]);
  if (value <= 761) return Buffer.from([254, value - 506]);
  return Buffer.from([253, value >> 8, value & 0xff]);
}

interface Woff2CollectionOptions {
  readonly fontEntries?: readonly { readonly flavor?: number; readonly indices: readonly number[] }[];
  readonly globalNumTables?: number;
  readonly numFonts?: number;
  readonly tableEntries?: readonly Woff2TableFixture[];
  readonly version?: number;
}

function minimalWoff2Collection(options: Woff2CollectionOptions = {}): Uint8Array {
  const globalNumTables = options.tableEntries?.length ?? options.globalNumTables ?? 2;
  const fontEntries = options.fontEntries ?? [{ indices: [0, 1] }];
  const tableDirectory = options.tableEntries === undefined ? Buffer.alloc(globalNumTables * 2) : woff2Directory(options.tableEntries);
  if (options.tableEntries === undefined) {
    for (let index = 0; index < globalNumTables; index += 1) {
      tableDirectory[index * 2] = 0x01;
      tableDirectory[index * 2 + 1] = 0x01;
    }
  }
  const collectionDirectory = Buffer.concat([
    uint32BigEndian(options.version ?? 0x0001_0000),
    encode255Uint16(options.numFonts ?? fontEntries.length),
    ...fontEntries.flatMap(({ flavor = 0x0001_0000, indices }) => [
      encode255Uint16(indices.length),
      uint32BigEndian(flavor),
      ...indices.map(encode255Uint16),
    ]),
  ]);
  const bytes = Buffer.concat([
    Buffer.alloc(48),
    tableDirectory,
    collectionDirectory,
    Buffer.from([0]),
  ]);
  bytes.write("wOF2", 0);
  bytes.write("ttcf", 4);
  bytes.writeUInt32BE(bytes.byteLength, 8);
  bytes.writeUInt16BE(globalNumTables, 12);
  bytes.writeUInt32BE(12 + globalNumTables * 16, 16);
  bytes.writeUInt32BE(1, 20);
  return bytes;
}

function align4(value: number): number {
  return Math.ceil(value / 4) * 4;
}

interface Woff2OptionalBlockOptions {
  readonly metadata?: Uint8Array;
  readonly metadataOffset?: number;
  readonly privateData?: Uint8Array;
  readonly privateOffset?: number;
  readonly trailingBytes?: number;
}

function woff2CollectionWithOptionalBlocks(options: Woff2OptionalBlockOptions = {}): Uint8Array {
  const base = minimalWoff2Collection();
  const metadata = options.metadata ?? Buffer.from([1]);
  const metadataOffset = options.metadataOffset ?? (metadata.byteLength === 0 ? 0 : align4(base.byteLength));
  const privateData = options.privateData ?? Buffer.from([2]);
  const priorEnd = metadataOffset === 0 ? base.byteLength : metadataOffset + metadata.byteLength;
  const privateOffset = options.privateOffset ?? (privateData.byteLength === 0 ? 0 : align4(priorEnd));
  const bytes = Buffer.alloc(Math.max(
    base.byteLength,
    metadataOffset + metadata.byteLength,
    privateOffset + privateData.byteLength,
  ) + (options.trailingBytes ?? 0));
  bytes.set(base);
  if (metadataOffset !== 0) bytes.set(metadata, metadataOffset);
  if (privateOffset !== 0) bytes.set(privateData, privateOffset);
  bytes.writeUInt32BE(bytes.byteLength, 8);
  bytes.writeUInt32BE(metadataOffset, 28);
  bytes.writeUInt32BE(metadata.byteLength, 32);
  bytes.writeUInt32BE(metadata.byteLength, 36);
  bytes.writeUInt32BE(privateOffset, 40);
  bytes.writeUInt32BE(privateData.byteLength, 44);
  return bytes;
}

function minimalWebm(): Uint8Array {
  return webmWithHeader(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
}

function webmWithHeader(header: Uint8Array, headerSize = 0x80 | header.byteLength): Uint8Array {
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, headerSize]),
    header,
    Buffer.from([0x18, 0x53, 0x80, 0x67, 0x80]),
  ]);
}

function minimalMp3(): Uint8Array {
  const bytes = Buffer.alloc(417);
  bytes.set([0xff, 0xfb, 0x90, 0x00]);
  return bytes;
}

function oggPage(packet: Uint8Array, headerType = 0x06, sequence = 0, serial = 1): Uint8Array {
  const lacing: number[] = [];
  for (let remaining = packet.byteLength; remaining >= 255; remaining -= 255) lacing.push(255);
  lacing.push(packet.byteLength % 255);
  return oggPageWithLacing(packet, lacing, headerType, sequence, serial);
}

function oggPageWithLacing(
  body: Uint8Array,
  lacing: readonly number[],
  headerType: number,
  sequence: number,
  serial = 1,
): Uint8Array {
  const bytes = Buffer.alloc(27 + lacing.length + body.byteLength);
  bytes.write("OggS", 0);
  bytes[5] = headerType;
  bytes.writeUInt32LE(serial, 14);
  bytes.writeUInt32LE(sequence, 18);
  bytes[26] = lacing.length;
  bytes.set(lacing, 27);
  bytes.set(body, 27 + lacing.length);
  return bytes;
}

function opusIdentification(): Uint8Array {
  const packet = Buffer.alloc(19);
  packet.write("OpusHead", 0);
  packet[8] = 1;
  packet[9] = 2;
  packet.writeUInt16LE(312, 10);
  packet.writeUInt32LE(48_000, 12);
  return packet;
}

function vorbisIdentification(): Uint8Array {
  const packet = Buffer.alloc(30);
  packet[0] = 1;
  packet.write("vorbis", 1);
  packet[11] = 2;
  packet.writeUInt32LE(48_000, 12);
  packet[28] = 0xb8;
  packet[29] = 1;
  return packet;
}

function speexIdentification(): Uint8Array {
  const packet = Buffer.alloc(80);
  packet.write("Speex   ", 0);
  packet.write("speex-1.2rc1", 8);
  packet.writeInt32LE(1, 28);
  packet.writeInt32LE(80, 32);
  packet.writeInt32LE(16_000, 36);
  packet.writeInt32LE(1, 40);
  packet.writeInt32LE(4, 44);
  packet.writeInt32LE(1, 48);
  packet.writeInt32LE(-1, 52);
  packet.writeInt32LE(320, 56);
  packet.writeInt32LE(1, 64);
  return packet;
}

function flacIdentification(): Uint8Array {
  const packet = Buffer.alloc(51);
  packet[0] = 0x7f;
  packet.write("FLAC", 1);
  packet[5] = 1;
  packet.writeUInt16BE(1, 7);
  packet.write("fLaC", 9);
  packet.writeUIntBE(34, 14, 3);
  packet.writeUInt16BE(16, 17);
  packet.writeUInt16BE(16, 19);
  packet[27] = 0x0a;
  packet[28] = 0xc4;
  packet[29] = 0x42;
  packet[30] = 0xf0;
  return packet;
}

function minimalOgg(): Uint8Array {
  return oggPage(opusIdentification());
}

function minimalWav(): Uint8Array {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(8_000, 4);
  fmt.writeUInt32LE(8_000, 8);
  fmt.writeUInt16LE(1, 12);
  fmt.writeUInt16LE(8, 14);
  const body = Buffer.concat([
    Buffer.from("WAVEfmt "),
    uint32LittleEndian(fmt.byteLength),
    fmt,
    Buffer.from("data"),
    uint32LittleEndian(1),
    Buffer.from([0, 0]),
  ]);
  return Buffer.concat([Buffer.from("RIFF"), uint32LittleEndian(body.byteLength), body]);
}

const structuralMediaVectors = [
  ["PNG", "media/sample.png", "image/png", minimalPng(), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["JPEG", "media/sample.jpg", "image/jpeg", minimalJpeg(), Buffer.from([0xff, 0xd8, 0xff])],
  ["WebP", "media/sample.webp", "image/webp", minimalWebp(), Buffer.from("RIFFxxxxWEBP")],
  ["WOFF", "media/sample.woff", "font/woff", minimalWoff(), Buffer.from("wOFF")],
  ["WOFF2", "media/sample.woff2", "font/woff2", minimalWoff2(), Buffer.from("wOF2")],
  ["AVIF", "media/sample.avif", "image/avif", minimalIsoBmff("avif", "meta"), minimalIsoBmff("avif", "meta").slice(0, 20)],
  ["MP4", "media/sample.mp4", "video/mp4", minimalIsoBmff("isom", "mdat"), minimalIsoBmff("isom", "mdat").slice(0, 20)],
  ["WebM", "media/sample.webm", "video/webm", minimalWebm(), Buffer.from([0x1a, 0x45, 0xdf, 0xa3])],
  ["MP3", "media/sample.mp3", "audio/mpeg", minimalMp3(), Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0])],
  ["Ogg", "media/sample.ogg", "audio/ogg", minimalOgg(), Buffer.from([0x4f, 0x67, 0x67, 0x53, 0])],
  ["WAV", "media/sample.wav", "audio/wav", minimalWav(), Buffer.from([0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])],
] as const;

async function writeMediaBundle(
  root: string,
  path: string,
  mediaType: TemplateFileRecord["mediaType"],
  mediaBytes: Uint8Array,
): Promise<string> {
  const contents = new Map<string, Uint8Array>([
    ["index.html", Buffer.from("<!doctype html><main></main>")],
    [path, mediaBytes],
  ]);
  const files: TemplateFileRecord[] = [...contents].map(([logicalPath, bytes]) => ({
    license: "Apache-2.0",
    mediaType: logicalPath === "index.html" ? "text/html" : mediaType,
    path: logicalPath as TemplateFileRecord["path"],
    sha256: sha256(bytes),
    size: bytes.byteLength,
  }));
  const base = minimalBundleManifest({ assets: [], files, fonts: [] });
  const candidate = { ...base, digest: undefined };
  const digest = await computeTemplateBundleDigest(candidate);
  const manifest = { ...candidate, digest };
  for (const record of files) {
    await put(blobPath(root, record.sha256), contents.get(record.path)!);
  }
  await put(
    join(root, "templates", "builtin", BUNDLE_ID, VERSION, digest, "manifest.json"),
    `${JSON.stringify(manifest)}\n`,
  );
  return digest;
}

async function writeManifest(root: string, files: readonly TemplateFileRecord[]): Promise<string> {
  const base = minimalBundleManifest({ assets: [], files, fonts: [] });
  const candidate = { ...base, digest: undefined };
  const digest = await computeTemplateBundleDigest(candidate);
  await put(
    join(root, "templates", "builtin", BUNDLE_ID, VERSION, digest, "manifest.json"),
    `${JSON.stringify({ ...candidate, digest })}\n`,
  );
  return digest;
}

describe("immutable template bundle loading", () => {
  let root = "";

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "onepix-bundles-")));
    fsAudit.abortAfterReadPath = undefined;
    fsAudit.abortController = undefined;
    fsAudit.afterRead = undefined;
    fsAudit.afterReadPath = undefined;
    fsAudit.beforeOpen = undefined;
    fsAudit.beforeOpenPath = undefined;
    fsAudit.closeAttempts.length = 0;
    fsAudit.closeFailures.clear();
    fsAudit.corruptFirstReadPath = undefined;
    fsAudit.operations.length = 0;
    fsAudit.persistentCloseFailures.clear();
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
  });

  afterEach(async () => {
    fsAudit.persistentCloseFailures.clear();
    await Promise.allSettled([...fsAudit.forceCloses.values()].map((close) => close()));
    await rm(root, { force: true, recursive: true });
  });

  it("opens the exact content-addressed path with bounded reads and explicit close", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const store = new ContentAddressedBlobStore(root);

    const verified = await store.openVerified(digest, bytes.byteLength);

    expect(Buffer.from(verified.bytes).toString()).toBe("verified blob");
    expect(fsAudit.operations.some((operation) => operation.kind === "open" && operation.path === path)).toBe(true);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
    expect(fsAudit.readFileCalls).toBe(0);
    await verified.close();
    expectAllOpenedHandlesClosed();
  });

  it("retries one transient blob digest mismatch with a complete independent read", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    fsAudit.corruptFirstReadPath = path;

    const verified = await new ContentAddressedBlobStore(root).openVerified(
      digest,
      bytes.byteLength,
    );

    expect(Buffer.from(verified.bytes)).toEqual(bytes);
    expect(
      fsAudit.operations.filter(
        (operation) => operation.kind === "open" && operation.path === path,
      ),
    ).toHaveLength(2);
    await verified.close();
    expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === path)).toHaveLength(2);
    expectAllOpenedHandlesClosed();
  });

  it.each(["uppercase", "short", "traversal"])("validates the %s digest before path construction", async (kind) => {
    const invalid = kind === "uppercase" ? "A".repeat(64) : kind === "short" ? "a" : `../${"a".repeat(64)}`;
    const store = new ContentAddressedBlobStore(root);

    await expect(store.openVerified(invalid, 1)).rejects.toThrow();
    expect(fsAudit.operations).toEqual([]);
  });

  it("rejects symlinks and hard links without returning bytes", async () => {
    const outside = join(root, "outside");
    const bytes = Buffer.from("outside secret");
    const digest = sha256(bytes);
    await put(outside, bytes);
    const target = blobPath(root, digest);
    await mkdir(dirname(target), { recursive: true });
    await symlink(outside, target, "file");
    const store = new ContentAddressedBlobStore(root);

    await expect(store.openVerified(digest, bytes.byteLength)).rejects.toThrow();

    await rm(target);
    await link(outside, target);
    await expect(store.openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("fails closed when the blob is replaced immediately before open", async () => {
    const bytes = Buffer.from("trusted bytes");
    const digest = sha256(bytes);
    const target = blobPath(root, digest);
    const original = `${target}.original`;
    const outside = join(root, "outside-secret");
    await put(target, bytes);
    await put(outside, "outside secret bytes");
    fsAudit.beforeOpenPath = target;
    fsAudit.beforeOpen = async () => {
      await rename(target, original);
      await symlink(outside, target, "file");
    };

    await expect(new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("fails closed when the blob path is replaced after bytes are read", async () => {
    const bytes = Buffer.from("trusted bytes");
    const digest = sha256(bytes);
    const target = blobPath(root, digest);
    await put(target, bytes);
    fsAudit.afterReadPath = target;
    fsAudit.afterRead = async () => {
      await rename(target, `${target}.original`);
      await writeFile(target, bytes);
    };

    await expect(new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("loads, verifies, and deeply freezes every manifest record without exposing real paths", async () => {
    const fixture = await writeBundle(root);
    const loader = new ImmutableTemplateBundleLoader(root);

    const bundle = await loader.load(BUNDLE_ID, VERSION, fixture.digest);

    expect(bundle.manifest.id).toBe(BUNDLE_ID);
    expect(bundle.files.map(({ path }) => path)).toEqual(fixture.files.map(({ path }) => path));
    expect(bundle.dependencies).toEqual([
      "styles/base.css",
      "assets/cover.png",
      "fonts/local.woff2",
    ]);
    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.files)).toBe(true);
    expect(Object.isFrozen(bundle.files[0])).toBe(true);
    expect(JSON.stringify(bundle)).not.toContain(root);
    expect(fsAudit.readFileCalls).toBe(0);
    expectAllOpenedHandlesClosed();
  });

  it("exposes immutable file readers without a writable byte view", async () => {
    const fixture = await writeBundle(root);
    const bundle = await new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest);
    const file = bundle.files.find(({ path }) => path === "assets/cover.png")!;

    expect("bytes" in file).toBe(false);
    expect("buffer" in file).toBe(false);
    const firstRead = file.readBytes();
    firstRead.fill(0);
    const secondRead = file.readBytes();

    expect([...secondRead]).toEqual([...(fixture.contents.get("assets/cover.png") ?? [])]);
    expect(sha256(secondRead)).toBe(file.sha256);
    expect(bundle.manifest.files.find(({ path }) => path === file.path)?.sha256).toBe(file.sha256);
    expect(firstRead).not.toBe(secondRead);
    expect(Object.isFrozen(file)).toBe(true);
  });

  it("requires exact manifest identity and canonical digest before opening blobs", async () => {
    const fixture = await writeBundle(root);
    const wrongIdentity = { ...fixture.manifest, id: "onepix.1080x1920.image-other" };
    await writeFile(fixture.manifestPath, JSON.stringify(wrongIdentity));

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest),
    ).rejects.toThrow();
    expect(fsAudit.operations.some(({ path }) => path.includes(join("blobs", "sha256")))).toBe(false);
    expectAllOpenedHandlesClosed();
  });

  it("accepts the 32 MiB blob and 96 MiB aggregate byte boundaries", async () => {
    const entryBytes = Buffer.from("<!doctype html><main></main>");
    const fullDigest = await writeSparseWoff2(root, MAX_TEMPLATE_BLOB_BYTES);
    const remainderSize = MAX_TEMPLATE_BLOB_BYTES - entryBytes.byteLength;
    const remainderDigest = await writeSparseWoff2(root, remainderSize);
    const files: TemplateFileRecord[] = [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html" as TemplateFileRecord["path"],
        sha256: sha256(entryBytes),
        size: entryBytes.byteLength,
      },
      ...["media/first.woff2", "media/second.woff2"].map((path) => ({
        license: "Apache-2.0",
        mediaType: "font/woff2" as const,
        path: path as TemplateFileRecord["path"],
        sha256: fullDigest,
        size: MAX_TEMPLATE_BLOB_BYTES,
      })),
      {
        license: "Apache-2.0",
        mediaType: "font/woff2",
        path: "media/remainder.woff2" as TemplateFileRecord["path"],
        sha256: remainderDigest,
        size: remainderSize,
      },
    ];
    await put(blobPath(root, sha256(entryBytes)), entryBytes);
    const digest = await writeManifest(root, files);

    const bundle = await new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest);

    expect(MAX_TEMPLATE_BLOB_BYTES).toBe(32 * 1_024 * 1_024);
    expect(Math.max(...bundle.files.map(({ size }) => size))).toBe(MAX_TEMPLATE_BLOB_BYTES);
    expect(bundle.files.reduce((total, { size }) => total + size, 0)).toBe(MAX_TEMPLATE_BUNDLE_BYTES);
    expectAllOpenedHandlesClosed();
  });

  it("rejects a 32 MiB + 1 record before opening any content blob", async () => {
    const entryBytes = Buffer.from("<!doctype html><main></main>");
    const entry: TemplateFileRecord = {
      license: "Apache-2.0",
      mediaType: "text/html",
      path: "index.html" as TemplateFileRecord["path"],
      sha256: sha256(entryBytes),
      size: entryBytes.byteLength,
    };
    await put(blobPath(root, entry.sha256), entryBytes);
    const digest = await writeManifest(root, [
      entry,
      {
        license: "Apache-2.0",
        mediaType: "font/woff2",
        path: "media/oversized.woff2" as TemplateFileRecord["path"],
        sha256: "a".repeat(64),
        size: MAX_TEMPLATE_BLOB_BYTES + 1,
      },
    ]);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expect(fsAudit.operations.some(({ kind, path }) =>
      kind === "open" && path.includes(join("blobs", "sha256")))).toBe(false);
    expectAllOpenedHandlesClosed();
  });

  it("rejects a 96 MiB + 1 aggregate before opening any content blob", async () => {
    const entryBytes = Buffer.from("<!doctype html><main></main>");
    const entry: TemplateFileRecord = {
      license: "Apache-2.0",
      mediaType: "text/html",
      path: "index.html" as TemplateFileRecord["path"],
      sha256: sha256(entryBytes),
      size: entryBytes.byteLength,
    };
    await put(blobPath(root, entry.sha256), entryBytes);
    const finalSize = MAX_TEMPLATE_BLOB_BYTES - entry.size + 1;
    const digest = await writeManifest(root, [
      entry,
      ...[
        ["media/first.woff2", "b".repeat(64), MAX_TEMPLATE_BLOB_BYTES],
        ["media/second.woff2", "c".repeat(64), MAX_TEMPLATE_BLOB_BYTES],
        ["media/final.woff2", "d".repeat(64), finalSize],
      ].map(([path, recordDigest, size]) => ({
        license: "Apache-2.0",
        mediaType: "font/woff2" as const,
        path: path as TemplateFileRecord["path"],
        sha256: recordDigest as string,
        size: size as number,
      })),
    ]);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expect(fsAudit.operations.some(({ kind, path }) =>
      kind === "open" && path.includes(join("blobs", "sha256")))).toBe(false);
    expectAllOpenedHandlesClosed();
  });

  it("closes every handle when blob verification fails", async () => {
    const fixture = await writeBundle(root);
    const record = fixture.files[1]!;
    const target = blobPath(root, record.sha256);
    await writeFile(target, Buffer.alloc(record.size, 0x61));

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest),
    ).rejects.toThrow();
    expect(
      fsAudit.operations.filter(
        (operation) => operation.kind === "open" && operation.path === target,
      ),
    ).toHaveLength(2);
    expectAllOpenedHandlesClosed();
  });

  it("closes every handle when cancellation arrives during a bounded blob read", async () => {
    const fixture = await writeBundle(root);
    const controller = new AbortController();
    const firstBlob = blobPath(root, fixture.files[0]!.sha256);
    fsAudit.abortController = controller;
    fsAudit.abortAfterReadPath = firstBlob;
    fsAudit.closeFailures.set(firstBlob, 1);

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fsAudit.closeAttempts.filter((path) => path === firstBlob)).toHaveLength(2);
    expectAllOpenedHandlesClosed();
  });

  it("retries a transient close failure without double-closing successful handles", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const verified = await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength);
    fsAudit.closeFailures.set(path, 1);

    await verified.close();

    expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === path)).toHaveLength(2);
    for (const openedPath of new Set(fsAudit.operations.filter(({ kind }) => kind === "open").map(({ path }) => path))) {
      if (openedPath !== path) {
        expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === openedPath)).toHaveLength(1);
      }
    }
    expectAllOpenedHandlesClosed();
  });

  it("keeps persistent close failures retryable and surfaces stable storage errors", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    const path = blobPath(root, digest);
    await put(path, bytes);
    const verified = await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength);
    fsAudit.persistentCloseFailures.add(path);

    await expect(verified.close()).rejects.toBeInstanceOf(BundleStorageError);
    await expect(verified.close()).rejects.toBeInstanceOf(BundleStorageError);
    expect(fsAudit.closeAttempts.filter((attemptPath) => attemptPath === path)).toHaveLength(4);

    fsAudit.persistentCloseFailures.delete(path);
    await verified.close();
    expectAllOpenedHandlesClosed();
  });

  it("replaces AbortError with BundleStorageError when bounded cleanup cannot close", async () => {
    const fixture = await writeBundle(root);
    const controller = new AbortController();
    const firstBlob = blobPath(root, fixture.files[0]!.sha256);
    fsAudit.abortController = controller;
    fsAudit.abortAfterReadPath = firstBlob;
    fsAudit.persistentCloseFailures.add(firstBlob);

    await expect(
      new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, fixture.digest, controller.signal),
    ).rejects.toBeInstanceOf(BundleStorageError);
    expect(fsAudit.closeAttempts.filter((path) => path === firstBlob)).toHaveLength(2);
  });

  it("rejects unsafe lookup identifiers before filesystem access", async () => {
    const loader = new ImmutableTemplateBundleLoader(root);
    await expect(loader.load("../bundle", VERSION, "a".repeat(64))).rejects.toThrow();
    await expect(loader.load(BUNDLE_ID, "../1.0.0", "a".repeat(64))).rejects.toThrow();
    await expect(loader.load(BUNDLE_ID, VERSION, "A".repeat(64))).rejects.toThrow();
    expect(fsAudit.operations).toEqual([]);
  });

  it("uses no-follow opens where the platform supports them", async () => {
    const bytes = Buffer.from("verified blob");
    const digest = sha256(bytes);
    await put(blobPath(root, digest), bytes);
    await new ContentAddressedBlobStore(root).openVerified(digest, bytes.byteLength).then((value) => value.close());

    if (process.platform !== "win32" && typeof constants.O_NOFOLLOW === "number") {
      const targetOpen = fsAudit.operations.find(({ kind, path }) => kind === "open" && path === blobPath(root, digest));
      expect(targetOpen).toBeDefined();
      expect(targetOpen!.flags! & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    }
    expectAllOpenedHandlesClosed();
  });

  it.each(structuralMediaVectors)("accepts a structurally minimal %s container", async (_label, path, mediaType, bytes) => {
    const digest = await writeMediaBundle(root, path, mediaType, bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["extensionless HTML", "fragment", "text/html", Buffer.from("<section>Declared by media type</section>")],
    [".opus Ogg audio", "media/sample.opus", "audio/ogg", minimalOgg()],
  ] as const)("accepts %s declared explicitly in the manifest", async (_label, path, mediaType, bytes) => {
    const digest = await writeMediaBundle(root, path, mediaType, bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each(structuralMediaVectors)("rejects a truncated %s header/container", async (_label, path, mediaType, _valid, truncated) => {
    const digest = await writeMediaBundle(root, path, mediaType, truncated);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each(structuralMediaVectors.map(([label, path, mediaType], index) => [
    label,
    path,
    mediaType,
    structuralMediaVectors[(index + 1) % structuralMediaVectors.length]![3],
  ] as const))("rejects cross-format bytes mislabeled as %s", async (_label, path, mediaType, bytes) => {
    const digest = await writeMediaBundle(root, path, mediaType, bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("rejects an AVIF-branded BMFF container mislabeled as MP4", async () => {
    const bytes = Buffer.concat([
      minimalIsoBmff("avif", "meta"),
      isoBmffBox("mdat"),
    ]);
    const digest = await writeMediaBundle(root, "media/sample.mp4", "video/mp4", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("rejects PNG dimensions above the structural IHDR limit", async () => {
    const bytes = Buffer.from(minimalPng());
    bytes.writeUInt32BE(0x8000_0000, 16);
    const digest = await writeMediaBundle(root, "media/sample.png", "image/png", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["out-of-directory-order tables", woffFixture({
      directoryOrder: [1, 0],
      tables: [
        { data: Buffer.from([1, 2, 3]), tag: "name" },
        { data: Buffer.from([4, 5, 6, 7]), tag: "head" },
      ],
    })],
    ["metadata only", woffFixture({ metadata: Buffer.from([1, 2, 3]) })],
    ["private data only", woffFixture({ privateData: Buffer.from([4, 5]) })],
    ["metadata and private data", woffFixture({
      metadata: Buffer.from([1]),
      privateData: Buffer.from([2, 3]),
    })],
  ])("accepts a valid WOFF package with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff", "font/woff", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["overlapping tables", (() => {
      const bytes = Buffer.from(woffFixture({
        tables: [
          { data: Buffer.alloc(8, 1), tag: "head" },
          { data: Buffer.alloc(4, 2), tag: "name" },
        ],
      }));
      bytes.writeUInt32BE(bytes.readUInt32BE(48) + 4, 68);
      return bytes;
    })()],
    ["aliased tables", (() => {
      const bytes = Buffer.from(woffFixture({
        tables: [
          { data: Buffer.alloc(4, 1), tag: "head" },
          { data: Buffer.alloc(4, 2), tag: "name" },
        ],
      }));
      bytes.writeUInt32BE(bytes.readUInt32BE(48), 68);
      return bytes;
    })()],
    ["a gap before table data", (() => {
      const bytes = Buffer.concat([Buffer.from(minimalWoff()), Buffer.alloc(4)]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      bytes.writeUInt32BE(68, 48);
      return bytes;
    })()],
    ["an unaligned table", (() => {
      const bytes = Buffer.from(minimalWoff());
      bytes.writeUInt32BE(65, 48);
      return bytes;
    })()],
    ["nonzero table padding", (() => {
      const bytes = Buffer.from(woffFixture({ tables: [{ data: Buffer.from([1]), tag: "head" }] }));
      bytes[65] = 1;
      return bytes;
    })()],
    ["nonzero optional padding", (() => {
      const bytes = Buffer.from(woffFixture({ metadata: Buffer.from([1]), privateData: Buffer.from([2]) }));
      bytes[69] = 1;
      return bytes;
    })()],
    ["private data before metadata", (() => {
      const bytes = Buffer.from(woffFixture({ metadata: Buffer.from([1]), privateData: Buffer.from([2]) }));
      bytes.writeUInt32BE(72, 24);
      bytes.writeUInt32BE(68, 36);
      return bytes;
    })()],
    ["an unaligned metadata block", (() => {
      const bytes = Buffer.from(woffFixture({ metadata: Buffer.from([1]), privateData: Buffer.from([2]) }));
      bytes.writeUInt32BE(69, 24);
      return bytes;
    })()],
    ["a gap before private data", (() => {
      const bytes = Buffer.concat([Buffer.from(woffFixture({ privateData: Buffer.from([1]) })), Buffer.alloc(4)]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      bytes.writeUInt32BE(72, 36);
      return bytes;
    })()],
    ["overlapping metadata and private data", (() => {
      const bytes = Buffer.from(woffFixture({ metadata: Buffer.alloc(8, 1), privateData: Buffer.from([2]) }));
      bytes.writeUInt32BE(72, 36);
      return bytes;
    })()],
    ["trailing data", (() => {
      const bytes = Buffer.concat([Buffer.from(minimalWoff()), Buffer.from([1])]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      return bytes;
    })()],
    ["metadata lengths without an offset", (() => {
      const bytes = Buffer.from(minimalWoff());
      bytes.writeUInt32BE(1, 28);
      bytes.writeUInt32BE(1, 32);
      return bytes;
    })()],
    ["a private offset without a length", (() => {
      const bytes = Buffer.from(minimalWoff());
      bytes.writeUInt32BE(64, 36);
      return bytes;
    })()],
  ])("rejects WOFF with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff", "font/woff", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["known transformed glyf/loca", woff2Fixture([
      { tagIndex: 10, transformLength: 36 },
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["known null glyf/loca", woff2Fixture([
      { tagIndex: 10, transformVersion: 3 },
      { tagIndex: 11, transformVersion: 3 },
    ])],
    ["known transformed glyf/loca with an intervening table", woff2Fixture([
      { tagIndex: 10, transformLength: 36 },
      { tagIndex: 1 },
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["a lone null glyf", woff2Fixture([{ tagIndex: 10, transformVersion: 3 }])],
    ["known null hmtx", woff2Fixture([{ tagIndex: 3 }])],
    ["known transformed hmtx with glyf", woff2Fixture([
      { tagIndex: 10, transformVersion: 3 },
      { tagIndex: 3, transformLength: 1, transformVersion: 1 },
    ])],
    ["explicit transformed glyf/loca", woff2Fixture([
      { explicitTag: "glyf", tagIndex: 63, transformLength: 36 },
      { explicitTag: "loca", tagIndex: 63, transformLength: 0 },
    ])],
    ["explicit null glyf/loca", woff2Fixture([
      { explicitTag: "glyf", tagIndex: 63, transformVersion: 3 },
      { explicitTag: "loca", tagIndex: 63, transformVersion: 3 },
    ])],
    ["explicit null hmtx", woff2Fixture([{ explicitTag: "hmtx", tagIndex: 63 }])],
    ["explicit transformed hmtx with glyf", woff2Fixture([
      { tagIndex: 10, transformVersion: 3 },
      { explicitTag: "hmtx", tagIndex: 63, transformLength: 1, transformVersion: 1 },
    ])],
  ])("accepts WOFF2 with %s semantics", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it("accepts WOFF2 terminal alignment padding", async () => {
    const valid = minimalWoff2();
    const bytes = Buffer.concat([valid, Buffer.alloc(align4(valid.byteLength) - valid.byteLength)]);
    bytes.writeUInt32BE(bytes.byteLength, 8);
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["glyf transform version 1", woff2Fixture([{ tagIndex: 10, transformVersion: 1 }])],
    ["glyf transform version 2", woff2Fixture([{ tagIndex: 10, transformVersion: 2 }])],
    ["loca transform version 1", woff2Fixture([{ tagIndex: 11, transformVersion: 1 }])],
    ["loca transform version 2", woff2Fixture([{ tagIndex: 11, transformVersion: 2 }])],
    ["hmtx transform version 2", woff2Fixture([{ tagIndex: 3, transformLength: 1, transformVersion: 2 }])],
    ["hmtx transform version 3", woff2Fixture([{ tagIndex: 3, transformLength: 1, transformVersion: 3 }])],
    ["ordinary tag transform version 1", woff2Fixture([{ tagIndex: 1, transformLength: 1, transformVersion: 1 }])],
    ["ordinary tag transform version 2", woff2Fixture([{ tagIndex: 1, transformLength: 1, transformVersion: 2 }])],
    ["ordinary tag transform version 3", woff2Fixture([{ tagIndex: 1, transformLength: 1, transformVersion: 3 }])],
    ["explicit glyf transform version 1", woff2Fixture([
      { explicitTag: "glyf", tagIndex: 63, transformLength: 1, transformVersion: 1 },
    ])],
    ["explicit loca transform version 2", woff2Fixture([
      { explicitTag: "loca", tagIndex: 63, transformLength: 1, transformVersion: 2 },
    ])],
    ["explicit hmtx transform version 2", woff2Fixture([
      { explicitTag: "hmtx", tagIndex: 63, transformLength: 1, transformVersion: 2 },
    ])],
    ["explicit ordinary transform version 1", woff2Fixture([
      { explicitTag: "head", tagIndex: 63, transformLength: 1, transformVersion: 1 },
    ])],
    ["transformed glyf without loca", woff2Fixture([
      { tagIndex: 10, transformLength: 36 },
    ])],
    ["transformed loca without glyf", woff2Fixture([
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["known null loca without glyf", woff2Fixture([
      { tagIndex: 11, transformVersion: 3 },
    ])],
    ["explicit null loca without glyf", woff2Fixture([
      { explicitTag: "loca", tagIndex: 63, transformVersion: 3 },
    ])],
    ["a zero transformed glyf length", woff2Fixture([
      { tagIndex: 10, transformLength: 0 },
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["a too-short transformed glyf length", woff2Fixture([
      { tagIndex: 10, transformLength: 35 },
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["a zero transformed hmtx length", woff2Fixture([
      { tagIndex: 10, transformVersion: 3 },
      { tagIndex: 3, transformLength: 0, transformVersion: 1 },
    ])],
    ["a nonzero transformed loca length", woff2Fixture([{ tagIndex: 11, transformLength: 1 }])],
    ["transformed hmtx without glyf", woff2Fixture([
      { tagIndex: 3, transformLength: 1, transformVersion: 1 },
    ])],
    ["explicit transformed hmtx without glyf", woff2Fixture([
      { explicitTag: "hmtx", tagIndex: 63, transformLength: 1, transformVersion: 1 },
    ])],
    ["transformed glyf with null loca", woff2Fixture([
      { tagIndex: 10, transformLength: 36 },
      { tagIndex: 11, transformVersion: 3 },
    ])],
    ["null glyf with transformed loca", woff2Fixture([
      { tagIndex: 10, transformVersion: 3 },
      { tagIndex: 11, transformLength: 0 },
    ])],
    ["loca before glyf", woff2Fixture([
      { tagIndex: 11, transformVersion: 3 },
      { tagIndex: 10, transformVersion: 3 },
    ])],
    ["a malformed transform length", (() => {
      const bytes = Buffer.from(woff2Fixture([{ tagIndex: 10, transformLength: 36 }]));
      bytes[50] = 0x80;
      return bytes;
    })()],
    ["a missing transform length", (() => {
      const valid = woff2Fixture([{ tagIndex: 10, transformLength: 36 }]);
      const bytes = Buffer.concat([valid.subarray(0, 50), valid.subarray(51)]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      return bytes;
    })()],
    ["nonzero terminal alignment padding", (() => {
      const valid = minimalWoff2();
      const bytes = Buffer.concat([valid, Buffer.alloc(align4(valid.byteLength) - valid.byteLength, 1)]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      return bytes;
    })()],
    ["data past the terminal alignment boundary", (() => {
      const valid = minimalWoff2();
      const bytes = Buffer.concat([valid, Buffer.alloc(align4(valid.byteLength) - valid.byteLength + 1)]);
      bytes.writeUInt32BE(bytes.byteLength, 8);
      return bytes;
    })()],
  ])("rejects WOFF2 with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["TTC 1.0", minimalWoff2Collection()],
    ["TTC 2.0", minimalWoff2Collection({ version: 0x0002_0000 })],
    ["collection with optional blocks", woff2CollectionWithOptionalBlocks()],
    ["collection with metadata only", woff2CollectionWithOptionalBlocks({ privateData: Buffer.alloc(0) })],
    ["collection with private data only", woff2CollectionWithOptionalBlocks({ metadata: Buffer.alloc(0) })],
    ["collection with mixed transformed and null glyf/loca pairs", minimalWoff2Collection({
      fontEntries: [{ indices: [0, 1] }, { indices: [2, 3] }],
      tableEntries: [
        { tagIndex: 10, transformLength: 36 },
        { tagIndex: 11, transformLength: 0 },
        { explicitTag: "glyf", tagIndex: 63, transformVersion: 3 },
        { explicitTag: "loca", tagIndex: 63, transformVersion: 3 },
      ],
    })],
    ["collection with transformed hmtx selected alongside glyf", minimalWoff2Collection({
      fontEntries: [{ indices: [0, 1, 2] }],
      tableEntries: [
        { tagIndex: 10, transformVersion: 3 },
        { tagIndex: 11, transformVersion: 3 },
        { tagIndex: 3, transformLength: 1, transformVersion: 1 },
      ],
    })],
    ["all 255UInt16 encodings", minimalWoff2Collection({
      fontEntries: [{ indices: [252, 253, 505, 506, 762] }],
      globalNumTables: 763,
    })],
  ])("accepts a valid WOFF2 %s collection directory", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it("rejects an Ogg Opus identification packet continued onto a second page", async () => {
    const packet = Buffer.alloc(276);
    packet.set(opusIdentification());
    packet[9] = 255;
    packet[18] = 1;
    packet[19] = 1;
    const bytes = Buffer.concat([
      oggPageWithLacing(packet.subarray(0, 255), [255], 0x02, 0),
      oggPageWithLacing(packet.subarray(255), [21], 0x01, 1),
    ]);
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["unsupported collection version", minimalWoff2Collection({ version: 0x0003_0000 })],
    ["zero fonts", minimalWoff2Collection({ fontEntries: [], numFonts: 0 })],
    ["zero tables in a font", minimalWoff2Collection({ fontEntries: [{ indices: [] }] })],
    ["out-of-range table index", minimalWoff2Collection({ fontEntries: [{ indices: [0, 2] }] })],
    ["duplicate table index", minimalWoff2Collection({ fontEntries: [{ indices: [0, 0] }] })],
    ["impossible font count", minimalWoff2Collection({ fontEntries: [], numFonts: 65_535 })],
    ["an orphan transformed global glyf", minimalWoff2Collection({
      fontEntries: [{ indices: [0] }],
      tableEntries: [{ tagIndex: 10, transformLength: 36 }],
    })],
    ["a font missing its transformed loca counterpart", minimalWoff2Collection({
      fontEntries: [{ indices: [0] }],
      tableEntries: [
        { tagIndex: 10, transformLength: 36 },
        { tagIndex: 11, transformLength: 0 },
      ],
    })],
    ["a font cross-pairing glyf and loca", minimalWoff2Collection({
      fontEntries: [{ indices: [0, 3] }],
      tableEntries: [
        { tagIndex: 10, transformLength: 36 },
        { tagIndex: 11, transformLength: 0 },
        { tagIndex: 10, transformVersion: 3 },
        { tagIndex: 11, transformVersion: 3 },
      ],
    })],
    ["a null/transformed global glyf/loca mismatch", minimalWoff2Collection({
      tableEntries: [
        { tagIndex: 10, transformLength: 36 },
        { tagIndex: 11, transformVersion: 3 },
      ],
    })],
    ["malformed global glyf/loca order", minimalWoff2Collection({
      fontEntries: [{ indices: [0, 2] }],
      tableEntries: [
        { tagIndex: 10, transformLength: 36 },
        { tagIndex: 1 },
        { tagIndex: 11, transformLength: 0 },
      ],
    })],
    ["transformed hmtx selected without glyf", minimalWoff2Collection({
      fontEntries: [{ indices: [2] }],
      tableEntries: [
        { tagIndex: 10, transformVersion: 3 },
        { tagIndex: 11, transformVersion: 3 },
        { tagIndex: 3, transformLength: 1, transformVersion: 1 },
      ],
    })],
  ])("rejects WOFF2 with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["a gap before metadata", woff2CollectionWithOptionalBlocks({
      metadataOffset: align4(minimalWoff2Collection().byteLength) + 4,
    })],
    ["overlapping metadata and private data", (() => {
      const metadataOffset = align4(minimalWoff2Collection().byteLength);
      return woff2CollectionWithOptionalBlocks({
        metadata: Buffer.alloc(8, 1),
        metadataOffset,
        privateData: Buffer.alloc(4, 2),
        privateOffset: metadataOffset + 4,
      });
    })()],
    ["private data before metadata", (() => {
      const firstOffset = align4(minimalWoff2Collection().byteLength);
      return woff2CollectionWithOptionalBlocks({
        metadataOffset: firstOffset + 4,
        privateOffset: firstOffset,
      });
    })()],
    ["an unaligned metadata offset", woff2CollectionWithOptionalBlocks({
      metadataOffset: align4(minimalWoff2Collection().byteLength) + 1,
    })],
    ["nonzero metadata padding", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      bytes[minimalWoff2Collection().byteLength] = 1;
      return bytes;
    })()],
    ["a gap before private data", (() => {
      const metadataOffset = align4(minimalWoff2Collection().byteLength);
      return woff2CollectionWithOptionalBlocks({
        metadataOffset,
        privateOffset: align4(metadataOffset + 1) + 4,
      });
    })()],
    ["an unaligned private-data offset", (() => {
      const metadataOffset = align4(minimalWoff2Collection().byteLength);
      return woff2CollectionWithOptionalBlocks({
        metadataOffset,
        privateOffset: align4(metadataOffset + 1) + 1,
      });
    })()],
    ["nonzero private-data padding", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      const metadataOffset = bytes.readUInt32BE(28);
      bytes[metadataOffset + 1] = 1;
      return bytes;
    })()],
    ["trailing bytes", woff2CollectionWithOptionalBlocks({ trailingBytes: 1 })],
    ["metadata length without an offset", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      bytes.writeUInt32BE(0, 28);
      return bytes;
    })()],
    ["metadata offset without lengths", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      bytes.writeUInt32BE(0, 32);
      bytes.writeUInt32BE(0, 36);
      return bytes;
    })()],
    ["private length without an offset", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      bytes.writeUInt32BE(0, 40);
      return bytes;
    })()],
    ["private offset without a length", (() => {
      const bytes = Buffer.from(woff2CollectionWithOptionalBlocks());
      bytes.writeUInt32BE(0, 44);
      return bytes;
    })()],
  ])("rejects WOFF2 optional blocks with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("rejects a truncated WOFF2 collection entry", async () => {
    const valid = minimalWoff2Collection();
    const bytes = Buffer.concat([valid.subarray(0, 63), valid.subarray(64)]);
    bytes.writeUInt32BE(bytes.byteLength, 8);
    const digest = await writeMediaBundle(root, "media/sample.woff2", "font/woff2", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["matroska DocType", webmWithHeader(Buffer.from([0x42, 0x82, 0x88, ...Buffer.from("matroska")]))],
    ["missing DocType", webmWithHeader(Buffer.from([0x42, 0x86, 0x81, 0x01]))],
    ["duplicate DocType", webmWithHeader(Buffer.from([
      0x42, 0x82, 0x84, ...Buffer.from("webm"),
      0x42, 0x82, 0x84, ...Buffer.from("webm"),
    ]))],
    ["malformed DocType", webmWithHeader(Buffer.from([0x42, 0x82, 0x83, ...Buffer.from("web")]))],
    ["unknown-size EBML header", webmWithHeader(Buffer.alloc(0), 0xff)],
    ["out-of-bounds EBML child", webmWithHeader(Buffer.from([0x42, 0x82, 0x88, ...Buffer.from("webm")]))],
    ["no following Segment", minimalWebm().slice(0, -5)],
  ])("rejects WebM with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.webm", "video/webm", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["Opus", opusIdentification()],
    ["Vorbis", vorbisIdentification()],
    ["Speex", speexIdentification()],
    ["FLAC", flacIdentification()],
  ])("accepts a structurally valid Ogg %s identification packet", async (_label, packet) => {
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", oggPage(packet));

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it("accepts a valid Ogg audio page with stream serial zero", async () => {
    const digest = await writeMediaBundle(
      root,
      "media/sample.ogg",
      "audio/ogg",
      oggPage(opusIdentification(), 0x06, 0, 0),
    );

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it("accepts consecutive pages from one complete Ogg logical stream", async () => {
    const bytes = Buffer.concat([
      oggPage(opusIdentification(), 0x02),
      oggPageWithLacing(Buffer.from([0]), [1], 0x04, 1),
    ]);
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it("accepts a matching continuation flag after a page ending in lacing 255", async () => {
    const bytes = Buffer.concat([
      oggPageWithLacing(
        Buffer.concat([vorbisIdentification(), Buffer.alloc(255)]),
        [vorbisIdentification().byteLength, 255],
        0x02,
        0,
      ),
      oggPageWithLacing(Buffer.from([0]), [1], 0x05, 1),
    ]);
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).resolves.toBeDefined();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["extra packet data on the Opus BOS page", oggPageWithLacing(
      Buffer.concat([opusIdentification(), Buffer.from([0])]),
      [opusIdentification().byteLength, 1],
      0x06,
      0,
    )],
    ["a changed stream serial number", Buffer.concat([
      oggPage(opusIdentification(), 0x02),
      oggPageWithLacing(Buffer.from([0]), [1], 0x04, 1, 2),
    ])],
    ["a nonconsecutive page sequence", Buffer.concat([
      oggPage(opusIdentification(), 0x02),
      oggPageWithLacing(Buffer.from([0]), [1], 0x04, 2),
    ])],
    ["BOS on a later page", Buffer.concat([
      oggPage(opusIdentification(), 0x02),
      oggPageWithLacing(Buffer.from([0]), [1], 0x06, 1),
    ])],
    ["an unexpected continuation flag", Buffer.concat([
      oggPage(opusIdentification(), 0x02),
      oggPageWithLacing(Buffer.from([0]), [1], 0x05, 1),
    ])],
    ["a missing continuation flag", Buffer.concat([
      oggPageWithLacing(
        Buffer.concat([vorbisIdentification(), Buffer.alloc(255)]),
        [vorbisIdentification().byteLength, 255],
        0x02,
        0,
      ),
      oggPageWithLacing(Buffer.from([0]), [1], 0x04, 1),
    ])],
    ["a page after EOS", Buffer.concat([
      oggPage(opusIdentification(), 0x06),
      oggPageWithLacing(Buffer.from([0]), [1], 0x04, 1),
    ])],
    ["missing EOS", oggPage(opusIdentification(), 0x02)],
    ["EOS with a dangling final packet", oggPageWithLacing(
      Buffer.concat([vorbisIdentification(), Buffer.alloc(255)]),
      [vorbisIdentification().byteLength, 255],
      0x06,
      0,
    )],
    ["an empty continuation final page", Buffer.concat([
      oggPageWithLacing(
        Buffer.concat([vorbisIdentification(), Buffer.alloc(255)]),
        [vorbisIdentification().byteLength, 255],
        0x02,
        0,
      ),
      oggPageWithLacing(Buffer.alloc(0), [], 0x05, 1),
    ])],
  ])("rejects Ogg audio with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it.each([
    ["arbitrary packet", oggPage(Buffer.from("not audio"))],
    ["Theora packet", oggPage(Buffer.from([0x80, ...Buffer.from("theora")]))],
    ["non-BOS first page", oggPage(opusIdentification(), 0)],
    ["nonzero first sequence", oggPage(opusIdentification(), 0x02, 1)],
    ["reserved header-type bits", oggPage(opusIdentification(), 0x82)],
    ["nonzero stream version", (() => {
      const bytes = Buffer.from(oggPage(opusIdentification()));
      bytes[4] = 1;
      return bytes;
    })()],
    ["incomplete first packet", (() => {
      const body = Buffer.alloc(255);
      body.write("OpusHead", 0);
      const bytes = Buffer.alloc(27 + 1 + body.byteLength);
      bytes.write("OggS", 0);
      bytes[5] = 0x02;
      bytes.writeUInt32LE(1, 14);
      bytes[26] = 1;
      bytes[27] = 255;
      bytes.set(body, 28);
      return bytes;
    })()],
    ["malformed Opus", oggPage(opusIdentification().subarray(0, 18))],
    ["malformed Vorbis", oggPage(Buffer.from(vorbisIdentification()).fill(0, 29, 30))],
    ["malformed Speex", oggPage(Buffer.from(speexIdentification()).fill(0, 32, 36))],
    ["malformed FLAC", oggPage(Buffer.from(flacIdentification()).fill(0, 14, 17))],
  ])("rejects Ogg audio with %s", async (_label, bytes) => {
    const digest = await writeMediaBundle(root, "media/sample.ogg", "audio/ogg", bytes);

    await expect(new ImmutableTemplateBundleLoader(root).load(BUNDLE_ID, VERSION, digest)).rejects.toThrow();
    expectAllOpenedHandlesClosed();
  });

  it("returns an empty immutable catalog when production bundles have not been installed", async () => {
    const catalog = await new ImmutableTemplateCatalog(root).list();

    expect(catalog).toEqual([]);
    expect(Object.isFrozen(catalog)).toBe(true);
  });

  it("loads the catalog in bounded batches and preserves locator order even if the first read is last", async () => {
    const ids = Array.from({ length: 7 }, (_, index) => `onepix.1080x1920.entry-${index}`);
    for (const id of [...ids].reverse()) await writeCatalogBundle(root, { id });
    let active = 0, peak = 0;
    const original = ImmutableTemplateBundleLoader.prototype.load;
    const load = vi.spyOn(ImmutableTemplateBundleLoader.prototype, "load")
      .mockImplementation(async function(this: ImmutableTemplateBundleLoader, ...args) {
        peak = Math.max(peak, ++active);
        try {
          const bundle = await original.apply(this, args);
          if (args[0] === ids[0]) await new Promise<void>(resolve => setImmediate(resolve));
          return bundle;
        } finally { active--; }
      });
    try {
      const entries = await new ImmutableTemplateCatalog(root).list();
      expect(entries.map(entry => entry.id)).toEqual(ids);
      expect(load).toHaveBeenCalledTimes(ids.length);
      expect(peak).toBeGreaterThanOrEqual(3);
      expect(peak).toBeLessThanOrEqual(4);
      expect(active).toBe(0);
      expectAllOpenedHandlesClosed();
    } finally { load.mockRestore(); }
  });

  it.each(["error", "abort"])("joins the current catalog batch after %s without starting a later batch", async mode => {
    for (let i = 0; i < 7; i++) await writeCatalogBundle(root, { id: `onepix.1080x1920.entry-${i}` });
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failed = Error("template verification failed");
    let started = 0, active = 0, settled = false;
    const load = vi.spyOn(ImmutableTemplateBundleLoader.prototype, "load").mockImplementation(async () => {
      const first = ++started === 1;
      active++;
      try {
        if (first) {
          await Promise.resolve();
          entered.resolve();
          if (mode === "abort") controller.abort();
          throw mode === "abort" ? controller.signal.reason : failed;
        }
        await release.promise;
        throw Error("later failure");
      } finally { active--; }
    });
    const outcome = new ImmutableTemplateCatalog(root).list(controller.signal)
      .catch((error: unknown) => error).finally(() => { settled = true; });
    try {
      await entered.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(active).toBeGreaterThan(0);
    } finally {
      release.resolve();
      await outcome;
      load.mockRestore();
    }
    expect(await outcome).toBe(mode === "abort" ? controller.signal.reason : failed);
    expect(active).toBe(0);
    expect(started).toBeLessThanOrEqual(4);
  });

  it("lists verified manifest summaries in deterministic identity order without storage details", async () => {
    const second = await writeCatalogBundle(root, {
      displayName: "Landscape image default",
      id: "onepix.1920x1080.image-default",
      version: "2.0.0",
    });
    const first = await writeCatalogBundle(root);

    const catalog = await new ImmutableTemplateCatalog(root).list();

    expect(catalog).toEqual([
      {
        id: first.manifest.id,
        version: first.manifest.version,
        digest: first.digest,
        displayName: first.manifest.displayName,
        category: first.manifest.category,
        hidden: first.manifest.hidden,
        canvas: first.manifest.canvas,
        parameters: first.manifest.parameters,
        agentMetadata: first.manifest.agentMetadata,
      },
      {
        id: second.manifest.id,
        version: second.manifest.version,
        digest: second.digest,
        displayName: second.manifest.displayName,
        category: second.manifest.category,
        hidden: second.manifest.hidden,
        canvas: second.manifest.canvas,
        parameters: second.manifest.parameters,
        agentMetadata: second.manifest.agentMetadata,
      },
    ]);
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog[0])).toBe(true);
    expect(Object.isFrozen(catalog[0]?.canvas)).toBe(true);
    expect(Object.isFrozen(catalog[0]?.parameters)).toBe(true);
    expect(JSON.stringify(catalog)).not.toContain(root);
    expect(JSON.stringify(catalog)).not.toContain("index.html");
  });

  it.each([
    ["a malformed manifest", async () => {
      const fixture = await writeCatalogBundle(root);
      await writeFile(fixture.manifestPath, "{not json");
    }],
    ["a duplicate manifest identity", async () => {
      const fixture = await writeCatalogBundle(root);
      const duplicate = join(
        root,
        "templates",
        "builtin",
        "onepix.1080x1080.image-default",
        fixture.manifest.version,
        fixture.digest,
        "manifest.json",
      );
      await put(duplicate, `${JSON.stringify(fixture.manifest)}\n`);
    }],
    ["a symbolic-link bundle directory", async () => {
      const fixture = await writeCatalogBundle(root);
      const bundleDirectory = join(root, "templates", "builtin", fixture.manifest.id);
      const outside = join(root, "outside-bundles");
      await rename(bundleDirectory, outside);
      await symlink(outside, bundleDirectory, "dir");
    }],
    ["an invalid bundle directory name", async () => {
      await mkdir(join(root, "templates", "builtin", "onepix.1080x1920.image-default%2fescape"), { recursive: true });
    }],
  ])("fails closed for %s", async (_label, arrange) => {
    await arrange();

    await expect(new ImmutableTemplateCatalog(root).list()).rejects.toThrow();
  });
});
