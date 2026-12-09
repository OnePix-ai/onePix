import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  DisabledUpdateAdapter,
  selectDesktopUpdateAdapter,
} from "../src/main/disabled-update-adapter.js";
import {
  ElectronUpdateAdapter,
  updateChannelForVersion,
  type ElectronUpdaterPort,
} from "../src/main/electron-update-adapter.js";
import { UpdateAdapterFailure } from "../src/main/update-coordinator.js";

type UpdaterEvent = "download-progress" | "error" | "update-downloaded";

class FakeUpdater implements ElectronUpdaterPort {
  #channel: string | null = null;
  allowDowngrade = true;
  allowPrerelease = false;
  autoDownload = true;
  autoInstallOnAppQuit = true;
  readonly checkForUpdates = vi.fn(async (): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string; releaseDate?: string; releaseNotes?: unknown };
    cancellationToken?: { cancel(): void };
  }> => ({
    isUpdateAvailable: true,
    updateInfo: { version: "0.2.0" },
  }));
  readonly downloadUpdate = vi.fn(async (_token?: { cancel(): void }) => ["/private/update.exe"]);
  readonly feedOptions: unknown[] = [];
  logger: unknown = console;
  readonly listeners = new Map<UpdaterEvent, Set<(...args: unknown[]) => void>>();
  readonly quitAndInstall = vi.fn();

  get channel(): string | null {
    return this.#channel;
  }

  set channel(value: string | null) {
    this.#channel = value;
    this.allowDowngrade = true;
  }

  emit(event: UpdaterEvent, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((total, listeners) => {
      return total + listeners.size;
    }, 0);
  }

  on(event: UpdaterEvent, listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }

  removeListener(event: UpdaterEvent, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  setFeedURL(options: unknown): void {
    this.feedOptions.push(options);
  }
}

async function sourceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) files.push(path);
  }
  return files;
}

