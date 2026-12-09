import { describe, expect, it, vi } from "vitest";

import {
  PublicReleaseUpdateAdapter,
  type PublicReleaseInstaller,
} from "../src/main/public-release-update-adapter.js";

const releasesEndpoint = "https://api.github.com/repos/OnePix-ai/onePix/releases?per_page=100";
const verifiedInstallerPath = "/private/tmp/onePix-release-verified.dmg";
const downloadRoot = "https://github.com/OnePix-ai/onePix/releases/download";
const installerDigest = "9".repeat(64);

function uploadedInstaller(tag: string, name: string, overrides: object = {}) {
  return {
    name,
    state: "uploaded",
    size: 210_000_000,
    digest: `sha256:${installerDigest}`,
    browser_download_url: `${downloadRoot}/${tag}/${name}`,
    ...overrides,
  };
}

function release(tag: string, devices: readonly string[] = ["mac-arm64"], overrides: object = {}) {
  const version = tag.slice(1);
  return {
    tag_name: tag,
    draft: false,
    prerelease: true,
    html_url: "https://wrong-host.invalid/ignored-release-url",
    assets: devices.map(device => uploadedInstaller(
      tag,
      `onePix-${version}-${device}-unsigned.${device === "win-x64" ? "exe" : "dmg"}`,
    )),
    ...overrides,
  };
}

function setup(response: (
  input: Parameters<typeof fetch>[0],
  options?: RequestInit,
) => Promise<Response>, options: Partial<ConstructorParameters<typeof PublicReleaseUpdateAdapter>[0]> = {}) {
  const fetch = vi.fn(response);
  const cacheDownload = vi.fn(async (_asset: PublicReleaseInstaller, _signal: AbortSignal, onProgress: (percent: number) => void) => {
    onProgress(75);
  });
  const verifiedPath = vi.fn(async (_asset: PublicReleaseInstaller) => verifiedInstallerPath);
  const hasVerifiedInstaller = vi.fn(async () => false);
  const openInstaller = vi.fn(async (_path: string) => undefined);
  const adapter = new PublicReleaseUpdateAdapter({
    currentVersion: "0.1.0-rc.3",
    channel: "rc",
    platform: "darwin",
    arch: "arm64",
    installerCache: { download: cacheDownload, hasVerifiedInstaller, verifiedPath },
    openInstaller,
    fetch,
    ...options,
  });
  return { adapter, fetch, cacheDownload, verifiedPath, openInstaller };
}

