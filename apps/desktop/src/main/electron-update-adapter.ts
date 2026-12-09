import { updateReleaseNotesText } from "./update-release-notes.js";
import type { UpdateReleaseMetadata } from "@onepix/contracts";
import type {
  AdapterUpdateEvent,
  AdapterUpdateObservation,
  UpdateAdapter,
  UpdateChannel,
} from "./update-coordinator.js";
import { compareUpdateVersions, releaseChannelForVersion, UpdateAdapterFailure } from "./update-coordinator.js";

type NativeUpdaterEvent = "download-progress" | "error" | "update-downloaded";
type NativeUpdaterListener = (...args: unknown[]) => void;
interface NativeCancellationToken { cancel(): void }

interface NativeDownload {
  readonly version: string;
  cancelled: boolean;
  started: boolean;
  token?: NativeCancellationToken;
}

export interface ElectronUpdaterPort {
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  channel: string | null;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(token?: NativeCancellationToken): Promise<unknown>;
  logger: unknown;
  on(event: NativeUpdaterEvent, listener: NativeUpdaterListener): void;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
  removeListener(event: NativeUpdaterEvent, listener: NativeUpdaterListener): void;
  setFeedURL(options: Readonly<Record<string, unknown>>): void;
}

export interface ElectronUpdateAdapterOptions {
  readonly channel: UpdateChannel;
  readonly currentVersion: string;
  readonly loadUpdater?: () => Promise<ElectronUpdaterPort>;
}

const githubFeedIdentity = Object.freeze({
  owner: "OnePix-ai",
  provider: "github",
  repo: "onePix",
} as const);
export function updateChannelForVersion(version: string): UpdateChannel {
  const channel = releaseChannelForVersion(version);
  if (channel === undefined) throw new TypeError("Desktop update version is invalid");
  return channel;
}

async function loadElectronUpdater(): Promise<ElectronUpdaterPort> {
  const module = await import("electron-updater");
  return module.autoUpdater as unknown as ElectronUpdaterPort;
}

function reflectString(value: unknown, key: string): string | undefined {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return undefined;
  }
  try {
    const candidate = Reflect.get(value, key);
    return typeof candidate === "string" ? candidate : undefined;
  } catch {
    return undefined;
  }
}

// GitHubProvider 6.8.9 wraps /releases/latest errors in the first line, followed by raw feed data.
function stableReleaseCause(error: unknown): string | undefined {
  if (reflectString(error, "code") !== "ERR_UPDATER_INVALID_RELEASE_FEED") return undefined;
  const line = reflectString(error, "message")?.split("\n", 1)[0];
  const prefix = "Cannot parse releases feed: Error: Unable to find latest version on GitHub (https://github.com/OnePix-ai/onePix/releases/latest), please ensure a production release exists: ";
  return line?.startsWith(prefix) ? line.slice(prefix.length) : undefined;
}

function stableReleaseHttpStatus(error: unknown): number | undefined {
  const status = /^HttpError: (\d{3})(?:\s|$)/u.exec(stableReleaseCause(error) ?? "");
  return status ? Number(status[1]) : undefined;
}

const networkCodes = new Set([
  "EAI_AGAIN", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETDOWN", "ENETUNREACH",
  "ENOTFOUND", "EPIPE", "ETIMEDOUT", "ERR_CONNECTION_CLOSED", "ERR_CONNECTION_REFUSED", "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_TIMED_OUT", "ERR_INTERNET_DISCONNECTED", "ERR_NAME_NOT_RESOLVED", "ERR_NETWORK_CHANGED",
  "ERR_PROXY_CONNECTION_FAILED", "ERR_TIMED_OUT",
]);

function missingFeed(error: unknown, channel: UpdateChannel): boolean {
  const code = reflectString(error, "code");
  return code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" || code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" ||
    (code === "ERR_XML_MISSED_ELEMENT" && reflectString(error, "message") === "No published versions on GitHub") ||
    (channel === "stable" && stableReleaseHttpStatus(error) === 404);
}

