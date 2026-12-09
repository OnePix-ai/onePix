import {
  compareUpdateVersions,
  releaseChannelForVersion,
  UpdateAdapterFailure,
  type AdapterUpdateEvent,
  type AdapterUpdateObservation,
  type UpdateAdapter,
  type UpdateChannel,
} from "./update-coordinator.js";

export interface PublicReleaseInstaller {
  readonly version: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly url: string;
}

interface PublicReleaseUpdateAdapterOptions {
  readonly currentVersion: string;
  readonly channel: UpdateChannel;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly installerCache: {
    download(asset: PublicReleaseInstaller, signal: AbortSignal, onProgress: (percent: number) => void): Promise<void>;
    hasVerifiedInstaller(asset: PublicReleaseInstaller, signal: AbortSignal): Promise<boolean>;
    verifiedPath(asset: PublicReleaseInstaller): Promise<string>;
  };
  readonly openInstaller: (path: string) => Promise<void>;
  readonly fetch?: typeof fetch;
}

const releaseListURL = "https://api.github.com/repos/OnePix-ai/onePix/releases?per_page=100";
const installerDownloadPrefix = "https://github.com/OnePix-ai/onePix/releases/download/v";
const requestTimeoutMs = 10_000;
const maximumResponseBytes = 1024 * 1024;

type InstallerTarget = readonly [platformAndArchitecture: string, extension: "dmg" | "exe"];

function installerTarget(platform: NodeJS.Platform, arch: string): InstallerTarget | undefined {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return [`mac-${arch}`, "dmg"];
  }
  if (platform === "win32" && arch === "x64") return ["win-x64", "exe"];
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function githubInstaller(
  assets: readonly unknown[],
  version: string,
  [platformAndArchitecture, extension]: InstallerTarget,
): PublicReleaseInstaller | undefined {
  const base = `onePix-${version}-${platformAndArchitecture}`;
  for (const name of [`${base}.${extension}`, `${base}-unsigned.${extension}`]) {
    const url = `${installerDownloadPrefix}${version}/${name}`;
    const asset = assets.find(value => isRecord(value) && value.name === name);
    if (
      isRecord(asset) && asset.state === "uploaded" &&
      typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size > 0 &&
      typeof asset.digest === "string" && /^sha256:[a-f0-9]{64}$/u.test(asset.digest) &&
      asset.browser_download_url === url
    ) {
      return Object.freeze({ version, name, size: asset.size, sha256: asset.digest.slice(7), url });
    }
  }
  return undefined;
}

function newestInstaller(
  releases: readonly unknown[],
  currentVersion: string,
  channel: UpdateChannel,
  target: InstallerTarget,
): PublicReleaseInstaller | undefined {
  let latest: PublicReleaseInstaller | undefined;
  for (const release of releases) {
    if (
      !isRecord(release) || typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean" || typeof release.tag_name !== "string" ||
      !Array.isArray(release.assets)
    ) {
      throw new UpdateAdapterFailure("INTEGRITY", false);
    }
    if (release.draft || !release.tag_name.startsWith("v") || (channel === "stable" && release.prerelease)) continue;
    const version = release.tag_name.slice(1);
    if (releaseChannelForVersion(version) !== (release.prerelease ? "rc" : "stable")) continue;
    const comparison = compareUpdateVersions(version, latest?.version ?? currentVersion);
    if (comparison === undefined || comparison <= 0) continue;

    const installer = githubInstaller(release.assets, version, target);
    if (installer !== undefined) latest = installer;
  }
  return latest;
}

function responseFailure(response: Response): UpdateAdapterFailure | undefined {
  if (response.redirected || (response.url !== "" && response.url !== releaseListURL)) {
    return new UpdateAdapterFailure("INTEGRITY", false);
  }
  if (response.status === 200) {
    if (/;\s*rel="next"/u.test(response.headers.get("link") ?? "")) {
      return new UpdateAdapterFailure("UNAVAILABLE", false);
    }
    return undefined;
  }
  if (
    response.status === 429 || response.status >= 500 ||
    (response.status === 403 && (
      response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")
    ))
  ) {
    return new UpdateAdapterFailure("NETWORK", true);
  }
  return new UpdateAdapterFailure("UNAVAILABLE", false);
}