describe("desktop update adapter boundary", () => {
  it.each([
    ["0.1.0-rc.14", "0.1.0", "0.1.0", "latest"],
    ["0.2.0-rc.10", "0.1.0", "0.2.0-rc.10", "rc"],
  ] as const)("compares both native feeds and downloads only the selected candidate (%s, %s)", async (rc, stable, winner, nativeChannel) => {
    const updater = new FakeUpdater();
    const feeds: Array<[string | null, boolean]> = [];
    updater.checkForUpdates.mockImplementation(async () => {
      feeds.push([updater.channel, updater.allowPrerelease]);
      return { isUpdateAvailable: true, updateInfo: { version: updater.channel === "latest" ? stable : rc } };
    });
    const adapter = new ElectronUpdateAdapter({ channel: "rc", currentVersion: "0.1.0-rc.3", loadUpdater: async () => updater });
    const observed = vi.fn();
    adapter.subscribe(observed);
    await expect(adapter.check()).resolves.toMatchObject({state:"available", version:winner, channel:nativeChannel === "latest" ? "stable" : "rc"});
    expect(feeds).toEqual([["rc",true],["latest",false]]);
    await adapter.download(winner);
    expect(feeds.at(-1)).toEqual([nativeChannel, nativeChannel === "rc"]);
    expect(updater.downloadUpdate).toHaveBeenCalledOnce();
    expect(updater.allowDowngrade).toBe(false);
    updater.emit("update-downloaded", {version: winner === rc ? stable : rc});
    expect(observed).not.toHaveBeenCalled();
    updater.emit("update-downloaded", {version:winner});
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({type:"downloaded",version:winner,channel:nativeChannel === "rc" ? "rc" : "stable"}));
  });
  it("aborts native download if the selected feed now names a different release", async () => {
    const updater = new FakeUpdater();
    const rc = { isUpdateAvailable: true, updateInfo: {version:"0.3.0-rc.2"} };
    updater.checkForUpdates.mockResolvedValueOnce(rc)
      .mockResolvedValueOnce({isUpdateAvailable:true,updateInfo:{version:"0.2.0"}})
      .mockResolvedValueOnce({...rc, updateInfo:{version:"0.3.0-rc.3"}});
    const adapter = new ElectronUpdateAdapter({channel:"rc", currentVersion:"0.1.0-rc.1", loadUpdater:async()=>updater});
    await adapter.check();
    await expect(adapter.download("0.3.0-rc.2")).rejects.toMatchObject({updateCode:"STATE"});
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });
  it("offers the stable release if the RC feed has no published release", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockRejectedValueOnce(Object.assign(Error("absent"),{code:"ERR_UPDATER_NO_PUBLISHED_VERSIONS"}));
    const adapter = new ElectronUpdateAdapter({channel:"rc",currentVersion:"0.1.0-rc.1",loadUpdater:async()=>updater});
    await expect(adapter.check()).resolves.toMatchObject({channel:"stable",version:"0.2.0"});
  });
  it.each([404, 500])("interprets electron-updater's wrapped stable endpoint HTTP %s from its first line", async (status) => {
    const updater = new FakeUpdater();
    const url = "https://github.com/OnePix-ai/onePix/releases/latest";
    const error = Object.assign(Error(`Cannot parse releases feed: Error: Unable to find latest version on GitHub (${url}), please ensure a production release exists: HttpError: ${status} reason
XML: 404 Not Found`), { code: "ERR_UPDATER_INVALID_RELEASE_FEED" });
    updater.checkForUpdates.mockResolvedValueOnce({isUpdateAvailable:false,updateInfo:{version:"0.1.0-rc.1"}}).mockImplementationOnce(async () => {
      updater.emit("error", error);
      throw error;
    });
    const extraFetch = vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("Unexpected fetch"));
    try {
      const adapter = new ElectronUpdateAdapter({channel:"rc",currentVersion:"0.1.0-rc.1",loadUpdater:async()=>updater});
      const events = vi.fn();
      adapter.subscribe(events);
      if (status === 404) await expect(adapter.check()).resolves.toMatchObject({state:"not_available"});
      else await expect(adapter.check()).rejects.toMatchObject({updateCode:"NETWORK",retryable:true});
      expect(events).not.toHaveBeenCalled();
      expect(extraFetch).not.toHaveBeenCalled();
    } finally { extraFetch.mockRestore(); }
  });
  it.each(["rc","latest"])("keeps a confirmed sibling update if the %s feed is transiently unavailable", async unavailable => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockImplementation(async () => {
      if (updater.channel === unavailable) throw Object.assign(Error("network"),{code:"ECONNRESET"});
      return {isUpdateAvailable:true,updateInfo:{version:updater.channel === "rc" ? "0.2.0-rc.2" : "0.2.0"}};
    });
    const adapter = new ElectronUpdateAdapter({channel:"rc",currentVersion:"0.1.0-rc.1",loadUpdater:async()=>updater});
    await expect(adapter.check()).resolves.toMatchObject({ state:"available", version:unavailable === "rc" ? "0.2.0" : "0.2.0-rc.2" });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
  it("reports a transient sibling feed failure when no candidate can be confirmed", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({isUpdateAvailable:false,updateInfo:{version:"0.1.0-rc.1"}})
      .mockRejectedValueOnce(Object.assign(Error("network"),{code:"ECONNRESET"}));
    const adapter = new ElectronUpdateAdapter({channel:"rc",currentVersion:"0.1.0-rc.1",loadUpdater:async()=>updater});
    await expect(adapter.check()).rejects.toMatchObject({updateCode:"NETWORK",retryable:true});
  });
  it("preserves malformed feed errors even after finding a valid update in the other channel", async () => {
    const updater = new FakeUpdater();
    const malformed = Object.assign(new Error("Cannot parse releases feed: malformed XML\nXML: network 404"),
      { code: "ERR_UPDATER_INVALID_RELEASE_FEED" });
    updater.checkForUpdates.mockResolvedValueOnce({isUpdateAvailable:true,updateInfo:{version:"0.3.0-rc.2"}})
      .mockRejectedValueOnce(malformed);
    const adapter = new ElectronUpdateAdapter({channel:"rc",currentVersion:"0.1.0-rc.1",loadUpdater:async()=>updater});
    await expect(adapter.check()).rejects.toMatchObject({ updateCode:"INTEGRITY", retryable:false });
    await expect(adapter.download("0.3.0-rc.2")).rejects.toMatchObject({updateCode:"STATE"});
  });
  it("cancels a native download and waits for it to drain before retrying the same version", async () => {
    const updater = new FakeUpdater();
    const token = { cancel: vi.fn() };
    const retryToken = { cancel: vi.fn() };
    const result = { isUpdateAvailable: true, updateInfo: { version: "0.2.0" } };
    updater.checkForUpdates.mockResolvedValueOnce({ ...result, cancellationToken: token });
    updater.checkForUpdates.mockResolvedValueOnce({ ...result, cancellationToken: retryToken });
    let release!: () => void;
    const nativeDownload = new Promise<string[]>(resolve => { release = () => resolve([]); });
    updater.downloadUpdate.mockReturnValueOnce(nativeDownload);
    const adapter = new ElectronUpdateAdapter({ channel: "stable", currentVersion: "0.1.0", loadUpdater: async () => updater });
    const observer = vi.fn();
    adapter.subscribe(observer);

    await adapter.check();
    const first = adapter.download("0.2.0");
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledWith(token));
    expect(adapter.cancelDownload("0.2.0")).toBe(true);
    expect(token.cancel).toHaveBeenCalledOnce();
    const queued = adapter.download("0.2.0");
    expect(adapter.cancelDownload("0.2.0")).toBe(true);
    const retry = adapter.download("0.2.0");
    updater.emit("download-progress", { percent: 60 });
    updater.emit("update-downloaded", { version: "0.2.0" });
    expect(observer).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, queued, retry]);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(updater.downloadUpdate).toHaveBeenLastCalledWith(retryToken);
    expect(retryToken.cancel).not.toHaveBeenCalled();
    await adapter.dispose();
  });

  it("converts GitHub HTML notes to readable bounded text without executable content", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: "0.2.0",
      releaseNotes: "<h2>更新说明</h2><ul><li>修复 A &amp; B</li><li>支持 &#x4E2D;&#25991;</li></ul><script>alert(1)</script><style>body{display:none}</style>" } });
    const adapter = new ElectronUpdateAdapter({ channel: "stable", currentVersion: "0.1.0", loadUpdater: async () => updater });
    const result = await adapter.check();
    expect(result).toMatchObject({ release: { notes: "更新说明\n修复 A & B\n支持 中文" } });
  });
  it("projects bounded release notes and dates without exposing raw updater metadata", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "0.2.0", releaseDate: "2026-10-29T00:00:00Z", releaseNotes: "Export improvements" },
    });
    const adapter = new ElectronUpdateAdapter({ channel: "stable", currentVersion: "0.1.0", loadUpdater: async () => updater });
    expect(await adapter.check()).toMatchObject({
      release: { published_at: "2026-10-29T00:00:00.000Z", notes: "Export improvements" },
    });
  });
  it("imports electron-updater only from the Main adapter", async () => {
    const sourceRoot = join(import.meta.dirname, "../src");
    const imports: string[] = [];
    for (const path of await sourceFiles(sourceRoot)) {
      const source = await readFile(path, "utf8");
      if (
        /(?:from\s*|import\s*\()\s*["']electron-updater["']/u.test(source)
      ) {
        imports.push(relative(sourceRoot, path));
      }
    }
    expect(imports).toEqual(["main/electron-update-adapter.ts"]);
  });

  it("pins the production dependency and bundles it through Main only", async () => {
    const packageManifest = JSON.parse(await readFile(
      join(import.meta.dirname, "../package.json"),
      "utf8",
    )) as { dependencies?: Record<string, string> };
    const config = await readFile(
      join(import.meta.dirname, "../electron.vite.config.ts"),
      "utf8",
    );

    expect(packageManifest.dependencies?.["electron-updater"]).toBe("6.8.9");
    expect(config.match(/"electron-updater"/gu)).toHaveLength(1);
    expect(config.indexOf("electron-updater")).toBeLessThan(config.indexOf("preload:"));
    expect(config).toContain("__ONEPIX_UPDATE_SIGNATURE_POLICY__");
  });

  it("derives only sealed stable and RC channels from the app version", () => {
    expect(updateChannelForVersion("1.2.3")).toBe("stable");
    expect(updateChannelForVersion("1.2.3-rc.4")).toBe("rc");
    expect(() => updateChannelForVersion("1.2.3-beta.1")).toThrow(
      "Desktop update version is invalid",
    );
  });

  it("starts the initial check only after Utility and trusted Renderer readiness", async () => {
    const source = await readFile(
      join(import.meta.dirname, "../src/main/index.ts"),
      "utf8",
    );
    const utilityReady = source.indexOf("await waitForUtilityReady(");
    const rendererReady = source.indexOf("ownership.window = await createMainWindow(");
    const initialCheck = source.indexOf("void updateCoordinator.check()");

    expect(utilityReady).toBeGreaterThan(-1);
    expect(rendererReady).toBeGreaterThan(utilityReady);
    expect(initialCheck).toBeGreaterThan(rendererReady);
  });

  it("keeps development, unsigned, and explicitly disabled fixtures offline", async () => {
    const createEnabled = vi.fn(() => {
      throw new Error("network adapter must not be created");
    });
    const cases = [
      { fixtureMode: "none" as const, isPackaged: false, signaturePolicy: "protected" as const },
      { fixtureMode: "none" as const, isPackaged: true, signaturePolicy: "unsigned" as const },
      { fixtureMode: "disabled" as const, isPackaged: true, signaturePolicy: "protected" as const },
    ];

    for (const policy of cases) {
      const adapter = selectDesktopUpdateAdapter({ ...policy, createEnabled });
      expect(adapter).toBeInstanceOf(DisabledUpdateAdapter);
      await expect(adapter.check()).rejects.toMatchObject({
        retryable: false,
        updateCode: "UNAVAILABLE",
      });
      await expect(adapter.download("0.2.0")).rejects.toBeInstanceOf(
        UpdateAdapterFailure,
      );
      await adapter.dispose();
    }
    expect(createEnabled).not.toHaveBeenCalled();
  });

  it("selects public discovery for an unsigned packaged application", () => {
    const createPublicRelease = vi.fn(() => new DisabledUpdateAdapter());
    const createEnabled = vi.fn(() => new DisabledUpdateAdapter());
    const policy = { createEnabled, createPublicRelease, fixtureMode: "none" as const };
    selectDesktopUpdateAdapter({ ...policy, isPackaged: true, signaturePolicy: "unsigned" });
    expect(createPublicRelease).toHaveBeenCalledOnce();
    selectDesktopUpdateAdapter({ ...policy, isPackaged: false, signaturePolicy: "unsigned" });
    selectDesktopUpdateAdapter({ ...policy, isPackaged: true, signaturePolicy: "unsigned", fixtureMode: "disabled" });
    expect(createPublicRelease).toHaveBeenCalledOnce();
    selectDesktopUpdateAdapter({ ...policy, isPackaged: true, signaturePolicy: "protected" });
    expect(createEnabled).toHaveBeenCalledOnce();
  });

  it("configures one fixed GitHub feed with automatic actions disabled", async () => {
    const updater = new FakeUpdater();
    const adapter = new ElectronUpdateAdapter({
      channel: "stable",
      currentVersion: "0.1.0",
      loadUpdater: async () => updater,
    });

    await expect(adapter.check()).resolves.toEqual({
      channel: "stable",
      generation: 1,
      state: "available",
      version: "0.2.0",
    });
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.logger).toBeNull();
    expect(updater.channel).toBe("latest");
    expect(updater.feedOptions).toEqual([{
      channel: "latest",
      owner: "OnePix-ai",
      provider: "github",
      repo: "onePix",
    }]);
  });

  it("uses the native availability flag instead of treating current version as new", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: "0.1.0" },
    });
    const adapter = new ElectronUpdateAdapter({
      channel: "stable",
      currentVersion: "0.1.0",
      loadUpdater: async () => updater,
    });

    await expect(adapter.check()).resolves.toEqual({
      generation: 1,
      state: "not_available",
    });
  });

  it("projects progress and verified download without paths or feed details", async () => {
    const updater = new FakeUpdater();
    const adapter = new ElectronUpdateAdapter({
      channel: "stable",
      currentVersion: "0.1.0",
      loadUpdater: async () => updater,
    });
    const events: unknown[] = [];
    adapter.subscribe((event) => events.push(event));
    await adapter.check();

    await adapter.download("0.2.0");
    updater.emit("download-progress", { percent: 42.25 });
    updater.emit("update-downloaded", { version: "0.2.0" });

    expect(events).toEqual([
      {
        generation: 1,
        percent: 42.25,
        type: "download-progress",
        version: "0.2.0",
      },
      {
        channel: "stable",
        generation: 1,
        integrity: "verified",
        signature: "verified",
        type: "downloaded",
        version: "0.2.0",
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("/private/update.exe");
  });

  it("maps native failures privately and removes every owned listener", async () => {
    const updater = new FakeUpdater();
    const adapter = new ElectronUpdateAdapter({
      channel: "stable",
      currentVersion: "0.1.0",
      loadUpdater: async () => updater,
    });
    const events: unknown[] = [];
    adapter.subscribe((event) => events.push(event));
    await adapter.check();
    expect(updater.listenerCount()).toBe(3);

    const raw = Object.assign(new Error("private host failed"), {
      code: "ECONNRESET",
    });
    updater.emit("error", raw);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ generation: 1, type: "error" });
    expect((events[0] as { failure: unknown }).failure).toMatchObject({
      detail: raw,
      retryable: true,
      updateCode: "NETWORK",
    });

    await adapter.dispose();
    await adapter.dispose();
    expect(updater.listenerCount()).toBe(0);
  });

  it("starts the native installer only from the adapter", async () => {
    const updater = new FakeUpdater();
    const adapter = new ElectronUpdateAdapter({
      channel: "rc",
      currentVersion: "0.1.0-rc.1",
      loadUpdater: async () => updater,
    });
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "0.2.0-rc.1" },
    });
    await adapter.check();

    void adapter.install();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });
});