describe("public onePix update discovery", () => {
  it.each([
    ["0.1.0", "0.1.0-rc.14", "0.1.0", "stable"],
    ["0.1.0", "0.2.0-rc.10", "0.2.0-rc.10", "rc"],
  ] as const)("ranks compatible RC and stable installers by SemVer (%s, %s)", async (stable, rc, version, channel) => {
    const { adapter } = setup(async () => Response.json([
      release("v" + stable, ["mac-arm64"], { prerelease: false }), release("v" + rc),
      release("v3.0.0", ["mac-arm64"], { prerelease: true }),
      release("v2.0.0-rc.1", ["mac-arm64"], { prerelease: false }),
    ]));
    const observed = vi.fn();
    adapter.subscribe(observed);
    await expect(adapter.check()).resolves.toMatchObject({ state: "available", version, channel });
    await adapter.download(version);
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ type: "installer-downloaded", version, channel }));
  });
  it("selects the highest newer published RC with an uploaded installer for the current device", async () => {
    const { adapter, fetch } = setup(async () => Response.json([
      release("v0.3.0", ["win-x64"], { prerelease: false }),
      release("v0.2.0-rc.1", ["mac-arm64"], { draft: true }),
      release("v0.1.0-rc.13", ["mac-x64", "win-x64"]),
      release("v0.1.0-rc.12", [], { assets: [
        { name: "onePix-0.1.0-rc.12-mac-arm64-unsigned.dmg", state: "new", size: 100 },
      ] }),
      release("v0.1.0-rc.11", [], { assets: [
        { name: "onePix-0.1.0-rc.11-mac-arm64-unsigned.zip", state: "uploaded", size: 100 },
      ] }),
      release("v0.1.0-rc.9"),
      release("v0.1.0-rc.10"),
    ]));

    await expect(adapter.check()).resolves.toEqual({
      generation: 1,
      channel: "rc",
      state: "available",
      release: { manual_install: true },
      version: "0.1.0-rc.10",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(releasesEndpoint);
    expect(new Headers(options?.headers).has("authorization")).toBe(false);
    expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(options?.body).toBeUndefined();
  });

  it.each([
    { platform: "darwin", arch: "x64", asset: "mac-x64" },
    { platform: "win32", arch: "x64", asset: "win-x64" },
  ] as const)("requires the uploaded $asset installer", async ({ platform, arch, asset }) => {
    const { adapter } = setup(async () => Response.json([
      release("v0.1.0-rc.7", ["mac-arm64"]),
      release("v0.1.0-rc.5", [asset]),
    ]), { platform, arch });

    await expect(adapter.check()).resolves.toMatchObject({ state: "available", version: "0.1.0-rc.5" });
  });

  it("reports no update for a public release list containing only old or incompatible versions", async () => {
    const { adapter } = setup(async () => Response.json([
      release("v0.1.0-rc.2"),
      release("v0.1.0-rc.3"),
      release("v0.1.0-rc.8", ["win-x64"]),
      release("v0.1.0-beta.2"),
      release("v0.1.0-rc.9", [], { assets: [
        { name: "onePix-0.1.0-rc.9-mac-arm64-unsigned.dmg", state: "uploaded", size: 0 },
      ] }),
    ]));

    await expect(adapter.check()).resolves.toEqual({ generation: 1, state: "not_available" });
  });

  it.each([
    ["onePix-0.2.0-win-x64.exe", "win32", "x64"],
    ["onePix-0.2.0-mac-x64-unsigned.dmg", "darwin", "x64"],
    ["onePix-0.2.0-mac-arm64.dmg", "darwin", "arm64"],
  ] as const)("finds the exact stable installer %s", async (name, platform, arch) => {
    const { adapter, cacheDownload } = setup(async () => Response.json([
      release("v0.4.0-rc.1", ["mac-arm64", "mac-x64", "win-x64"]),
      release("v0.3.1", ["mac-arm64", "mac-x64", "win-x64"], { prerelease: true }),
      release("v0.3.0", [], { prerelease: false, assets: [
        { name: "onePix-0.3.0-mac-universal.dmg", state: "uploaded", size: 100 },
        { name: "otherApp-0.3.0-win-x64.exe", state: "uploaded", size: 100 },
        { name: "onePix-0.3.0-mac-arm64.dmg.sig", state: "uploaded", size: 100 },
      ] }),
      release("v0.2.0", [], { prerelease: false, assets: [uploadedInstaller("v0.2.0", name)] }),
    ]), { currentVersion: "0.1.0", channel: "stable", platform, arch });

    await expect(adapter.check()).resolves.toEqual({
      generation: 1,
      channel: "stable",
      state: "available",
      release: { manual_install: true },
      version: "0.2.0",
    });
    await adapter.download("0.2.0");
    expect(cacheDownload).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ version: "0.2.0", name }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it("accepts an RC with the normal installer naming convention", async () => {
    const { adapter } = setup(async () => Response.json([
      release("v0.1.0-rc.6", ["mac-arm64"], { prerelease: false }),
      release("v0.1.0-rc.4", [], { assets: [
        uploadedInstaller("v0.1.0-rc.4", "onePix-0.1.0-rc.4-mac-arm64.dmg"),
      ] }),
    ]));

    await expect(adapter.check()).resolves.toMatchObject({ state: "available", version: "0.1.0-rc.4" });
  });

  it("rejects a current version outside the configured channel before requesting releases", async () => {
    const { adapter, fetch } = setup(async () => Response.json([]), { channel: "stable" });

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "UNAVAILABLE", retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("reports HTTP %i as unavailable", async status => {
    const { adapter } = setup(async () => new Response("inaccessible release listing", { status }));
    await expect(adapter.check()).rejects.toMatchObject({
      updateCode: "UNAVAILABLE",
      retryable: false,
      detail: undefined,
    });
  });

  it("distinguishes a rate-limited response from an unavailable release list", async () => {
    const { adapter } = setup(async () => new Response("", {
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
    }));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "NETWORK", retryable: true });
  });

  it("does not propagate raw fetch errors", async () => {
    const { adapter } = setup(async () => { throw new Error("untrusted transport detail"); });

    await expect(adapter.check()).rejects.toMatchObject({
      updateCode: "NETWORK",
      retryable: true,
      detail: undefined,
    });
  });

  it("rejects an unexpected response instead of reporting that no update exists", async () => {
    const { adapter } = setup(async () => Response.json({ message: "unexpected response" }));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "INTEGRITY", retryable: false });
  });

  it("rejects malformed release records instead of reporting no update", async () => {
    const { adapter } = setup(async () => Response.json([{ message: "unexpected response" }]));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "INTEGRITY", retryable: false });
  });

  it("does not claim to find the newest release from an incomplete list", async () => {
    const { adapter, fetch } = setup(async () => Response.json([release("v0.1.0-rc.5")], {
      headers: { link: '<https://wrong-host.invalid/next>; rel="next"' },
    }));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "UNAVAILABLE", retryable: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("stops reading when a release response exceeds its bounded size", async () => {
    const cancel = vi.fn();
    const { adapter } = setup(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024)); },
      cancel,
    })));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "INTEGRITY", retryable: false });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("times out a pending request without exposing the native error", async () => {
    vi.useFakeTimers();
    try {
      const { adapter } = setup(async (_input, options) => await new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new Error("untrusted timeout detail")), { once: true });
      }));
      const result = expect(adapter.check()).rejects.toMatchObject({
        updateCode: "NETWORK",
        retryable: true,
        detail: undefined,
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes an immutable installer proof for the selected version only", async () => {
    const tag = "v0.1.0-rc.10";
    const name = "onePix-0.1.0-rc.10-mac-arm64.dmg";
    const { adapter, fetch } = setup(async () => Response.json([
      release(tag, [], { assets: [
        uploadedInstaller(tag, "onePix-0.1.0-rc.10-mac-arm64-unsigned.dmg"),
        uploadedInstaller(tag, name),
      ] }),
    ]));

    expect(adapter.getInstaller("0.1.0-rc.10")).toBeUndefined();
    await adapter.check();
    const installer = adapter.getInstaller("0.1.0-rc.10");
    expect(installer).toEqual({
      version: "0.1.0-rc.10",
      name,
      size: 210_000_000,
      sha256: installerDigest,
      url: `${downloadRoot}/${tag}/${name}`,
    });
    expect(Object.isFrozen(installer)).toBe(true);
    expect(adapter.getInstaller("0.1.0-rc.9")).toBeUndefined();
    fetch.mockResolvedValueOnce(Response.json([]));
    await adapter.check();
    expect(adapter.getInstaller("0.1.0-rc.10")).toBeUndefined();
  });

  it.each([
    { digest: null },
    { digest: "sha1:untrusted" },
    { browser_download_url: "https://wrong-host.invalid/installer.dmg" },
    { browser_download_url: `${downloadRoot}/v0.1.0-rc.8/onePix-0.1.0-rc.9-mac-arm64.dmg` },
    { browser_download_url: `${downloadRoot}/v0.1.0-rc.9/onePix-0.1.0-rc.9-mac-arm64.dmg?unexpected=1` },
  ])("ignores unverified installer metadata", async (metadata) => {
    const { adapter } = setup(async () => Response.json([
      release("v0.1.0-rc.9", [], { assets: [
        uploadedInstaller("v0.1.0-rc.9", "onePix-0.1.0-rc.9-mac-arm64.dmg", metadata),
      ] }),
      release("v0.1.0-rc.4"),
    ]));

    await expect(adapter.check()).resolves.toMatchObject({ state: "available", version: "0.1.0-rc.4" });
    expect(adapter.getInstaller("0.1.0-rc.9")).toBeUndefined();
  });

  it("downloads the observed installer, emits verified proof and opens only after an explicit request", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, cacheDownload, verifiedPath, openInstaller } = setup(async () => Response.json([release(`v${version}`)]));
    const event = vi.fn();
    adapter.subscribe(event);

    await expect(adapter.download(version)).rejects.toMatchObject({ updateCode: "STATE" });
    await adapter.check();
    await expect(adapter.download("0.1.0-rc.11")).rejects.toMatchObject({ updateCode: "STATE" });
    await expect(adapter.openInstaller(version)).rejects.toMatchObject({ updateCode: "STATE" });
    await adapter.download(version);

    expect(cacheDownload).toHaveBeenCalledExactlyOnceWith(
      adapter.getInstaller(version), expect.any(AbortSignal), expect.any(Function),
    );
    expect(event.mock.calls).toEqual([
      [{ type: "download-progress", generation: 1, version, percent: 75 }],
      [{ type: "installer-downloaded", channel: "rc", generation: 1, version, integrity: "verified" }],
    ]);
    expect(verifiedPath).not.toHaveBeenCalled();
    expect(openInstaller).not.toHaveBeenCalled();

    await expect(adapter.openInstaller("0.1.0-rc.11")).rejects.toMatchObject({ updateCode: "STATE" });
    await expect(adapter.openInstaller(version)).resolves.toBeUndefined();
    expect(verifiedPath).toHaveBeenCalledExactlyOnceWith(adapter.getInstaller(version));
    expect(openInstaller).toHaveBeenCalledExactlyOnceWith(verifiedInstallerPath);
    await expect(adapter.install()).rejects.toMatchObject({ updateCode: "UNAVAILABLE" });
  });

  it("deduplicates cache work and aborts a stale download when a replacement check starts", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, fetch, cacheDownload, openInstaller } = setup(async () => Response.json([release(`v${version}`)]));
    const pending = Promise.withResolvers<void>();
    cacheDownload.mockImplementation(async () => pending.promise);
    const event = vi.fn();
    adapter.subscribe(event);

    await adapter.check();
    const first = adapter.download(version);
    const second = adapter.download(version);
    expect(second).toBe(first);
    const bothRejected = Promise.all([
      expect(first).rejects.toMatchObject({ updateCode: "STATE" }),
      expect(second).rejects.toMatchObject({ updateCode: "STATE" }),
    ]);
    await vi.waitFor(() => expect(cacheDownload).toHaveBeenCalledOnce());
    const [, signal, progress] = cacheDownload.mock.calls[0]!;
    fetch.mockResolvedValueOnce(Response.json([release("v0.1.0-rc.11")]));
    await adapter.check();
    expect(signal.aborted).toBe(true);
    progress(100);
    pending.resolve();
    await bothRejected;

    expect(event).not.toHaveBeenCalled();
    await expect(adapter.openInstaller(version)).rejects.toMatchObject({ updateCode: "STATE" });
    expect(openInstaller).not.toHaveBeenCalled();
  });

  it("cancels the current transfer without revoking the release, and serializes its retry after cleanup", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, cacheDownload } = setup(async () => Response.json([release(`v${version}`)]));
    const pending = Promise.withResolvers<void>();
    cacheDownload.mockImplementationOnce(async () => pending.promise);
    const event = vi.fn();
    adapter.subscribe(event);

    await adapter.check();
    const original = expect(adapter.download(version)).rejects.toMatchObject({ updateCode: "STATE" });
    await vi.waitFor(() => expect(cacheDownload).toHaveBeenCalledOnce());
    const [, signal, progress] = cacheDownload.mock.calls[0]!;
    expect(adapter.cancelDownload("0.1.0-rc.9")).toBe(false);
    expect(adapter.cancelDownload(version)).toBe(true);
    expect(signal.aborted).toBe(true);
    const retry = adapter.download(version);
    await Promise.resolve();
    expect(cacheDownload).toHaveBeenCalledOnce();
    expect(adapter.getInstaller(version)).toMatchObject({ version });

    progress(100);
    pending.resolve();
    await original;
    await retry;

    expect(cacheDownload).toHaveBeenCalledTimes(2);
    expect(event.mock.calls).toEqual([
      [{ type: "download-progress", generation: 1, version, percent: 75 }],
      [{ type: "installer-downloaded", channel: "rc", generation: 1, version, integrity: "verified" }],
    ]);
    expect(adapter.cancelDownload(version)).toBe(false);
    await expect(adapter.openInstaller(version)).resolves.toBeUndefined();
  });

  it("can cancel a queued retry while the preceding canceled transfer settles", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, cacheDownload } = setup(async () => Response.json([release(`v${version}`)]));
    const pending = Promise.withResolvers<void>();
    cacheDownload.mockImplementationOnce(async () => pending.promise);
    const event = vi.fn();
    adapter.subscribe(event);

    await adapter.check();
    const first = expect(adapter.download(version)).rejects.toMatchObject({ updateCode: "STATE" });
    await vi.waitFor(() => expect(cacheDownload).toHaveBeenCalledOnce());
    expect(adapter.cancelDownload(version)).toBe(true);
    const queued = expect(adapter.download(version)).rejects.toMatchObject({ updateCode: "STATE" });

    expect(adapter.cancelDownload(version)).toBe(true);
    pending.resolve();
    await Promise.all([first, queued]);

    expect(cacheDownload).toHaveBeenCalledOnce();
    expect(event).not.toHaveBeenCalled();
  });

  it("does not emit or open an installer after disposal", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, cacheDownload, openInstaller } = setup(async () => Response.json([release(`v${version}`)]));
    const pending = Promise.withResolvers<void>();
    cacheDownload.mockImplementation(async () => pending.promise);
    const event = vi.fn();
    adapter.subscribe(event);

    await adapter.check();
    const download = expect(adapter.download(version)).rejects.toMatchObject({ updateCode: "UNAVAILABLE" });
    await vi.waitFor(() => expect(cacheDownload).toHaveBeenCalledOnce());
    const [, signal, progress] = cacheDownload.mock.calls[0]!;
    const disposed = vi.fn();
    const closing = adapter.dispose().then(disposed);
    expect(signal.aborted).toBe(true);
    await Promise.resolve();
    expect(disposed).not.toHaveBeenCalled();
    progress(100);
    pending.resolve();
    await download;
    await closing;
    expect(disposed).toHaveBeenCalledOnce();

    expect(event).not.toHaveBeenCalled();
    expect(adapter.getInstaller(version)).toBeUndefined();
    await expect(adapter.openInstaller(version)).rejects.toMatchObject({ updateCode: "UNAVAILABLE" });
    expect(openInstaller).not.toHaveBeenCalled();
  });

  it("rechecks the selected installer after the cache verifies its path", async () => {
    const version = "0.1.0-rc.10";
    const { adapter, fetch, verifiedPath, openInstaller } = setup(async () => Response.json([release(`v${version}`)]));
    const pending = Promise.withResolvers<string>();
    verifiedPath.mockImplementation(async () => pending.promise);

    await adapter.check();
    await adapter.download(version);
    const open = expect(adapter.openInstaller(version)).rejects.toMatchObject({ updateCode: "STATE" });
    expect(verifiedPath).toHaveBeenCalledOnce();
    fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "UNAVAILABLE" });
    pending.resolve(verifiedInstallerPath);
    await open;

    expect(openInstaller).not.toHaveBeenCalled();
  });
});