async function readReleaseList(response: Response): Promise<readonly unknown[]> {
  const reader = response.body?.getReader();
  const contentLength = Number(response.headers.get("content-length"));
  if (reader === undefined || contentLength > maximumResponseBytes) {
    reader?.releaseLock();
    throw new UpdateAdapterFailure("INTEGRITY", false);
  }
  try {
    const buffer = Buffer.alloc(maximumResponseBytes);
    let bytes = 0;
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        throw new UpdateAdapterFailure("NETWORK", true);
      }
      if (chunk.done) break;
      const nextSize = bytes + chunk.value.byteLength;
      if (nextSize > maximumResponseBytes) throw new UpdateAdapterFailure("INTEGRITY", false);
      buffer.set(chunk.value, bytes);
      bytes = nextSize;
    }

    let releases: unknown;
    try {
      releases = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes)));
    } catch {
      throw new UpdateAdapterFailure("INTEGRITY", false);
    }
    if (!Array.isArray(releases) || releases.length > 100) {
      throw new UpdateAdapterFailure("INTEGRITY", false);
    }
    return releases;
  } finally {
    reader.releaseLock();
  }
}

export class PublicReleaseUpdateAdapter implements UpdateAdapter {
  readonly #options: PublicReleaseUpdateAdapterOptions;
  readonly #target: InstallerTarget | undefined;
  readonly #listeners = new Set<(event: AdapterUpdateEvent) => void>();
  #disposed = false;
  #disposal: Promise<void> | undefined;
  #generation = 0;
  #installer: PublicReleaseInstaller | undefined;
  #verifiedInstaller: PublicReleaseInstaller | undefined;
  #request: AbortController | undefined;
  #download: { controller: AbortController; promise: Promise<void> } | undefined;
  #opening: Promise<void> | undefined;

  constructor(options: PublicReleaseUpdateAdapterOptions) {
    this.#options = options;
    this.#target = installerTarget(options.platform, options.arch);
  }

  async check(): Promise<AdapterUpdateObservation> {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
    const { currentVersion, channel } = this.#options;
    const target = this.#target;
    if (target === undefined || releaseChannelForVersion(currentVersion) !== channel) {
      throw new UpdateAdapterFailure("UNAVAILABLE", false);
    }
    this.#installer = undefined;
    this.#cancelDownload();
    this.#request?.abort();

    const generation = ++this.#generation;
    const request = new AbortController();
    this.#request = request;
    const timer = setTimeout(() => request.abort(), requestTimeoutMs);
    let response: Response | undefined;
    try {
      try {
        response = await (this.#options.fetch ?? globalThis.fetch)(releaseListURL, {
          cache: "no-store",
          credentials: "omit",
          headers: { accept: "application/vnd.github+json" },
          redirect: "error",
          signal: request.signal,
        });
      } catch {
        throw new UpdateAdapterFailure("NETWORK", true);
      }
      const failure = responseFailure(response);
      if (failure !== undefined) throw failure;
      const releases = await readReleaseList(response);
      if (request.signal.aborted) throw new UpdateAdapterFailure("NETWORK", true);
      clearTimeout(timer);

      const installer = newestInstaller(releases, currentVersion, channel, target);
      const cached = installer !== undefined &&
        await this.#options.installerCache.hasVerifiedInstaller(installer, request.signal);
      if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
      if (request.signal.aborted) throw new UpdateAdapterFailure("NETWORK", true);
      this.#installer = installer;
      this.#verifiedInstaller = cached ? installer : undefined;
      return installer === undefined
        ? { generation, state: "not_available" }
        : {
          ...(cached ? { cachedInstaller: "verified" } : {}),
          channel: releaseChannelForVersion(installer.version)!,
          generation,
          state: "available",
          release: { manual_install: true },
          version: installer.version,
        };
    } finally {
      clearTimeout(timer);
      if (this.#request === request) this.#request = undefined;
      void response?.body?.cancel().catch(() => undefined);
    }
  }

  getInstaller(version: string): PublicReleaseInstaller | undefined {
    return this.#installer?.version === version ? this.#installer : undefined;
  }

