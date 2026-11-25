import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { MAX_RESOURCE_ATTACHMENT_BYTES } from "@onepix/domain";
import { encodeWoffFace, readSfntFaces, type FontSource } from "./sfnt.js";

const fileExtension = /\.(?:ttf|otf|ttc|otc)$/iu;
const fontId = /^system-font-[a-f0-9]{64}$/u;
const maxFontFileBytes = 128 * 1024 * 1024;
const maxDirectoryEntries = 8192;
const maxCatalogFaces = 4096;
const maxDirectoryDepth = 8;
const defaultResults = 16;
const maxResults = 50;
const maxQueryLength = 128;

export interface SystemFontFace {
  readonly id: string;
  readonly family: string;
  readonly aliases: readonly string[];
  readonly style: string;
  readonly weight: number;
}

export interface LoadedSystemFont {
  readonly face: SystemFontFace;
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly media_type: "font/woff";
}

interface CatalogEntry {
  readonly file: string;
  readonly index: number;
  readonly stamp: string;
  readonly face: SystemFontFace;
}

/** Host-owned font discovery. Caller input can select only a catalog identifier. */
export class SystemFontCatalog {
  readonly #roots: readonly string[];
  #entries?: ReadonlyMap<string, CatalogEntry>;

  constructor(options: { readonly roots?: readonly string[] } = {}) {
    this.#roots = [...new Set((options.roots ?? systemFontRoots()).filter(isAbsolute).map(root => resolve(root)))];
  }

  async list(input: { readonly query?: string; readonly limit?: number } = {}, signal?: AbortSignal): Promise<readonly SystemFontFace[]> {
    const { query = "", limit = defaultResults } = input;
    if (typeof query !== "string" || query.length > maxQueryLength || !Number.isInteger(limit) || limit < 1 || limit > maxResults) {
      throw new TypeError("System font query is invalid");
    }
    const normalized = normalize(query);
    const entries = await this.#scan(signal);
    this.#entries = entries;
    return [...entries.values()]
      .map(({ face }) => ({ face, rank: matchRank(face, normalized) }))
      .filter(({ rank }) => rank < 3)
      .sort((left, right) => left.rank - right.rank || compareFaces(left.face, right.face))
      .slice(0, limit)
      .map(({ face }) => face);
  }

  async load(id: string, signal?: AbortSignal): Promise<LoadedSystemFont> {
    signal?.throwIfAborted();
    if (typeof id !== "string" || !fontId.test(id)) throw new Error("System font is unavailable");
    const entries = this.#entries ?? await this.#scan(signal);
    this.#entries = entries;
    const entry = entries.get(id);
    if (!entry) throw new Error("System font is unavailable");
    const bytes = await withFontSource(entry.file, signal, async (source, stamp) => {
      if (entry.stamp !== stamp) return undefined;
      const face = (await readSfntFaces(source)).find(face => face.index === entry.index);
      return face && encodeWoffFace(source, face, MAX_RESOURCE_ATTACHMENT_BYTES, signal);
    });
    if (!bytes) throw new Error("System font is unavailable");
    return { face: entry.face, bytes, digest: createHash("sha256").update(bytes).digest("hex"), media_type: "font/woff" };
  }

  async #scan(signal?: AbortSignal): Promise<ReadonlyMap<string, CatalogEntry>> {
    const entries = new Map<string, CatalogEntry>();
    const directories = new Set<string>();
    const budget = { remaining: maxDirectoryEntries };
    for (const root of this.#roots) {
      signal?.throwIfAborted();
      const canonical = await realpath(root).catch(() => undefined);
      if (!canonical || directories.has(canonical)) continue;
      directories.add(canonical);
      for await (const file of fontFiles(canonical, 0, budget, signal)) {
        const discovered = await withFontSource(file, signal, async (source, stamp) => ({ faces: await readSfntFaces(source), stamp }));
        if (!discovered) continue;
        for (const { index, family, aliases, style, weight } of discovered.faces) {
          const id = `system-font-${createHash("sha256").update(JSON.stringify([file, discovered.stamp, index])).digest("hex")}`;
          const face = Object.freeze({ id, family, aliases: Object.freeze([...aliases]), style, weight });
          entries.set(id, { file, index, stamp: discovered.stamp, face });
          if (entries.size >= maxCatalogFaces) return entries;
        }
      }
      if (budget.remaining === 0) break;
    }
    signal?.throwIfAborted();
    return entries;
  }
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/gu, " ");
}

