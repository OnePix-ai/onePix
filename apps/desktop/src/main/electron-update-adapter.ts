import { updateReleaseNotesText } from "./update-release-notes.js";
import type { UpdateReleaseMetadata } from "@onepix/contracts";
import type {
  AdapterUpdateEvent,
  AdapterUpdateObservation,
  UpdateAdapter,
  UpdateChannel,
} from "./update-coordinator.js";
import { UpdateAdapterFailure } from "./update-coordinator.js";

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
  readonly loadUpdater?: () => Promise<ElectronUpdaterPort>;
}

const githubFeedIdentity = Object.freeze({
  owner: "OnePix-ai",
  provider: "github",
  repo: "onePix",
} as const);
const releaseVersionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?$/u;

export function updateChannelForVersion(version: string): UpdateChannel {
  if (!releaseVersionPattern.test(version)) {
    throw new TypeError("Desktop update version is invalid");
  }
  return version.includes("-rc.") ? "rc" : "stable";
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

function nativeFailure(error: unknown): UpdateAdapterFailure {
  if (error instanceof UpdateAdapterFailure) return error;
  const code = reflectString(error, "code")?.toUpperCase() ?? "";
  const message = error instanceof Error ? error.message.toLowerCase() : "";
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
    /^(?:E[A-Z]+|ERR_(?:HTTP|NETWORK|UPDATER_CHANNEL_FILE_NOT_FOUND))/u.test(code) ||
    message.includes("network") ||
    message.includes("socket")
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
    this.#channel = options.channel;
    this.#loadUpdater = options.loadUpdater ?? loadElectronUpdater;
  }

  async check(): Promise<AdapterUpdateObservation> {
    this.#requireAvailable();
    await this.#downloadTail;
    this.#requireAvailable();
    this.#generation += 1;
    this.#candidateVersion = undefined;
    this.#downloadToken = undefined;
    this.#refreshDownloadToken = false;
    const generation = this.#generation;
    let result: unknown;
    try {
      const updater = await this.#ensureUpdater();
      result = await updater.checkForUpdates();
    } catch (error) {
      throw nativeFailure(error);
    }
    this.#requireAvailable();
    const available = updateAvailability(result);
    if (available === false) return { generation, state: "not_available" };
    const version = updateVersion(result);
    if (available !== true || version === undefined) {
      throw new UpdateAdapterFailure("STATE", false, result);
    }
    this.#candidateVersion = version;
    this.#downloadToken = cancellationToken(result);
    const release = releaseMetadata(result);
    return {
      ...(release === undefined ? {} : { release }),
      channel: this.#channel,
      generation,
      state: "available",
      version,
    };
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
      if (this.#refreshDownloadToken) {
        const result = await updater.checkForUpdates();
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
    const nativeChannel = this.#channel === "stable" ? "latest" : "rc";
    try {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.logger = null;
      updater.channel = nativeChannel;
      updater.allowDowngrade = false;
      updater.setFeedURL({ ...githubFeedIdentity, channel: nativeChannel });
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
        this.#emit({
          channel: this.#channel,
          generation: this.#generation,
          integrity: "verified",
          signature: "verified",
          type: "downloaded",
          version,
        });
      });
      this.#attach(updater, "error", (error) => {
        if (this.#nativeDownload?.cancelled) return;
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
