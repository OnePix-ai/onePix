import { promisify } from "node:util";
import { deflate } from "node:zlib";

const compress = promisify(deflate);
const collectionSignature = 0x7474_6366; // ttcf
const trueTypeSignature = 0x0001_0000;
const appleTrueTypeSignature = 0x7472_7565; // true
const openTypeSignature = 0x4f54_544f; // OTTO
const headTag = 0x6865_6164;
const digitalSignatureTag = 0x4453_4947;
const maxFaceBytes = 64 * 1024 * 1024;
const maxFaceTables = 256;
const maxFacesPerCollection = 128;
const utf16 = new TextDecoder("utf-16be", { fatal: true });
const macRoman = new TextDecoder("macintosh", { fatal: true });

export interface FontSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Buffer>;
}

interface FontTable {
  readonly tag: number;
  readonly offset: number;
  readonly length: number;
}

export interface SfntFace {
  readonly index: number;
  readonly flavor: number;
  readonly tables: readonly FontTable[];
  readonly family: string;
  readonly aliases: readonly string[];
  readonly style: string;
  readonly weight: number;
}

function align4(size: number): number {
  return Math.ceil(size / 4) * 4;
}

export async function readSfntFaces(source: FontSource): Promise<readonly SfntFace[]> {
  if (source.size < 12) return [];
  const header = await source.read(0, 12);
  const marker = header.readUInt32BE();
  let offsets = [0];
  let collectionHeaderLength = 0;
  if (marker === collectionSignature) {
    const version = header.readUInt32BE(4);
    const count = header.readUInt32BE(8);
    if ((version !== 0x0001_0000 && version !== 0x0002_0000) || count < 1 || count > maxFacesPerCollection) return [];
    collectionHeaderLength = 12 + count * 4 + (version === 0x0002_0000 ? 12 : 0);
    if (collectionHeaderLength > source.size) return [];
    const directory = await source.read(12, count * 4);
    offsets = Array.from({ length: count }, (_, index) => directory.readUInt32BE(index * 4));
  }
  const faces: SfntFace[] = [];
  for (const [index, offset] of offsets.entries()) {
    if (offset < collectionHeaderLength) continue;
    const face = await readFace(source, offset, index);
    if (face) faces.push(face);
  }
  return faces;
}

async function readFace(source: FontSource, offset: number, index: number): Promise<SfntFace | undefined> {
  if (offset % 4 !== 0 || offset + 12 > source.size) return undefined;
  const header = await source.read(offset, 12);
  const flavor = header.readUInt32BE();
  if (flavor !== trueTypeSignature && flavor !== appleTrueTypeSignature && flavor !== openTypeSignature) return undefined;
  const count = header.readUInt16BE(4);
  const directoryEnd = offset + 12 + count * 16;
  if (count < 1 || count > maxFaceTables || directoryEnd > source.size) return undefined;
  const directory = await source.read(offset + 12, count * 16);
  const tables = new Map<number, FontTable>();
  let totalBytes = 0;
  for (let entry = 0; entry < directory.length; entry += 16) {
    const tag = directory.readUInt32BE(entry);
    const position = directory.readUInt32BE(entry + 8);
    const length = directory.readUInt32BE(entry + 12);
    totalBytes += align4(length);
    if (tables.has(tag) || position % 4 !== 0 || position + length > source.size || totalBytes > maxFaceBytes ||
      (length > 0 && position < directoryEnd && position + length > offset)) return undefined;
    tables.set(tag, { tag, offset: position, length });
  }
  let end = 0;
  for (const table of [...tables.values()].filter(table => table.length > 0).sort(byOffset)) {
    if (table.offset < end) return undefined;
    end = table.offset + table.length;
  }
  const name = tables.get(0x6e61_6d65);
  const head = tables.get(headTag);
  if (!name || name.length < 6 || name.length > 256 * 1024 || !head || head.length < 54) return undefined;
  if (!tables.has(0x636d_6170) || !(tables.has(0x676c_7966) || tables.has(0x4346_4620) || tables.has(0x4346_4632))) return undefined;
  const names = readNames(await source.read(name.offset, name.length));
  if (!names) return undefined;

  const os2 = tables.get(0x4f53_2f32);
  const metrics = os2 && os2.length >= 10 ? await source.read(os2.offset, 10) : undefined;
  const embedding = metrics?.readUInt16BE(8) ?? 0;
  if ((embedding & 0x0200) !== 0 || ((embedding & 0x0002) !== 0 && (embedding & 0x000c) === 0)) return undefined;
  const weight = metrics?.readUInt16BE(4) ?? 400;
  return {
    index,
    flavor: flavor === appleTrueTypeSignature ? trueTypeSignature : flavor,
    tables: [...tables.values()].filter(table => table.tag !== digitalSignatureTag),
    ...names,
    weight: weight >= 1 && weight <= 1000 ? weight : 400,
  };
}