  download(version: string): Promise<void> {
    if (this.#disposed) return Promise.reject(new UpdateAdapterFailure("UNAVAILABLE", false));
    const installer = this.getInstaller(version);
    if (installer === undefined) return Promise.reject(new UpdateAdapterFailure("STATE", false));
    const previous = this.#download;
    if (previous !== undefined && !previous.controller.signal.aborted) return previous.promise;
    if (this.#verifiedInstaller === installer) return Promise.resolve();

    const generation = this.#generation;
    const controller = new AbortController();
    const previousFinished = previous?.promise.catch(() => undefined) ?? Promise.resolve();
    const promise = previousFinished.then(() => this.#runDownload(installer, generation, controller));
    this.#download = { controller, promise };
    const clear = () => {
      if (this.#download?.controller === controller) this.#download = undefined;
    };
    void promise.then(clear, clear);
    return promise;
  }

  cancelDownload(version: string): boolean {
    const installer = this.getInstaller(version);
    const download = this.#download;
    if (installer === undefined || this.#verifiedInstaller === installer ||
      download === undefined || download.controller.signal.aborted) {
      return false;
    }
    download.controller.abort();
    return true;
  }

  openInstaller(version: string): Promise<void> {
    if (this.#disposed) return Promise.reject(new UpdateAdapterFailure("UNAVAILABLE", false));
    const installer = this.getInstaller(version);
    if (installer === undefined || this.#verifiedInstaller !== installer) {
      return Promise.reject(new UpdateAdapterFailure("STATE", false));
    }
    if (this.#opening !== undefined) return this.#opening;

    const promise = this.#openVerifiedInstaller(installer, this.#generation);
    this.#opening = promise;
    const clear = () => {
      if (this.#opening === promise) this.#opening = undefined;
    };
    void promise.then(clear, clear);
    return promise;
  }

  async install(): Promise<never> {
    throw new UpdateAdapterFailure("UNAVAILABLE", false);
  }

  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void {
    if (this.#disposed) return () => undefined;
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  dispose(): Promise<void> {
    if (this.#disposal !== undefined) return this.#disposal;
    const download = this.#download?.promise;
    this.#disposed = true;
    this.#request?.abort();
    this.#installer = undefined;
    this.#cancelDownload();
    this.#listeners.clear();
    this.#disposal = download?.catch(() => undefined) ?? Promise.resolve();
    return this.#disposal;
  }

  #cancelDownload(): void {
    this.#download?.controller.abort();
    this.#verifiedInstaller = undefined;
    this.#opening = undefined;
  }

  #requireCurrent(installer: PublicReleaseInstaller, generation: number): void {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
    if (installer !== this.#installer || generation !== this.#generation) {
      throw new UpdateAdapterFailure("STATE", false);
    }
  }

  #requireCurrentDownload(
    installer: PublicReleaseInstaller,
    generation: number,
    controller: AbortController,
  ): void {
    this.#requireCurrent(installer, generation);
    if (controller.signal.aborted) throw new UpdateAdapterFailure("STATE", false);
  }

  async #runDownload(
    installer: PublicReleaseInstaller,
    generation: number,
    controller: AbortController,
  ): Promise<void> {
    this.#requireCurrentDownload(installer, generation, controller);
    const { version } = installer;
    try {
      await this.#options.installerCache.download(installer, controller.signal, percent => {
        if (
          this.#download?.controller === controller && !controller.signal.aborted &&
          this.#verifiedInstaller !== installer && Number.isFinite(percent) && percent >= 0 && percent <= 100
        ) {
          this.#emit({ generation, percent, type: "download-progress", version });
        }
      });
    } catch (error) {
      this.#requireCurrentDownload(installer, generation, controller);
      if (error instanceof UpdateAdapterFailure) {
        throw new UpdateAdapterFailure(error.updateCode, error.retryable);
      }
      throw new UpdateAdapterFailure("NETWORK", true);
    }
    this.#requireCurrentDownload(installer, generation, controller);
    this.#verifiedInstaller = installer;
    this.#emit({ channel: releaseChannelForVersion(version)!, generation, integrity: "verified", type: "installer-downloaded", version });
  }

  async #openVerifiedInstaller(installer: PublicReleaseInstaller, generation: number): Promise<void> {
    let path: string;
    try {
      path = await this.#options.installerCache.verifiedPath(installer);
    } catch (error) {
      this.#requireCurrent(installer, generation);
      this.#verifiedInstaller = undefined;
      if (error instanceof UpdateAdapterFailure) {
        throw new UpdateAdapterFailure(error.updateCode, error.retryable);
      }
      throw new UpdateAdapterFailure("INTEGRITY", false);
    }
    this.#requireCurrent(installer, generation);
    try {
      await this.#options.openInstaller(path);
    } catch {
      throw new UpdateAdapterFailure("UNAVAILABLE", true);
    }
  }

  #emit(event: AdapterUpdateEvent): void {
    for (const listener of [...this.#listeners]) {
      if (this.#disposed || event.generation !== this.#generation) break;
      try {
        listener(event);
      } catch {
        // A subscriber must not interrupt update ownership.
      }
    }
  }
}
