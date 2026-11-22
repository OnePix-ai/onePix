import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { markInstallerProvenance } from "./public-installer-provenance.js";
import type { PublicReleaseInstaller } from "./public-release-update-adapter.js";
import { compareUpdateVersions, UpdateAdapterFailure } from "./update-coordinator.js";

const releaseDownloadPrefix = "https://github.com/OnePix-ai/onePix/releases/download/v";
const deliveryHost = "release-assets.githubusercontent.com";
const maximumInstallerBytes = 400 * 1024 * 1024;
const downloadTimeoutMs = 15 * 60_000;
const cachedVerificationTimeoutMs = 30_000;
const noFollow = constants.O_NOFOLLOW ?? 0;
const readFlags = constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0);
const installerSuffixes = ["mac-arm64.dmg", "mac-arm64-unsigned.dmg", "mac-x64.dmg",
  "mac-x64-unsigned.dmg", "win-x64.exe", "win-x64-unsigned.exe"];

type MarkProvenance = (path: string) => Promise<void>;

interface CacheLocation {
  readonly path: string;
  readonly directory: string;
  readonly assertDirectories: () => Promise<void>;
}

function integrityFailure(): UpdateAdapterFailure {
  return new UpdateAdapterFailure("INTEGRITY", false);
}

function validateAsset(asset: PublicReleaseInstaller): void {
  const channel = asset.version.includes("-rc.") ? "rc" : "stable";
  if (/\s/u.test(asset.version) || compareUpdateVersions(asset.version, asset.version, channel) !== 0 ||
    !installerSuffixes.some(suffix => asset.name === `onePix-${asset.version}-${suffix}`) ||
    !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maximumInstallerBytes ||
    asset.sha256.length !== 64 || !/^[a-f0-9]{64}$/u.test(asset.sha256) ||
    asset.url !== `${releaseDownloadPrefix}${asset.version}/${asset.name}`) {
    throw integrityFailure();
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function sameIdentity(first: BigIntStats, second: BigIntStats): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

function sameRegularFile(first: BigIntStats, second: BigIntStats): boolean {
  return sameIdentity(first, second) && second.isFile() && second.nlink === 1n &&
    first.mode === second.mode && first.size === second.size;
}

function sameFile(first: BigIntStats, second: BigIntStats): boolean {
  return sameRegularFile(first, second) && first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs;
}

async function fileMetadata(path: string): Promise<BigIntStats | undefined> {
  let metadata: BigIntStats;
  try {
    metadata = await lstat(path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  if (!metadata.isFile() || metadata.nlink !== 1n || await realpath(path) !== path) {
    throw integrityFailure();
  }
  return metadata;
}

async function directoryMetadata(path: string): Promise<BigIntStats> {
  let metadata: BigIntStats;
  try {
    metadata = await lstat(path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw integrityFailure();
    throw error;
  }
  if (!metadata.isDirectory() || await realpath(path) !== path ||
    (process.platform !== "win32" && (metadata.mode & 0o022n) !== 0n)) {
    throw integrityFailure();
  }
  return metadata;
}

async function assertFileUnchanged(
  path: string,
  handle: FileHandle,
  before: BigIntStats,
  location: CacheLocation,
): Promise<void> {
  const held = await handle.stat({ bigint: true });
  const named = await fileMetadata(path);
  await location.assertDirectories();
  if (named === undefined || !sameFile(before, named) || !sameFile(before, held)) {
    throw integrityFailure();
  }
}

async function matchesAsset(
  handle: FileHandle,
  asset: PublicReleaseInstaller,
  signal?: AbortSignal,
): Promise<boolean> {
  const digest = createHash("sha256");
  let bytes = 0;
  for await (const chunk of handle.createReadStream({ autoClose: false, start: 0, end: asset.size - 1 })) {
    signal?.throwIfAborted();
    bytes += chunk.length;
    digest.update(chunk);
  }
  return bytes === asset.size && digest.digest("hex") === asset.sha256;
}

async function markVerifiedFile(
  location: CacheLocation,
  path: string,
  handle: FileHandle,
  before: BigIntStats,
  asset: PublicReleaseInstaller,
  mark: MarkProvenance,
  signal?: AbortSignal,
): Promise<void> {
  await assertFileUnchanged(path, handle, before, location);
  signal?.throwIfAborted();
  try {
    await mark(path);
  } catch {
    throw new UpdateAdapterFailure("UNAVAILABLE", true);
  }
  const marked = await handle.stat({ bigint: true });
  if (!sameRegularFile(before, marked)) throw integrityFailure();
  // Extended attributes can legitimately update timestamps. Verify the bytes again
  // when that happens while keeping the original file handle and identity.
  if (!sameFile(before, marked) && !await matchesAsset(handle, asset, signal)) {
    throw integrityFailure();
  }
  await assertFileUnchanged(path, handle, marked, location);
}

async function verifiedFile(
  location: CacheLocation,
  asset: PublicReleaseInstaller,
  mark: MarkProvenance,
  signal?: AbortSignal,
): Promise<boolean> {
  await location.assertDirectories();
  const before = await fileMetadata(location.path);
  if (before === undefined || before.size !== BigInt(asset.size)) return false;

  const handle = await open(location.path, readFlags);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!sameFile(before, opened)) throw integrityFailure();
    const matches = await matchesAsset(handle, asset, signal);
    if (!matches) {
      await assertFileUnchanged(location.path, handle, before, location);
      return false;
    }
    await markVerifiedFile(location, location.path, handle, before, asset, mark, signal);
    return true;
  } finally {
    await handle.close();
  }
}

function closeResponse(response?: Response): void {
  void response?.body?.cancel().catch(() => undefined);
}

function deliveryURL(location: string | null): string {
  let url: URL;
  try {
    if (location === null || location.length > 8_192) throw integrityFailure();
    url = new URL(location);
  } catch {
    throw integrityFailure();
  }
  if (url.protocol !== "https:" || url.host !== deliveryHost || url.username !== "" ||
    url.password !== "" || url.hash !== "") {
    throw integrityFailure();
  }
  return url.href;
}

function mapFailure(error: unknown, signal?: AbortSignal): UpdateAdapterFailure {
  if (signal?.aborted) return new UpdateAdapterFailure("NETWORK", true);
  if (error instanceof UpdateAdapterFailure) return error;
  return new UpdateAdapterFailure("UNAVAILABLE", true);
}

export class PublicInstallerCache {
  readonly #cacheRoot: string;
  readonly #fetch: typeof fetch;
  readonly #mark: MarkProvenance;

  constructor(options: { cacheRoot: string; fetch?: typeof fetch; markProvenance?: MarkProvenance }) {
    if (!isAbsolute(options.cacheRoot)) throw integrityFailure();
    this.#cacheRoot = resolve(options.cacheRoot);
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#mark = options.markProvenance ?? markInstallerProvenance;
  }

  async download(
    asset: PublicReleaseInstaller,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ): Promise<void> {
    const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(downloadTimeoutMs)]);
    try {
      downloadSignal.throwIfAborted();
      const location = await this.#location(asset, true);
      if (!await verifiedFile(location, asset, this.#mark, downloadSignal)) {
        await this.#downloadFile(location, asset, downloadSignal, onProgress);
      }
      downloadSignal.throwIfAborted();
      onProgress(100);
    } catch (error) {
      throw mapFailure(error, downloadSignal);
    }
  }

  async verifiedPath(asset: PublicReleaseInstaller): Promise<string> {
    try {
      const location = await this.#location(asset, false);
      if (!await verifiedFile(location, asset, this.#mark)) throw integrityFailure();
      return location.path;
    } catch (error) {
      const failure = mapFailure(error);
      throw new UpdateAdapterFailure(failure.updateCode, true);
    }
  }

  async hasVerifiedInstaller(asset: PublicReleaseInstaller, signal: AbortSignal): Promise<boolean> {
    const verificationSignal = AbortSignal.any([signal, AbortSignal.timeout(cachedVerificationTimeoutMs)]);
    try {
      verificationSignal.throwIfAborted();
      const location = await this.#location(asset, false);
      const verified = await verifiedFile(location, asset, this.#mark, verificationSignal);
      return verified && !verificationSignal.aborted;
    } catch {
      return false;
    }
  }

  async #location(asset: PublicReleaseInstaller, create: boolean): Promise<CacheLocation> {
    validateAsset(asset);
    const directory = join(this.#cacheRoot, "public-installers");
    const rootMetadata = await directoryMetadata(this.#cacheRoot);
    if (create) {
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    const metadata = await directoryMetadata(directory);
    return {
      path: join(directory, asset.name),
      directory,
      assertDirectories: async () => {
        if (!sameIdentity(rootMetadata, await directoryMetadata(this.#cacheRoot)) ||
            !sameIdentity(metadata, await directoryMetadata(directory))) {
          throw integrityFailure();
        }
      },
    };
  }

  async #downloadFile(
    location: CacheLocation,
    asset: PublicReleaseInstaller,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ): Promise<void> {
    const response = await this.#response(asset.url, signal);
    const tempPath = join(location.directory, `.${randomUUID()}.part`);
    try {
      const length = response.headers.get("content-length");
      if (response.body === null || (length !== null && Number(length) !== asset.size)) {
        throw integrityFailure();
      }
      signal.throwIfAborted();
      await location.assertDirectories();
      const handle = await open(tempPath, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
      let created: BigIntStats | undefined;
      try {
        created = await handle.stat({ bigint: true });
        const reader = response.body.getReader();
        const abortRead = () => { void reader.cancel().catch(() => undefined); };
        signal.addEventListener("abort", abortRead, { once: true });
        try {
          const digest = createHash("sha256");
          let bytes = 0;
          let percent = 0;
          while (true) {
            signal.throwIfAborted();
            const chunk = await reader.read().catch(() => {
              throw new UpdateAdapterFailure("NETWORK", true);
            });
            signal.throwIfAborted();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > asset.size) throw integrityFailure();
            digest.update(chunk.value);
            await handle.writeFile(chunk.value);
            const nextPercent = Math.min(99, Math.floor(100 * bytes / asset.size));
            if (nextPercent > percent) {
              percent = nextPercent;
              onProgress(percent);
            }
          }
          if (bytes !== asset.size || digest.digest("hex") !== asset.sha256) throw integrityFailure();
        } finally {
          signal.removeEventListener("abort", abortRead);
          reader.releaseLock();
        }
        await handle.sync();
        const written = await handle.stat({ bigint: true });
        const namedTemp = await fileMetadata(tempPath);
        if (namedTemp === undefined || !sameFile(written, namedTemp) ||
            written.size !== BigInt(asset.size) || !sameIdentity(created, written)) {
          throw integrityFailure();
        }
        await markVerifiedFile(location, tempPath, handle, written, asset, this.#mark, signal);
        await fileMetadata(location.path);
        await location.assertDirectories();
        signal.throwIfAborted();
        // A verified file replaces a damaged regular cache entry atomically.
        await rename(tempPath, location.path);
      } finally {
        await handle.close();
        const remaining = await fileMetadata(tempPath);
        if (created !== undefined && remaining !== undefined && sameIdentity(created, remaining)) {
          await unlink(tempPath);
        }
      }
    } finally {
      closeResponse(response);
    }
  }

  async #response(initialURL: string, signal: AbortSignal): Promise<Response> {
    let url = initialURL;
    for (let index = 0; index < 2; index++) {
      signal.throwIfAborted();
      let response: Response;
      try {
        response = await this.#fetch(url, {
          cache: "no-store",
          credentials: "omit",
          redirect: "manual",
          signal,
        });
      } catch {
        throw new UpdateAdapterFailure("NETWORK", true);
      }
      if (response.redirected || (response.url !== "" && response.url !== url)) {
        closeResponse(response);
        throw integrityFailure();
      }
      if (response.status === 200) return response;
      closeResponse(response);
      if (index === 0 && [301, 302, 303, 307, 308].includes(response.status)) {
        url = deliveryURL(response.headers.get("location"));
        continue;
      }
      if (response.status >= 300 && response.status < 400) throw integrityFailure();
      const retryable = response.status === 429 || response.status >= 500;
      throw new UpdateAdapterFailure(retryable ? "NETWORK" : "UNAVAILABLE", retryable);
    }
    throw integrityFailure();
  }
}