function readNames(bytes: Buffer): Pick<SfntFace, "family" | "aliases" | "style"> | undefined {
  const version = bytes.readUInt16BE();
  const count = bytes.readUInt16BE(2);
  const strings = bytes.readUInt16BE(4);
  if (version > 1 || count > 4096 || 6 + count * 12 > strings || strings > bytes.length) return undefined;
  const names: { id: number; name: string; rank: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 12;
    const platform = bytes.readUInt16BE(entry);
    const encoding = bytes.readUInt16BE(entry + 2);
    const language = bytes.readUInt16BE(entry + 4);
    const id = bytes.readUInt16BE(entry + 6);
    if (![1, 2, 4, 6, 16, 17, 21, 22].includes(id)) continue;
    const length = bytes.readUInt16BE(entry + 8);
    const offset = strings + bytes.readUInt16BE(entry + 10);
    if (length < 1 || length > 512 || offset + length > bytes.length) continue;
    const decoder = fontNameDecoder(platform, encoding);
    if (!decoder) continue;
    try {
      const name = decoder.decode(bytes.subarray(offset, offset + length)).normalize("NFC").trim();
      if (name.length <= 128 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’+&()_-]*$/u.test(name)) {
        names.push({ id, name, rank: fontNameRank(platform, language) });
      }
    } catch {
      // Other language records can supply a valid name.
    }
  }
  names.sort((left, right) => left.rank - right.rank);
  const first = (...ids: number[]) => ids.map(id => names.find(name => name.id === id)?.name).find(Boolean);
  const family = first(16, 1, 21);
  if (!family) return undefined;
  const aliases = new Set(names.filter(({ id }) => [1, 16, 21, 4, 6].includes(id)).map(({ name }) => name));
  aliases.delete(family);
  return { family, aliases: [...aliases].slice(0, 16), style: first(17, 2, 22) ?? "Regular" };
}

function fontNameDecoder(platform: number, encoding: number): TextDecoder | undefined {
  if (platform === 0 || (platform === 3 && [0, 1, 10].includes(encoding))) return utf16;
  if (platform === 1 && encoding === 0) return macRoman;
  return undefined;
}

function fontNameRank(platform: number, language: number): number {
  if (platform === 3) {
    const languageId = language & 0x03ff;
    if (languageId === 9) return language === 0x0409 ? 0 : 1;
    if (languageId === 4) return 4;
    return 5;
  }
  if (platform === 1 && language === 0) return 2;
  return platform === 0 ? 3 : 6;
}

function byOffset(left: FontTable, right: FontTable): number {
  return left.offset - right.offset || left.tag - right.tag;
}

function checksum(bytes: Buffer): number {
  let sum = 0;
  let offset = 0;
  for (; offset + 4 <= bytes.length; offset += 4) sum = (sum + bytes.readUInt32BE(offset)) >>> 0;
  let remainder = 0;
  for (let shift = 24; offset < bytes.length; offset += 1, shift -= 8) remainder |= bytes[offset]! << shift;
  return (sum + remainder) >>> 0;
}

