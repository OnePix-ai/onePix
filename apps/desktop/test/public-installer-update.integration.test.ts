import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { PublicInstallerCache } from "../src/main/public-installer-cache.js";
import { PublicReleaseUpdateAdapter } from "../src/main/public-release-update-adapter.js";
import { UpdateCoordinator } from "../src/main/update-coordinator.js";

async function harness(version: string) {
  const cacheRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-release-update-")));
  const contents = "onePix update installer fixture";
  const name = `onePix-${version}-mac-x64-unsigned.dmg`;
  const list = "https://api.github.com/repos/OnePix-ai/onePix/releases?per_page=100";
  const download = `https://github.com/OnePix-ai/onePix/releases/download/v${version}/${name}`;
  const asset = "https://release-assets.githubusercontent.com/evidence.dmg";
  const openInstaller = vi.fn(async (path: string) => {
    expect(await readFile(path, "utf8")).toBe(contents);
  });
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    expect(new Headers(options?.headers).has("authorization")).toBe(false);
    if (input === list) {
      return Response.json([{
        draft: false, prerelease: version.includes("-rc."), tag_name: `v${version}`,
        assets: [{ name, size: contents.length, state: "uploaded", browser_download_url: download,
          digest: `sha256:${createHash("sha256").update(contents).digest("hex")}` }],
      }]);
    }
    expect(options?.redirect).toBe("manual");
    if (input === download) return new Response(null, { status: 302, headers: { location: asset } });
    expect(input).toBe(asset);
    return new Response(contents, { headers: { "content-length": String(contents.length) } });
  });
  const createCoordinator = (automaticDownload: boolean) => new UpdateCoordinator({
    activity: { isActive: () => false },
    adapter: new PublicReleaseUpdateAdapter({
      currentVersion: "0.1.0-rc.6", channel: "rc", platform: "darwin", arch: "x64",
      installerCache: new PublicInstallerCache({ cacheRoot, fetch: fetcher }),
      openInstaller, fetch: fetcher,
    }),
    automaticDownload,
    channel: "rc",
    currentVersion: "0.1.0-rc.6",
    logger: { error: vi.fn() },
  });
  return { cacheRoot, contents, createCoordinator, fetcher, list, openInstaller };
}

it.each(["0.1.0-rc.7", "0.1.0"])("downloads %s automatically and only opens an installer whose digest still matches", async version => {
  const { cacheRoot, contents, createCoordinator, openInstaller } = await harness(version);
  const coordinator = createCoordinator(true);
  try {
    expect(await coordinator.check()).toMatchObject({ state: "downloading" });
    await expect.poll(() => coordinator.get()).toMatchObject({ state: "ready", version });
    expect(openInstaller).not.toHaveBeenCalled();
    expect(await coordinator.restartAndInstall()).toMatchObject({ state: "ready" });
    expect(openInstaller).toHaveBeenCalledOnce();
    const installerPath = openInstaller.mock.calls[0]![0];
    await writeFile(installerPath, "tampered installer");
    expect(await coordinator.restartAndInstall()).toMatchObject({ state: "error", code: "INTEGRITY", retryable: true });
    expect(openInstaller).toHaveBeenCalledOnce();
    expect(await coordinator.check()).toMatchObject({ state: "downloading" });
    await expect.poll(() => coordinator.get()).toMatchObject({ state: "ready", version });
    expect(await readFile(installerPath, "utf8")).toBe(contents);
  } finally {
    await coordinator.dispose();
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

it.each([
  ["0.1.0-rc.7", false], ["0.1.0-rc.7", true],
  ["0.1.0", false], ["0.1.0", true],
] as const)("restores verified %s on launch without a new transfer (automatic=%s)", async (version, automatic) => {
  const { cacheRoot, createCoordinator, fetcher, list, openInstaller } = await harness(version);
  const first = createCoordinator(false);
  const reopened = createCoordinator(automatic);
  const tampered = createCoordinator(false);
  try {
    expect(await first.check()).toMatchObject({ state: "available", version });
    expect(await first.download()).toMatchObject({ state: "ready", version });
    await first.dispose();
    const installerRequests = () => fetcher.mock.calls.filter(([input]) => input !== list).length;
    expect(installerRequests()).toBe(2);

    expect(await reopened.check()).toMatchObject({ state: "ready", version, release: { manual_install: true } });
    expect(installerRequests()).toBe(2);
    expect(openInstaller).not.toHaveBeenCalled();
    expect(reopened.offerReminder(version)).toBe(true);
    expect(await reopened.restartAndInstall()).toMatchObject({ state: "ready", version });
    expect(reopened.get()).not.toHaveProperty("reminder");
    expect(openInstaller).toHaveBeenCalledOnce();
    await reopened.dispose();

    const installerPath = openInstaller.mock.calls[0]![0];
    const original = await readFile(installerPath);
    await writeFile(installerPath, Buffer.alloc(original.length, 42));
    expect(await tampered.check()).toMatchObject({ state: "available", version });
    expect(installerRequests()).toBe(2);
    expect(openInstaller).toHaveBeenCalledOnce();
  } finally {
    await Promise.all([first.dispose(), reopened.dispose(), tampered.dispose()]);
    await rm(cacheRoot, { recursive: true, force: true });
  }
});
