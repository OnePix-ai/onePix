import { mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { PNG } from "pngjs";
import { createServer, type ViteDevServer } from "vite";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const fixtureEntry = join(repositoryRoot, "tests", "e2e", "fixtures", "quick-create-electron-main.ts");
const mediaPath = join(repositoryRoot, "tests", "fixtures", "media", "input.mp4");

interface LayoutSnapshot {
  readonly actionVisible: boolean;
  readonly activityBelowForm: boolean;
  readonly clippedControls: string[];
  readonly clientWidth: number;
  readonly documentWidth: number;
  readonly overflow: boolean;
}

async function waitForReady(page: Page): Promise<void> {
  await expect(page.getByText("Utility ready")).toBeVisible();
  await expect(page.getByRole("option", { name: "Editorial" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Create video" })).toBeEnabled();
}

async function playableDuration(page: Page): Promise<number> {
  const video = page.getByLabel("Completed video");
  await expect(video).toBeVisible();
  return video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    if (media.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise<void>((resolveMetadata, rejectMetadata) => {
        const timeout = window.setTimeout(() => rejectMetadata(new Error("metadata timeout")), 8_000);
        media.addEventListener("loadedmetadata", () => {
          window.clearTimeout(timeout);
          resolveMetadata();
        }, { once: true });
        media.addEventListener("error", () => {
          window.clearTimeout(timeout);
          rejectMetadata(new Error("media error"));
        }, { once: true });
        media.load();
      });
    }
    media.muted = true;
    await media.play();
    await new Promise<void>((resolvePlayback) => window.setTimeout(resolvePlayback, 180));
    media.pause();
    return media.duration;
  });
}

async function layoutSnapshot(page: Page): Promise<LayoutSnapshot> {
  return page.evaluate(() => {
    const form = document.querySelector(".quick-create-form")?.getBoundingClientRect();
    const activity = document.querySelector(".task-activity-card")?.getBoundingClientRect();
    const action = document.querySelector<HTMLButtonElement>(".quick-create-actions .action-button");
    action?.scrollIntoView({ block: "center" });
    const actionBox = action?.getBoundingClientRect();
    const clippedControls = [...document.querySelectorAll<HTMLElement>("button, input, select, textarea, video")]
      .flatMap((control) => {
        const box = control.getBoundingClientRect();
        return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5
          ? [control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName]
          : [];
      });
    return {
      actionVisible: actionBox !== undefined && actionBox.top >= 0 && actionBox.bottom <= window.innerHeight,
      activityBelowForm: form !== undefined && activity !== undefined && activity.top >= form.bottom,
      clippedControls,
      clientWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
}

async function expectNonblankScreenshot(
  path: string,
  width: number,
  height: number,
): Promise<void> {
  const bytes = await readFile(path);
  const png = PNG.sync.read(bytes);
  const colors = new Set<string>();
  let nonBackground = 0;
  for (let offset = 0; offset < png.data.length; offset += 4) {
    const color = `${String(png.data[offset])}:${String(png.data[offset + 1])}:${String(png.data[offset + 2])}`;
    colors.add(color);
    if (color !== "245:246:246" && color !== "255:255:255") nonBackground += 1;
  }
  expect({ height: png.height, width: png.width }).toEqual({ height, width });
  expect(colors.size).toBeGreaterThan(32);
  expect(nonBackground).toBeGreaterThan(width * height * 0.01);
}

test("runs the single-window Standard Quick Create desktop workflow", async ({}, testInfo) => {
  test.setTimeout(60_000);
  let server: ViteDevServer | undefined;
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("quick-create-profile");
  try {
    server = await createServer({
      configFile: false,
      logLevel: "silent",
      plugins: [react()],
      root: desktopRoot,
      server: { host: "127.0.0.1", port: 0, strictPort: false },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") {
      throw new Error("Quick Create fixture server has no TCP address");
    }
    const origin = `http://127.0.0.1:${String(address.port)}`;
    await mkdir(profilePath, { recursive: true });
    electronApp = await _electron.launch({
      args: [fixtureEntry, origin, profilePath, mediaPath],
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      timeout: 15_000,
    });
    const page = await electronApp.firstWindow({ timeout: 15_000 });
    await page.waitForLoadState("domcontentloaded");
    await waitForReady(page);
    const initialWindow = await electronApp.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.id,
    );

    await page.getByRole("textbox", { name: "Script" }).fill("fixture warning success");
    await page.getByRole("button", { name: "Select BGM" }).click();
    await expect(page.getByText("fixture-bgm.wav")).toBeVisible();
    await page.getByRole("button", { name: "Create video" }).click();
    await expect(page.locator(".task-status")).toHaveText("completed");
    await expect(page.getByRole("list", { name: "Task warnings" })).toHaveText(
      "Task metadata could not be saved",
    );
    expect(await playableDuration(page)).toBeGreaterThan(0);

    const wideLayout = await layoutSnapshot(page);
    expect(wideLayout).toMatchObject({
      actionVisible: true,
      activityBelowForm: true,
      clippedControls: [],
      overflow: false,
    });
    expect(wideLayout.documentWidth).toBeLessThanOrEqual(wideLayout.clientWidth);
    const wideScreenshot = testInfo.outputPath("quick-create-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);

    await waitForReady(page);
    await page.getByRole("button", { name: "Fixed" }).click();
    await expect(page.getByRole("combobox", { name: "Split mode" })).toBeVisible();
    await page.getByRole("textbox", { name: "Script" }).fill("fixture failure");
    await page.getByRole("button", { name: "Create video" }).click();
    await expect(page.locator(".task-status")).toHaveText("failed");
    const diagnostic = page.getByRole("alert");
    await expect(diagnostic).toHaveText("Task execution failed");
    await page.waitForTimeout(100);
    await expect(diagnostic).toHaveText("Task execution failed");
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("completed");

    await waitForReady(page);
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("textbox", { name: "Script" }).fill("fixture cancel and resume");
    await page.getByRole("button", { name: "Create video" }).click();
    await expect(page.getByText("Waiting for cancellation")).toBeVisible();
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("interrupted");
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("completed");
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(390, 844);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390);
    const compactLayout = await layoutSnapshot(page);
    expect(compactLayout).toMatchObject({
      actionVisible: true,
      activityBelowForm: true,
      clippedControls: [],
      overflow: false,
    });
    expect(compactLayout.documentWidth).toBeLessThanOrEqual(compactLayout.clientWidth);
    const compactScreenshot = testInfo.outputPath("quick-create-390x844.png");
    await page.screenshot({ path: compactScreenshot, scale: "css" });
    await expectNonblankScreenshot(compactScreenshot, 390, 844);

    const visibleSurface = await page.evaluate(() => [
      document.body.textContent ?? "",
      ...[...document.querySelectorAll<HTMLInputElement>("input")].map((input) => input.value),
    ].join("\n"));
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);
    const diagnostics = await electronApp.evaluate(({ BrowserWindow }) => {
      const value = Reflect.get(globalThis, "__onePixQuickCreateDiagnostics") as {
        prepareCount: number;
        requests: Array<{ request: { input: { mode: string; split_mode?: string }; pipeline_id: string; pipeline_version: string }; taskId: string }>;
        windows: number[];
      };
      return {
        prepareCount: value.prepareCount,
        requests: value.requests,
        windowCount: BrowserWindow.getAllWindows().length,
        windowId: BrowserWindow.getAllWindows()[0]?.id,
      };
    });
    expect(diagnostics.windowCount).toBe(1);
    expect(diagnostics.windowId).toBe(initialWindow);
    expect(diagnostics.requests.map(({ request }) => request.input.mode)).toEqual([
      "generate",
      "fixed",
      "generate",
    ]);
    expect(diagnostics.requests[1]?.request.input.split_mode).toBe("paragraph");
    for (const { request } of diagnostics.requests) {
      expect(request.pipeline_id).toBe("standard");
      expect(request.pipeline_version).toBe("1.0.0");
    }
  } finally {
    await electronApp?.close().catch(() => undefined);
    await server?.close();
    await rm(profilePath, { force: true, recursive: true });
  }
});