/** Packages the selected face as WOFF 1.0, retaining its glyph and shaping tables. */
export async function encodeWoffFace(source: FontSource, face: SfntFace, maxBytes: number, signal?: AbortSignal): Promise<Buffer | undefined> {
  const tables = [...face.tables].sort((left, right) => left.tag - right.tag);
  const sfnt = Buffer.alloc(12 + tables.length * 16);
  sfnt.writeUInt32BE(face.flavor);
  sfnt.writeUInt16BE(tables.length, 4);
  const entrySelector = Math.floor(Math.log2(tables.length));
  const searchRange = (2 ** entrySelector) * 16;
  sfnt.writeUInt16BE(searchRange, 6);
  sfnt.writeUInt16BE(entrySelector, 8);
  sfnt.writeUInt16BE(tables.length * 16 - searchRange, 10);

  const packed = new Map<number, { checksum: number; data: Buffer; length: number }>();
  let sfntOffset = sfnt.length;
  let woffSize = 44 + tables.length * 20;
  let sum = 0;
  let head: Buffer | undefined;
  for (const table of [...tables].sort(byOffset)) {
    signal?.throwIfAborted();
    const raw = await source.read(table.offset, table.length);
    if (table.tag === headTag) {
      if (raw.readUInt32BE(12) !== 0x5f0f_3cf5) return undefined;
      raw.writeUInt32BE(0, 8);
      head = raw;
    }
    const tableSum = checksum(raw);
    sum = (sum + tableSum) >>> 0;
    const entry = 12 + tables.indexOf(table) * 16;
    sfnt.writeUInt32BE(table.tag, entry);
    sfnt.writeUInt32BE(tableSum, entry + 4);
    sfnt.writeUInt32BE(sfntOffset, entry + 8);
    sfnt.writeUInt32BE(table.length, entry + 12);
    sfntOffset += align4(table.length);
    if (table.tag !== headTag) {
      const data = await compressTable(raw);
      woffSize += align4(data.length);
      if (woffSize > maxBytes) return undefined;
      packed.set(table.tag, { checksum: tableSum, data, length: raw.length });
    }
  }
  if (!head) return undefined;
  const headSum = checksum(head);
  head.writeUInt32BE((0xb1b0_afba - checksum(sfnt) - sum) >>> 0, 8);
  const headData = await compressTable(head);
  packed.set(headTag, { checksum: headSum, data: headData, length: head.length });
  woffSize += align4(headData.length);
  if (woffSize > maxBytes) return undefined;

  signal?.throwIfAborted();
  const woff = Buffer.alloc(woffSize);
  woff.write("wOFF");
  woff.writeUInt32BE(face.flavor, 4);
  woff.writeUInt32BE(woffSize, 8);
  woff.writeUInt16BE(tables.length, 12);
  woff.writeUInt32BE(sfntOffset, 16);
  woff.writeUInt32BE(head.readUInt32BE(4), 20);
  let woffOffset = 44 + tables.length * 20;
  for (const table of [...tables].sort(byOffset)) {
    const { checksum: tableSum, data, length } = packed.get(table.tag)!;
    const entry = 44 + tables.indexOf(table) * 20;
    woff.writeUInt32BE(table.tag, entry);
    woff.writeUInt32BE(woffOffset, entry + 4);
    woff.writeUInt32BE(data.length, entry + 8);
    woff.writeUInt32BE(length, entry + 12);
    woff.writeUInt32BE(tableSum, entry + 16);
    data.copy(woff, woffOffset);
    woffOffset += align4(data.length);
  }
  return woff;
}

async function compressTable(raw: Buffer): Promise<Buffer> {
  if (raw.length <= 16) return raw;
  const compressed = await compress(raw);
  return compressed.length < raw.length ? compressed : raw;
}
