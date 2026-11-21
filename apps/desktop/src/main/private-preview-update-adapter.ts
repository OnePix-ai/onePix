import {
  compareUpdateVersions,
  UpdateAdapterFailure,
  type AdapterUpdateEvent,
  type AdapterUpdateObservation,
  type UpdateAdapter,
} from "./update-coordinator.js";

interface PrivatePreviewUpdateAdapterOptions {
  readonly currentVersion: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly readToken: () => string | undefined;
  readonly openExternal: (url: string) => Promise<void>;
  readonly fetch?: typeof fetch;
}

const releaseListURL = "https://api.github.com/repos/OnePix-ai/onePix/releases?per_page=100";
const releasePagePrefix = "https://github.com/OnePix-ai/onePix/releases/tag/v";
const requestTimeoutMs = 10_000;
const maximumResponseBytes = 1024 * 1024;

function installerSuffix(platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return `mac-${arch}-unsigned.dmg`;
  }
  if (platform === "win32" && arch === "x64") return "win-x64-unsigned.exe";
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function newestReleaseVersion(
  releases: readonly unknown[],
  currentVersion: string,
  suffix: string,
): string | undefined {
  let latestVersion: string | undefined;
  for (const release of releases) {
    if (
      !isRecord(release) || typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean" || typeof release.tag_name !== "string" ||
      !Array.isArray(release.assets)
    ) {
      throw new UpdateAdapterFailure("INTEGRITY", false);
    }
    if (release.draft || !release.prerelease || !release.tag_name.startsWith("v")) continue;
    const version = release.tag_name.slice(1);
    const comparison = compareUpdateVersions(version, latestVersion ?? currentVersion, "rc");
    if (comparison === undefined || comparison <= 0) continue;

    const expectedName = `onePix-${version}-${suffix}`;
    if (release.assets.some((asset: unknown) =>
      isRecord(asset) && asset.name === expectedName && asset.state === "uploaded" &&
      typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size > 0
    )) {
      latestVersion = version;
    }
  }
  return latestVersion;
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
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    return new UpdateAdapterFailure("AUTH_REQUIRED", false);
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

export class PrivatePreviewUpdateAdapter implements UpdateAdapter {
  readonly #options: PrivatePreviewUpdateAdapterOptions;
  readonly #installerSuffix: string | undefined;
  #disposed = false;
  #generation = 0;
  #latestVersion: string | undefined;
  #request: AbortController | undefined;

  constructor(options: PrivatePreviewUpdateAdapterOptions) {
    this.#options = options;
    this.#installerSuffix = installerSuffix(options.platform, options.arch);
  }

  async check(): Promise<AdapterUpdateObservation> {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
    const { currentVersion } = this.#options;
    const suffix = this.#installerSuffix;
    if (suffix === undefined || compareUpdateVersions(currentVersion, currentVersion, "rc") !== 0) {
      throw new UpdateAdapterFailure("UNAVAILABLE", false);
    }
    this.#latestVersion = undefined;
    this.#request?.abort();

    const token = this.#readToken();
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
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${token}`,
          },
          redirect: "error",
          signal: request.signal,
        });
      } catch {
        throw new UpdateAdapterFailure("NETWORK", true);
      }
      const failure = responseFailure(response);
      if (failure !== undefined) throw failure;
      const releases = await readReleaseList(response);
      if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
      if (request.signal.aborted) throw new UpdateAdapterFailure("NETWORK", true);

      const version = newestReleaseVersion(releases, currentVersion, suffix);
      this.#latestVersion = version;
      return version === undefined
        ? { generation, state: "not_available" }
        : {
          channel: "rc",
          generation,
          state: "available",
          release: { manual_install: true },
          version,
        };
    } finally {
      clearTimeout(timer);
      if (this.#request === request) this.#request = undefined;
      void response?.body?.cancel().catch(() => undefined);
    }
  }

  async download(version: string): Promise<void> {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
    if (version !== this.#latestVersion) throw new UpdateAdapterFailure("STATE", false);
    try {
      await this.#options.openExternal(`${releasePagePrefix}${version}`);
    } catch {
      throw new UpdateAdapterFailure("UNAVAILABLE", true);
    }
  }

  async install(): Promise<never> {
    throw new UpdateAdapterFailure("UNAVAILABLE", false);
  }

  subscribe(_listener: (event: AdapterUpdateEvent) => void): () => void {
    return () => undefined;
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#request?.abort();
    this.#latestVersion = undefined;
  }

  #readToken(): string {
    let token: string | undefined;
    try {
      token = this.#options.readToken()?.trim();
    } catch {
      throw new UpdateAdapterFailure("AUTH_REQUIRED", false);
    }
    if (token === undefined || !/^[\x21-\x7e]{1,512}$/u.test(token)) {
      throw new UpdateAdapterFailure("AUTH_REQUIRED", false);
    }
    return token;
  }
}
