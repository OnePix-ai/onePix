import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

const MAX_CACHE_ENTRIES = 100_000;
const MAX_CACHE_BYTES = Number.MAX_SAFE_INTEGER;

export interface OnePixCacheStatus {
  readonly bytes: number;
  readonly entries: number;
}

export interface OnePixCacheServiceOptions {
  readonly cacheRoot: string;
  confirm(status: OnePixCacheStatus): Promise<boolean>;
}

interface CacheEntrySnapshot {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly kind: "directory" | "file";
  readonly path: string;
  readonly size: bigint;
}

export class OnePixCacheService {
  readonly #cacheRoot: string;
  readonly #confirm: OnePixCacheServiceOptions["confirm"];
  #lane: Promise<void> = Promise.resolve();

  constructor(options: OnePixCacheServiceOptions) {
    if (
      !isAbsolute(options.cacheRoot) ||
      normalize(options.cacheRoot) !== options.cacheRoot ||
      options.cacheRoot.includes("\u0000") ||
      typeof options.confirm !== "function"
    ) {
      throw new Error("Invalid cache service");
    }
    this.#cacheRoot = options.cacheRoot;
    this.#confirm = options.confirm;
  }

  status(): Promise<OnePixCacheStatus> {
    return this.#enqueue(async () => summarize(await snapshotCache(this.#cacheRoot)));
  }

  clear(): Promise<{
    readonly cleared: boolean;
    readonly removed: OnePixCacheStatus;
  }> {
    return this.#enqueue(async () => {
      const before = await snapshotCache(this.#cacheRoot);
      const status = summarize(before);
      let confirmed = false;
      try {
        confirmed = await this.#confirm(status);
      } catch {
        throw new CacheOperationError();
      }
      if (!confirmed) {
        return Object.freeze({
          cleared: false,
          removed: Object.freeze({ bytes: 0, entries: 0 }),
        });
      }

      const current = await snapshotCache(this.#cacheRoot);
      if (!sameSnapshot(before, current)) throw new CacheOperationError();
      const children = await readdir(this.#cacheRoot);
      for (const name of children) {
        if (name.length === 0 || name === "." || name === "..") {
          throw new CacheOperationError();
        }
        await rm(join(this.#cacheRoot, name), { force: false, recursive: true });
      }
      const after = await snapshotCache(this.#cacheRoot);
      if (after.length !== 0) throw new CacheOperationError();
      return Object.freeze({ cleared: true, removed: status });
    });
  }

  #enqueue<Value>(operation: () => Promise<Value>): Promise<Value> {
    const result = this.#lane.then(operation);
    this.#lane = result.then(() => undefined, () => undefined);
    return result;
  }
}

class CacheOperationError extends Error {
  constructor() {
    super("Cache operation failed");
    this.name = "CacheOperationError";
  }
}

async function snapshotCache(root: string): Promise<readonly CacheEntrySnapshot[]> {
  try {
    const rootMetadata = await lstat(root, { bigint: true });
    if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
      throw new CacheOperationError();
    }
    const canonicalRoot = await realpath(root);
    const entries: CacheEntrySnapshot[] = [];
    const visit = async (directory: string): Promise<void> => {
      for (const name of (await readdir(directory)).sort()) {
        if (entries.length >= MAX_CACHE_ENTRIES) throw new CacheOperationError();
        const path = join(directory, name);
        const metadata = await lstat(path, { bigint: true });
        if (metadata.isSymbolicLink()) throw new CacheOperationError();
        const canonical = await realpath(path);
        if (!containedBy(canonicalRoot, canonical)) throw new CacheOperationError();
        if (metadata.isDirectory()) {
          entries.push(Object.freeze({
            dev: metadata.dev,
            ino: metadata.ino,
            kind: "directory",
            path: relative(canonicalRoot, canonical),
            size: 0n,
          }));
          await visit(path);
        } else if (metadata.isFile() && metadata.nlink === 1n) {
          entries.push(Object.freeze({
            dev: metadata.dev,
            ino: metadata.ino,
            kind: "file",
            path: relative(canonicalRoot, canonical),
            size: metadata.size,
          }));
        } else {
          throw new CacheOperationError();
        }
      }
    };
    await visit(root);
    const rootAfter = await lstat(root, { bigint: true });
    if (
      rootAfter.dev !== rootMetadata.dev ||
      rootAfter.ino !== rootMetadata.ino ||
      rootAfter.isSymbolicLink() ||
      await realpath(root) !== canonicalRoot
    ) {
      throw new CacheOperationError();
    }
    return Object.freeze(entries);
  } catch (error) {
    if (error instanceof CacheOperationError) throw error;
    throw new CacheOperationError();
  }
}

function summarize(entries: readonly CacheEntrySnapshot[]): OnePixCacheStatus {
  let bytes = 0n;
  for (const entry of entries) {
    bytes += entry.size;
    if (bytes > BigInt(MAX_CACHE_BYTES)) throw new CacheOperationError();
  }
  return Object.freeze({ bytes: Number(bytes), entries: entries.length });
}

function sameSnapshot(
  before: readonly CacheEntrySnapshot[],
  after: readonly CacheEntrySnapshot[],
): boolean {
  return before.length === after.length && before.every((expected, index) => {
    const actual = after[index];
    return actual !== undefined &&
      actual.dev === expected.dev &&
      actual.ino === expected.ino &&
      actual.kind === expected.kind &&
      actual.path === expected.path &&
      actual.size === expected.size;
  });
}

function containedBy(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path.length > 0 && path !== ".." && !path.startsWith(`..${sep}`)
    && !isAbsolute(path);
}