function nativeFailure(error: unknown): UpdateAdapterFailure {
  if (error instanceof UpdateAdapterFailure) return error;
  const code = reflectString(error, "code")?.toUpperCase() ?? "";
  const message = error instanceof Error ? error.message.split("\n", 1)[0]!.toLowerCase() : "";
  const status = stableReleaseHttpStatus(error) ?? Number(/^HTTP_ERROR_(\d{3})$/u.exec(code)?.[1]);
  if (status === 408 || status === 429 || (status >= 500 && status < 600)) {
    return new UpdateAdapterFailure("NETWORK", true, error);
  }
  if (code === "ERR_UPDATER_INVALID_RELEASE_FEED") {
    const cause = stableReleaseCause(error);
    const networkCode = /\b(E[A-Z_]+)\b/u.exec(cause ?? "")?.[1];
    if (networkCode && networkCodes.has(networkCode)) return new UpdateAdapterFailure("NETWORK", true, error);
    return new UpdateAdapterFailure(cause ? "UNAVAILABLE" : "INTEGRITY", false, error);
  }
  if (
    code.includes("INVALID_SIGNATURE") ||
    code.includes("SIGNATURE") ||
    message.includes("code signature") ||
    message.includes("publisher")
  ) {
    return new UpdateAdapterFailure("SIGNATURE", false, error);
  }
  if (
    code.includes("CHECKSUM") ||
    code.includes("INVALID_UPDATE_INFO") ||
    message.includes("checksum") ||
    message.includes("sha512")
  ) {
    return new UpdateAdapterFailure("INTEGRITY", false, error);
  }
  if (
    networkCodes.has(code) ||
    (code === "" && (message.includes("network") || message.includes("socket")))
  ) {
    return new UpdateAdapterFailure("NETWORK", true, error);
  }
  return new UpdateAdapterFailure("UNAVAILABLE", false, error);
}

function updateVersion(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  let updateInfo: unknown;
  try {
    updateInfo = Reflect.get(value, "updateInfo");
  } catch {
    return undefined;
  }
  return reflectString(updateInfo, "version");
}

function releaseMetadata(value: unknown): UpdateReleaseMetadata | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    const info: unknown = Reflect.get(value, "updateInfo");
    if (info === null || typeof info !== "object") return undefined;
    const rawDate = reflectString(info, "releaseDate");
    const date = rawDate === undefined ? undefined : new Date(rawDate);
    const published_at = date !== undefined && Number.isFinite(date.getTime())
      ? date.toISOString() : undefined;
    const rawNotes: unknown = Reflect.get(info, "releaseNotes");
    const notes = typeof rawNotes === "string" ? updateReleaseNotesText(rawNotes)
      : Array.isArray(rawNotes) ? rawNotes.slice(0, 20)
        .map(item => updateReleaseNotesText(reflectString(item, "note") ?? ""))
        .filter(Boolean).join("\n\n").slice(0, 16_384) : undefined;
    if (published_at === undefined && !notes) return undefined;
    return { ...(published_at === undefined ? {} : { published_at }), ...(notes ? { notes } : {}) };
  } catch {
    return undefined;
  }
}

function updateAvailability(value: unknown): boolean | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    const available = Reflect.get(value, "isUpdateAvailable");
    return typeof available === "boolean" ? available : undefined;
  } catch {
    return undefined;
  }
}

function eventVersion(value: unknown): string | undefined {
  return reflectString(value, "version");
}

function cancellationToken(result: unknown): NativeCancellationToken | undefined {
  if (result === null || typeof result !== "object") return undefined;
  const token: unknown = Reflect.get(result, "cancellationToken");
  return token !== null && typeof token === "object" && typeof Reflect.get(token, "cancel") === "function"
    ? token as NativeCancellationToken
    : undefined;
}

function progressPercent(value: unknown): number | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    const percent = Reflect.get(value, "percent");
    return typeof percent === "number" && Number.isFinite(percent)
      ? percent
      : undefined;
  } catch {
    return undefined;
  }
}

