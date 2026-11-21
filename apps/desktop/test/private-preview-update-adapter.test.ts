import { describe, expect, it, vi } from "vitest";

import { PrivatePreviewUpdateAdapter } from "../src/main/private-preview-update-adapter.js";

const previewToken = "github_pat_private_preview_fixture";
const releasesEndpoint = "https://api.github.com/repos/OnePix-ai/onePix/releases?per_page=100";
const selectedReleasePage = "https://github.com/OnePix-ai/onePix/releases/tag/v0.1.0-rc.10";

function release(tag: string, devices: readonly string[] = ["mac-arm64"], overrides: object = {}) {
  const version = tag.slice(1);
  return {
    tag_name: tag,
    draft: false,
    prerelease: true,
    html_url: "https://wrong-host.invalid/ignored-release-url",
    assets: devices.map(device => ({
      name: `onePix-${version}-${device}-unsigned.${device === "win-x64" ? "exe" : "dmg"}`,
      state: "uploaded",
      size: 210_000_000,
      browser_download_url: "https://wrong-host.invalid/ignored-download-url",
    })),
    ...overrides,
  };
}

function setup(response: (
  input: Parameters<typeof fetch>[0],
  options?: RequestInit,
) => Promise<Response>, options: Partial<ConstructorParameters<typeof PrivatePreviewUpdateAdapter>[0]> = {}) {
  const fetch = vi.fn(response);
  const openExternal = vi.fn(async (_url: string) => undefined);
  const adapter = new PrivatePreviewUpdateAdapter({
    currentVersion: "0.1.0-rc.3",
    platform: "darwin",
    arch: "arm64",
    readToken: () => previewToken,
    openExternal,
    fetch,
    ...options,
  });
  return { adapter, fetch, openExternal };
}

describe("private RC update discovery", () => {
  it("selects the highest newer published RC with an uploaded installer for the current device", async () => {
    const { adapter, fetch } = setup(async () => Response.json([
      release("v0.3.0", ["mac-arm64"], { prerelease: false }),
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
    expect(new Headers(options?.headers).get("authorization")).toBe(`Bearer ${previewToken}`);
    expect(options).toMatchObject({ redirect: "error" });
    expect(String(url)).not.toContain(previewToken);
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

  it("reports no update for an authenticated release list containing only old or incompatible versions", async () => {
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

  it("does not send a request when no private-release credential is available", async () => {
    const { adapter, fetch } = setup(async () => Response.json([]), { readToken: () => undefined });

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "AUTH_REQUIRED", retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("reports HTTP %i as missing release access", async status => {
    const { adapter } = setup(async () => new Response(previewToken, { status }));
    await expect(adapter.check()).rejects.toMatchObject({
      updateCode: "AUTH_REQUIRED",
      retryable: false,
      detail: undefined,
    });
  });

  it("keeps rate limiting and authentication failures distinct", async () => {
    const { adapter } = setup(async () => new Response("", {
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
    }));

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "NETWORK", retryable: true });
  });

  it("does not propagate raw fetch errors or token details", async () => {
    const { adapter } = setup(async () => { throw new Error(`sensitive ${previewToken}`); });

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
        options?.signal?.addEventListener("abort", () => reject(new Error(previewToken)), { once: true });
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

  it("opens only the exact observed release in the browser and never signals a downloaded update", async () => {
    const { adapter, openExternal } = setup(async () => Response.json([release("v0.1.0-rc.10")]));
    const event = vi.fn();
    adapter.subscribe(event);

    await expect(adapter.download("0.1.0-rc.10")).rejects.toMatchObject({ updateCode: "STATE" });
    await adapter.check();
    await expect(adapter.download("0.1.0-rc.11")).rejects.toMatchObject({ updateCode: "STATE" });
    await expect(adapter.download("https://wrong-host.invalid/install")).rejects.toMatchObject({ updateCode: "STATE" });
    await expect(adapter.download("0.1.0-rc.10")).resolves.toBeUndefined();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(selectedReleasePage);
    await expect(adapter.install()).rejects.toMatchObject({ updateCode: "UNAVAILABLE" });
    expect(event).not.toHaveBeenCalled();
  });

  it("invalidates the browser action when a subsequent check fails", async () => {
    let token: string | undefined = previewToken;
    const { adapter, openExternal } = setup(async () => Response.json([release("v0.1.0-rc.10")]), {
      readToken: () => token,
    });
    await adapter.check();
    token = undefined;

    await expect(adapter.check()).rejects.toMatchObject({ updateCode: "AUTH_REQUIRED" });
    await expect(adapter.download("0.1.0-rc.10")).rejects.toMatchObject({ updateCode: "STATE" });
    expect(openExternal).not.toHaveBeenCalled();
  });
});