function matchRank(face: SystemFontFace, query: string): number {
  if (!query) return 0;
  const names = [face.family, ...face.aliases].map(normalize);
  if (names.includes(query)) return 0;
  if (names.some(name => name.startsWith(query))) return 1;
  return names.some(name => name.includes(query)) ? 2 : 3;
}

function compareFaces(left: SystemFontFace, right: SystemFontFace): number {
  return left.family.localeCompare(right.family, "en") ||
    Number(right.style === "Regular") - Number(left.style === "Regular") ||
    Math.abs(left.weight - 400) - Math.abs(right.weight - 400) ||
    left.style.localeCompare(right.style, "en") || left.id.localeCompare(right.id, "en");
}

function systemFontRoots(): readonly string[] {
  const home = homedir();
  switch (process.platform) {
    case "darwin":
      return [join(home, "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts",
        "/System/Library/AssetsV2/com_apple_MobileAsset_Font6",
        "/System/Library/AssetsV2/com_apple_MobileAsset_Font7",
        "/System/Library/AssetsV2/com_apple_MobileAsset_Font8"];
    case "win32":
      return [join(process.env.LOCALAPPDATA || join(home, "AppData/Local"), "Microsoft/Windows/Fonts"),
        join(process.env.WINDIR || "C:\\Windows", "Fonts")];
    case "linux":
      return [join(process.env.XDG_DATA_HOME || join(home, ".local/share"), "fonts"), join(home, ".fonts"),
        ...(process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(delimiter).filter(isAbsolute).map(dir => join(dir, "fonts"))];
    default:
      return [];
  }
}

async function* fontFiles(directory: string, depth: number, budget: { remaining: number }, signal?: AbortSignal): AsyncGenerator<string> {
  if (depth > maxDirectoryDepth || budget.remaining === 0) return;
  try {
    if (await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) return;
    const entries = await opendir(directory);
    for await (const entry of entries) {
      signal?.throwIfAborted();
      if (budget.remaining === 0) return;
      budget.remaining -= 1;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) yield* fontFiles(path, depth + 1, budget, signal);
      else if (entry.isFile() && fileExtension.test(entry.name)) yield path;
    }
  } catch {
    signal?.throwIfAborted();
  }
}

function fileStamp(metadata: BigIntStats): string | undefined {
  if (!metadata.isFile() || metadata.nlink !== 1n || metadata.size < 12n || metadata.size > BigInt(maxFontFileBytes)) return undefined;
  return [metadata.dev, metadata.ino, metadata.size, metadata.mtimeNs, metadata.ctimeNs].join(":");
}

async function withFontSource<T>(file: string, signal: AbortSignal | undefined, read: (source: FontSource, stamp: string) => Promise<T>): Promise<T | undefined> {
  signal?.throwIfAborted();
  try {
    if (await realpath(file) !== file) return undefined;
    const before = await lstat(file, { bigint: true });
    const stamp = fileStamp(before);
    if (!stamp) return undefined;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (fileStamp(await handle.stat({ bigint: true })) !== stamp) return undefined;
      const size = Number(before.size);
      const result = await read({
        size,
        async read(offset, length) {
          if (offset < 0 || length < 0 || offset + length > size) throw new Error("Font read exceeds the file bounds");
          const bytes = Buffer.allocUnsafe(length);
          let readBytes = 0;
          while (readBytes < length) {
            signal?.throwIfAborted();
            const { bytesRead } = await handle.read(bytes, readBytes, Math.min(length - readBytes, 1024 * 1024), offset + readBytes);
            if (!bytesRead) throw new Error("Font changed during read");
            readBytes += bytesRead;
          }
          return bytes;
        },
      }, stamp);
      if (fileStamp(await handle.stat({ bigint: true })) !== stamp || fileStamp(await lstat(file, { bigint: true })) !== stamp ||
        await realpath(file) !== file) return undefined;
      signal?.throwIfAborted();
      return result;
    } finally {
      await handle.close();
    }
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}