export class ElectronUpdateAdapter implements UpdateAdapter {
  readonly #channel: UpdateChannel;
  readonly #currentVersion: string;
  readonly #otherVersions = new Set<string>();
  #readingFeed = false;
  #checkOperation: Promise<AdapterUpdateObservation> | undefined;
  readonly #listeners = new Set<(event: AdapterUpdateEvent) => void>();
  readonly #loadUpdater: () => Promise<ElectronUpdaterPort>;
  readonly #nativeListeners: Array<{
    readonly event: NativeUpdaterEvent;
    readonly listener: NativeUpdaterListener;
  }> = [];
  #candidateVersion: string | undefined;
  #disposed = false;
  #downloadToken: NativeCancellationToken | undefined;
  #refreshDownloadToken = false;
  #downloadTail = Promise.resolve();
  #requestedDownload: NativeDownload | undefined;
  #nativeDownload: NativeDownload | undefined;
  #generation = 0;
  #updater: ElectronUpdaterPort | undefined;
  #updaterOperation: Promise<ElectronUpdaterPort> | undefined;

  constructor(options: ElectronUpdateAdapterOptions) {
    if (updateChannelForVersion(options.currentVersion) !== options.channel) throw new TypeError("Desktop update channel is invalid");
    this.#channel = options.channel;
    this.#currentVersion = options.currentVersion;
    this.#loadUpdater = options.loadUpdater ?? loadElectronUpdater;
  }

  check(): Promise<AdapterUpdateObservation> {
    if (this.#checkOperation) return this.#checkOperation;
    const operation = this.#check().finally(() => {
      if (this.#checkOperation === operation) this.#checkOperation = undefined;
    });
    this.#checkOperation = operation;
    return operation;
  }

  async #check(): Promise<AdapterUpdateObservation> {
    this.#requireAvailable();
    await this.#downloadTail;
    this.#requireAvailable();
    this.#generation += 1;
    this.#candidateVersion = undefined;
    this.#downloadToken = undefined;
    this.#refreshDownloadToken = false;
    const generation = this.#generation;
    this.#otherVersions.clear();
    const updater = await this.#ensureUpdater();
    const channels: readonly UpdateChannel[] = this.#channel === "rc" ? ["rc", "stable"] : ["stable"];
    let newest: { channel: UpdateChannel; version: string; result: unknown } | undefined;
    let transientFailure: UpdateAdapterFailure | undefined;
    for (const channel of channels) {
      let result: unknown;
      try {
        this.#requireAvailable();
        result = await this.#readFeed(updater, channel);
      } catch (error) {
        if (this.#channel === "rc" && missingFeed(error, channel)) continue;
        const failure = nativeFailure(error);
        if (!failure.retryable) throw failure;
        transientFailure ??= failure;
        continue;
      }
      this.#requireAvailable();
      const available = updateAvailability(result);
      if (available === false) continue;
      const version = updateVersion(result);
      if (available !== true || version === undefined) throw new UpdateAdapterFailure("STATE", false);
      if (releaseChannelForVersion(version) !== channel) throw new UpdateAdapterFailure("CHANNEL", false);
      this.#otherVersions.add(version);
      if ((compareUpdateVersions(version, newest?.version ?? this.#currentVersion) ?? 0) > 0) newest = { channel, result, version };
    }
    this.#requireAvailable();
    if (!newest) {
      if (transientFailure) throw transientFailure;
      return { generation, state: "not_available" };
    }
    this.#otherVersions.delete(newest.version);
    this.#candidateVersion = newest.version;
    this.#downloadToken = cancellationToken(newest.result);
    const release = releaseMetadata(newest.result);
    return { ...(release === undefined ? {} : { release }), channel: newest.channel, generation, state: "available", version: newest.version };
  }

  async #readFeed(updater: ElectronUpdaterPort, channel: UpdateChannel): Promise<unknown> {
    this.#readingFeed = true;
    try {
      const nativeChannel = channel === "stable" ? "latest" : "rc";
      updater.channel = nativeChannel;
      updater.allowPrerelease = channel === "rc";
      updater.allowDowngrade = false;
      updater.setFeedURL({ ...githubFeedIdentity, channel: nativeChannel });
      return await updater.checkForUpdates();
    } finally {
      this.#readingFeed = false;
    }
  }

  async download(version: string): Promise<void> {
    this.#requireAvailable();
    const updater = this.#updater;
    if (version !== this.#candidateVersion || updater === undefined || this.#requestedDownload?.cancelled === false) {
      throw new UpdateAdapterFailure("STATE", false);
    }
    const request: NativeDownload = { version, cancelled: false, started: false };
    this.#requestedDownload = request;
    const operation = this.#downloadTail.then(() => this.#runDownload(updater, request)).finally(() => {
      if (this.#requestedDownload === request) this.#requestedDownload = undefined;
    });
    this.#downloadTail = operation.catch(() => undefined);
    return operation;
  }

  cancelDownload(version: string): boolean {
    const request = this.#requestedDownload;
    if (request === undefined || request.version !== version || request.cancelled ||
        (request.started && request.token === undefined)) return false;
    request.cancelled = true;
    if (request.token !== undefined) {
      this.#downloadToken = undefined;
      this.#refreshDownloadToken = true;
      request.token.cancel();
    }
    return true;
  }

  async #runDownload(updater: ElectronUpdaterPort, request: NativeDownload): Promise<void> {
    if (request.cancelled) return;
    this.#requireAvailable();
    this.#nativeDownload = request;
    try {
      if (this.#channel === "rc" || this.#refreshDownloadToken) {
        const result = await this.#readFeed(updater, updateChannelForVersion(request.version));
        if (request.cancelled) return;
        if (updateAvailability(result) !== true || request.version !== updateVersion(result)) {
          throw new UpdateAdapterFailure("STATE", true);
        }
        this.#downloadToken = cancellationToken(result);
        this.#refreshDownloadToken = false;
      }
      this.#requireAvailable();
      request.started = true;
      if (this.#downloadToken !== undefined) request.token = this.#downloadToken;
      await updater.downloadUpdate(request.token);
    } catch (error) {
      if (request.cancelled) return;
      throw nativeFailure(error);
    } finally {
      this.#nativeDownload = undefined;
    }
  }

  install(): Promise<never> {
    this.#requireAvailable();
    if (this.#updater === undefined || this.#candidateVersion === undefined) {
      throw new UpdateAdapterFailure("STATE", false);
    }
    try {
      this.#updater.quitAndInstall(false, true);
    } catch (error) {
      throw nativeFailure(error);
    }
    return new Promise<never>(() => undefined);
  }

  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void {
    if (this.#disposed || typeof listener !== "function") return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    if (this.#requestedDownload !== undefined) this.cancelDownload(this.#requestedDownload.version);
    this.#disposed = true;
    this.#listeners.clear();
    const operation = this.#updaterOperation;
    if (operation !== undefined) {
      try {
        await operation;
      } catch {
        // A failed lazy load has no native listeners to release.
      }
    }
    this.#detachNativeListeners();
    this.#updater = undefined;
    this.#candidateVersion = undefined;
  }

  async #ensureUpdater(): Promise<ElectronUpdaterPort> {
    if (this.#updater !== undefined) return this.#updater;
    if (this.#updaterOperation !== undefined) return this.#updaterOperation;
    const operation = Promise.resolve().then(() => this.#loadUpdater()).then(
      (updater) => {
        this.#requireAvailable();
        this.#configure(updater);
        this.#updater = updater;
        return updater;
      },
      (error) => {
        throw nativeFailure(error);
      },
    );
    this.#updaterOperation = operation;
    try {
      return await operation;
    } finally {
      if (this.#updaterOperation === operation) this.#updaterOperation = undefined;
    }
  }

  #configure(updater: ElectronUpdaterPort): void {
    try {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.logger = null;
      this.#attach(updater, "download-progress", (value) => {
        if (this.#nativeDownload?.cancelled) return;
        const percent = progressPercent(value);
        const version = this.#candidateVersion;
        if (percent === undefined || version === undefined) {
          this.#emitFailure(new UpdateAdapterFailure("STATE", false, value));
          return;
        }
        this.#emit({
          generation: this.#generation,
          percent,
          type: "download-progress",
          version,
        });
      });
      this.#attach(updater, "update-downloaded", (value) => {
        if (this.#nativeDownload?.cancelled) return;
        const version = eventVersion(value);
        if (version === undefined) {
          this.#emitFailure(new UpdateAdapterFailure("STATE", false, value));
          return;
        }
        if (this.#otherVersions.has(version)) return;
        this.#emit({
          channel: releaseChannelForVersion(version) ?? this.#channel,
          generation: this.#generation,
          integrity: "verified",
          signature: "verified",
          type: "downloaded",
          version,
        });
      });
      this.#attach(updater, "error", (error) => {
        if (this.#readingFeed || this.#nativeDownload?.cancelled) return;
        this.#emitFailure(nativeFailure(error));
      });
    } catch (error) {
      this.#detachNativeListeners(updater);
      throw nativeFailure(error);
    }
  }

  #attach(
    updater: ElectronUpdaterPort,
    event: NativeUpdaterEvent,
    listener: NativeUpdaterListener,
  ): void {
    updater.on(event, listener);
    this.#nativeListeners.push({ event, listener });
  }

  #detachNativeListeners(updater = this.#updater): void {
    if (updater === undefined) {
      this.#nativeListeners.length = 0;
      return;
    }
    for (const { event, listener } of this.#nativeListeners.splice(0).reverse()) {
      try {
        updater.removeListener(event, listener);
      } catch {
        // Adapter ownership is already cleared; native cleanup is best effort.
      }
    }
  }

  #emit(event: AdapterUpdateEvent): void {
    if (this.#disposed) return;
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Coordinator delivery is isolated from native updater ownership.
      }
    }
  }

  #emitFailure(failure: UpdateAdapterFailure): void {
    if (this.#generation < 1) return;
    this.#emit({ failure, generation: this.#generation, type: "error" });
  }

  #requireAvailable(): void {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
  }
}
