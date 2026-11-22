import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PublicInstallerCache } from "../src/main/public-installer-cache.js";
import type { PublicReleaseInstaller } from "../src/main/public-release-update-adapter.js";

const content = Buffer.from("verified installer bytes");
const name = "onePix-0.1.0-rc.6-mac-x64-unsigned.dmg";
const asset: PublicReleaseInstaller = {
  version: "0.1.0-rc.6",
  name,
  size: content.length,
  sha256: createHash("sha256").update(content).digest("hex"),
  url: "https://github.com/OnePix-ai/onePix/releases/download/v0.1.0-rc.6/onePix-0.1.0-rc.6-mac-x64-unsigned.dmg",
};
const delivery = "https://release-assets.githubusercontent.com/github-production-release-asset/123/example?signature=fixture";
let cacheRoot: string;

beforeEach(async () => {
  cacheRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-public-installer-")));
});

afterEach(async () => {
  await rm(cacheRoot, { recursive: true, force: true });
});

function redirect(url: string): Response {
  return new Response(null, { status: 302, headers: { location: url } });
}

function download(cache: PublicInstallerCache): Promise<void> {
  return cache.download(asset, new AbortController().signal, () => undefined);
}

describe("PublicInstallerCache", () => {
  it("does not publish a download or report readiness when marking fails", async () => {
    const markProvenance = vi.fn(async () => { throw new Error("private marking failure"); });
    const cache = new PublicInstallerCache({
      cacheRoot,
      fetch: async () => new Response(content),
      markProvenance,
    });
    const progress = vi.fn();

    await expect(cache.download(asset, new AbortController().signal, progress))
      .rejects.toMatchObject({ updateCode: "UNAVAILABLE", detail: undefined });
    expect(markProvenance).toHaveBeenCalledOnce();
    expect(progress).not.toHaveBeenCalledWith(100);
    expect(await readdir(join(cacheRoot, "public-installers"))).toEqual([]);
  });

  it("requires provenance when reusing a cached file or returning its path", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(content));
    const markProvenance = vi.fn(async (_path: string) => undefined);
    const cache = new PublicInstallerCache({ cacheRoot, fetch, markProvenance });
    await download(cache);
    const stored = await cache.verifiedPath(asset);
    expect(markProvenance).toHaveBeenLastCalledWith(stored);

    markProvenance.mockRejectedValue(new Error("private marking failure"));
    await expect(download(cache)).rejects.toMatchObject({ updateCode: "UNAVAILABLE", detail: undefined });
    await expect(cache.verifiedPath(asset)).rejects.toMatchObject({ updateCode: "UNAVAILABLE", detail: undefined });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects payload changes during provenance marking", async () => {
    const cache = new PublicInstallerCache({
      cacheRoot,
      fetch: async () => new Response(content),
      markProvenance: path => writeFile(path, Buffer.alloc(content.length)),
    });

    await expect(download(cache)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    expect(await readdir(join(cacheRoot, "public-installers"))).toEqual([]);
  });

  it("rejects replacement of the cached installer during provenance marking even if bytes match", async () => {
    let replace = false;
    const cache = new PublicInstallerCache({
      cacheRoot,
      fetch: async () => new Response(content),
      markProvenance: async path => {
        if (replace) {
          await rename(path, `${path}.original`);
          await writeFile(path, content);
        }
      },
    });
    await download(cache);
    replace = true;

    await expect(cache.verifiedPath(asset)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
  });

  it.runIf(process.platform === "darwin")("writes and preserves actual macOS quarantine on a harmless fixture", async () => {
    const xattr = promisify(execFile);
    const cache = new PublicInstallerCache({ cacheRoot, fetch: async () => new Response(content) });
    await download(cache);
    const stored = await cache.verifiedPath(asset);
    const attribute = "com.apple.quarantine";
    const read = async () => (await xattr("/usr/bin/xattr", ["-sp", attribute, stored])).stdout.trim();

    expect(await read()).toMatch(/^0081;[a-f0-9]+;onePix;$/u);
    const stronger = "0087;67123456;FixtureDownload;";
    await xattr("/usr/bin/xattr", ["-sw", attribute, stronger, stored]);
    await expect(cache.verifiedPath(asset)).resolves.toBe(stored);
    expect(await read()).toBe(stronger);
    expect(await readFile(stored)).toEqual(content);
  });

  it.runIf(process.platform === "win32")("writes an NTFS Internet zone and preserves a restricted zone", async () => {
    const cache = new PublicInstallerCache({ cacheRoot, fetch: async () => new Response(content) });
    const windowsName = "onePix-0.1.0-rc.6-win-x64-unsigned.exe";
    const windowsAsset = { ...asset, name: windowsName, url: asset.url.replace(asset.name, windowsName) };
    await cache.download(windowsAsset, new AbortController().signal, () => undefined);
    const stored = await cache.verifiedPath(windowsAsset);
    const stream = `${stored}:Zone.Identifier`;
    expect(await readFile(stream, "utf8")).toBe("[ZoneTransfer]\r\nZoneId=3\r\n");
    const restricted = Buffer.from("\uFEFF[ZoneTransfer]\r\nZoneId=4\r\n", "utf16le");
    await writeFile(stream, restricted);
    await expect(cache.verifiedPath(windowsAsset)).resolves.toBe(stored);
    expect(await readFile(stream)).toEqual(restricted);
  });

  it("fetches an official GitHub redirect anonymously and reuses only reverified bytes", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(redirect(delivery))
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(content.subarray(0, 4));
          stream.enqueue(content.subarray(4));
          stream.close();
        },
      })))
      .mockImplementation(async () => new Response(content));
    const cache = new PublicInstallerCache({ cacheRoot, fetch });
    const progress = vi.fn();

    await cache.download(asset, new AbortController().signal, progress);
    const path = await cache.verifiedPath(asset);
    expect(basename(path)).toBe(asset.name);
    expect(await readFile(path)).toEqual(content);
    expect(fetch.mock.calls.map(([url, options]) => [
      url, options?.credentials, options?.redirect, new Headers(options?.headers).get("authorization"),
    ])).toEqual([[asset.url, "omit", "manual", null], [delivery, "omit", "manual", null]]);
    expect(progress).toHaveBeenLastCalledWith(100);

    await download(cache);
    expect(fetch).toHaveBeenCalledTimes(2);
    await writeFile(path, Buffer.alloc(content.length));
    await expect(cache.verifiedPath(asset)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    await download(cache);
    expect(await readFile(await cache.verifiedPath(asset))).toEqual(content);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["corrupted", Buffer.alloc(content.length)],
    ["truncated", content.subarray(0, -1)],
    ["oversized", Buffer.concat([content, content])],
  ])("cleans up %s bytes without publishing an installer", async (_case, bytes) => {
    const cache = new PublicInstallerCache({ cacheRoot, fetch: async () => new Response(bytes) });

    await expect(download(cache)).rejects.toMatchObject({ updateCode: "INTEGRITY", detail: undefined });
    await expect(cache.verifiedPath(asset)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    expect(await readdir(join(cacheRoot, "public-installers"))).toEqual([]);
  });

  it.each([
    "https://release-assets.githubusercontent.com.attacker.invalid/file",
    "http://release-assets.githubusercontent.com/file",
    "https://user:secret@release-assets.githubusercontent.com/file",
  ])("rejects an unapproved redirect before requesting it", async url => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(redirect(url));
    const cache = new PublicInstallerCache({ cacheRoot, fetch });

    await expect(download(cache)).rejects.toMatchObject({ updateCode: "INTEGRITY", detail: undefined });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("requires the exact published installer URL and bounded asset metadata", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const cache = new PublicInstallerCache({ cacheRoot, fetch });
    for (const candidate of [
      { ...asset, url: `${asset.url}?token=fixture` },
      { ...asset, name: "../onePix.dmg" },
      { ...asset, size: 401 * 1024 * 1024 },
    ]) {
      await expect(cache.download(candidate, new AbortController().signal, () => undefined))
        .rejects.toMatchObject({ updateCode: "INTEGRITY", detail: undefined });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not follow a redirect returned by the GitHub asset host", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(redirect(delivery))
      .mockResolvedValueOnce(redirect(delivery));
    const cache = new PublicInstallerCache({ cacheRoot, fetch });

    await expect(download(cache)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("cancels a stalled stream and removes the partial file", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(content.subarray(0, 4)); },
      cancel,
    });
    const cache = new PublicInstallerCache({ cacheRoot, fetch: async () => new Response(body) });
    const controller = new AbortController();
    const operation = cache.download(asset, controller.signal, percent => {
      if (percent > 0) controller.abort(new Error("private cancellation reason"));
    });

    await expect(operation).rejects.toMatchObject({ updateCode: "NETWORK", detail: undefined });
    expect(cancel).toHaveBeenCalledOnce();
    expect(await readdir(join(cacheRoot, "public-installers"))).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses linked cached installers even when their bytes match", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(content));
    const cache = new PublicInstallerCache({ cacheRoot, fetch });
    await download(cache);
    const path = await cache.verifiedPath(asset);
    const outside = join(dirname(dirname(path)), "outside.bin");
    await writeFile(outside, content);
    await rm(path);
    await symlink(outside, path);

    await expect(cache.verifiedPath(asset)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    await expect(download(cache)).rejects.toMatchObject({ updateCode: "INTEGRITY" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(await readFile(outside)).toEqual(content);
  });
});
