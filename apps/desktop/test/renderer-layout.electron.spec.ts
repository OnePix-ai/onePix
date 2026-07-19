import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";

const projectRequire = createRequire(import.meta.url);
const electronPackageManifest = projectRequire.resolve("electron/package.json");
const electronPackageRoot = dirname(electronPackageManifest);
const electronDistRoot = realpathSync(join(electronPackageRoot, "dist"));
const electronExecutable = realpathSync(projectRequire("electron") as string);
const executableWithinDist = relative(electronDistRoot, electronExecutable);
const electronPackageVersion = (
  projectRequire(electronPackageManifest) as { version?: unknown }
).version;

if (
  executableWithinDist === "" ||
  executableWithinDist === ".." ||
  executableWithinDist.startsWith(`..${sep}`) ||
  isAbsolute(executableWithinDist)
) {
  throw new Error("Renderer layout Electron executable is outside the package dist directory");
}
if (electronPackageVersion !== "43.1.0") {
  throw new Error("Renderer layout Electron package version is not pinned to 43.1.0");
}
const testDirectory = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(testDirectory, "..");
const electronMain = join(testDirectory, "fixtures", "renderer-layout-electron-main.cjs");
const longPath = `/canonical/${"unbroken-path-segment-".repeat(24)}clip.mov`;
const longAction = `Rendering ${"long-status-".repeat(30)}frames`;
const taskEventChannel = "onepix-test:layout-task-event";
const electronLaunchTimeout = 10_000;
const electronCloseTimeout = 2_000;
const viewports = [
  { height: 844, layout: "compact", width: 320 },
  { height: 844, layout: "compact", width: 390 },
  { height: 900, layout: "wide", width: 1280 },
  { height: 1200, layout: "wide", width: 3840 },
] as const;

interface LayoutRuntime {
  readonly application: ElectronApplication;
  readonly page: Page;
  readonly userDataDirectory: string;
}

let origin: string;
let server: ViteDevServer | undefined;

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildExit(child: ChildProcess, timeout: number): Promise<boolean> {
  if (childExited(child)) return true;
  const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
  if (childExited(child)) return true;
  return Promise.race([exited, delay(timeout, false)]);
}

async function closeApplication(
  application: ElectronApplication,
  userDataDirectory: string,
): Promise<void> {
  const child = application.process();
  const gracefulClose = application.close().catch(() => undefined);
  await Promise.race([gracefulClose, delay(electronCloseTimeout)]);
  if (!childExited(child)) {
    child.kill("SIGTERM");
    await waitForChildExit(child, electronCloseTimeout);
  }
  if (!childExited(child)) {
    child.kill("SIGKILL");
    await waitForChildExit(child, electronCloseTimeout);
  }
  await rm(userDataDirectory, {
    force: true,
    maxRetries: 3,
    recursive: true,
    retryDelay: 50,
  });
  if (!childExited(child)) {
    throw new Error("Renderer layout Electron process did not exit");
  }
}

async function closeRuntime(runtime: LayoutRuntime | undefined): Promise<void> {
  if (runtime !== undefined) {
    await closeApplication(runtime.application, runtime.userDataDirectory);
  }
}

async function launchRuntime(width: number, height: number): Promise<LayoutRuntime> {
  const userDataDirectory = await mkdtemp(join(tmpdir(), "onepix-renderer-layout-"));
  let application: ElectronApplication | undefined;
  try {
    application = await _electron.launch({
      args: [electronMain, origin, userDataDirectory, String(width), String(height)],
      chromiumSandbox: true,
      cwd: desktopRoot,
      executablePath: electronExecutable,
      timeout: electronLaunchTimeout,
    });
    const page = await application.firstWindow({ timeout: electronLaunchTimeout });
    await page.waitForLoadState("domcontentloaded");
    return { application, page, userDataDirectory };
  } catch (error) {
    if (application !== undefined) {
      await closeApplication(application, userDataDirectory);
    } else {
      await rm(userDataDirectory, { force: true, recursive: true });
    }
    throw error;
  }
}

beforeAll(async () => {
  const candidate = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  try {
    await candidate.listen();
    const address = candidate.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") {
      throw new Error("Renderer layout server has no TCP address");
    }
    origin = `http://127.0.0.1:${address.port}`;
    server = candidate;
  } catch (error) {
    await candidate.close();
    throw error;
  }
}, 30_000);

afterAll(async () => {
  await server?.close();
}, 30_000);

describe("onePix renderer Electron layout fixture", () => {
  it("fully tears down Electron and its isolated profile", async () => {
    const runtime = await launchRuntime(320, 844);
    const child = runtime.application.process();
    try {
      await closeRuntime(runtime);

      expect(childExited(child)).toBe(true);
      expect(runtime.page.isClosed()).toBe(true);
      expect(existsSync(runtime.userDataDirectory)).toBe(false);
    } finally {
      if (!childExited(child)) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.kill("SIGTERM");
        await Promise.race([
          exited,
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      await rm(runtime.userDataDirectory, { force: true, recursive: true });
    }
  }, 20_000);

  it.each(viewports)(
    "renders nonblank contained geometry at $width px",
    async ({ height, layout, width }) => {
      let runtime: LayoutRuntime | undefined;
      try {
        runtime = await launchRuntime(width, height);
        const { application, page } = runtime;
        await page.getByText("Utility ready").waitFor();
        await page.getByRole("combobox", { name: "Template" }).waitFor();
        await page.getByRole("button", { name: "Select files" }).click();
        await page.getByText(longPath).waitFor();
        await page.getByRole("button", { name: "Start task" }).click();
        await page.getByRole("heading", { name: "Task started" }).waitFor();
        await application.evaluate(({ BrowserWindow }, { action, channel }) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
            action,
            event_type: "progress",
            progress: 0.42,
          });
        }, { action: longAction, channel: taskEventChannel });
        await page.getByText(longAction, { exact: true }).waitFor();

        const security = await application.evaluate(() => {
          const preferences = Reflect.get(globalThis, "__onePixLayoutWebPreferences") as {
            contextIsolation: boolean;
            nodeIntegration: boolean;
            sandbox: boolean;
          };
          return {
            contextIsolation: preferences.contextIsolation,
            nodeIntegration: preferences.nodeIntegration,
            sandbox: preferences.sandbox,
          };
        });
        const runtimeIdentity = await application.evaluate(() => ({
          electronVersion: process.versions.electron,
          executablePath: process.execPath,
        }));
        const geometry = await page.evaluate(({ expectedLayout, viewportWidth }) => {
          type Box = { bottom: number; height: number; left: number; right: number; top: number; width: number };
          const box = (element: Element | null): Box | undefined => {
            if (element === null) return undefined;
            const rect = element.getBoundingClientRect();
            return {
              bottom: rect.bottom,
              height: rect.height,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              width: rect.width,
            };
          };
          const overlaps = (first: Box | undefined, second: Box | undefined): boolean =>
            first !== undefined &&
            second !== undefined &&
            Math.min(first.right, second.right) - Math.max(first.left, second.left) > 0.5 &&
            Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 0.5;
          const main = document.querySelector("main");
          const headerContent = document.querySelector(".header-content");
          const bandContents = [...document.querySelectorAll<HTMLElement>(".band-content")];
          const required = [
            main,
            headerContent,
            document.querySelector(".file-control"),
            document.querySelector(".task-card"),
            document.querySelector(".settings-grid"),
            document.querySelector(".task-progress"),
            document.querySelector(".template-controls"),
            document.querySelector(".preview-stage"),
            ...document.querySelectorAll("button, input, select"),
          ];
          const zeroGeometry = required
            .map((element) => ({ box: box(element), name: element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? "missing" }))
            .filter(({ box: value }) => value === undefined || value.width <= 0 || value.height <= 0)
            .map(({ name }) => name);
          const clipped = [main, headerContent, ...bandContents]
            .filter((element): element is HTMLElement => element instanceof HTMLElement)
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map((element) => element.className || element.tagName);
          const outOfViewport = bandContents
            .map((element) => ({ box: box(element), name: element.className }))
            .filter(({ box: value }) => value === undefined || value.left < -0.5 || value.right > viewportWidth + 0.5)
            .map(({ name }) => name);
          const taskItems = [...document.querySelectorAll(".task-grid > *")];
          const settingItems = [...document.querySelectorAll(".settings-grid > *")];
          const templateItems = [...document.querySelectorAll(".template-grid > *")];
          const taskHeaderItems = [...document.querySelectorAll(".task-card-header > *")];
          const overlapNames = [
            [document.querySelector(".brand"), document.querySelector(".app-nav"), "brand/navigation"],
            [taskItems[0] ?? null, taskItems[1] ?? null, "task columns"],
            [settingItems[0] ?? null, settingItems[1] ?? null, "setting fields"],
            [templateItems[0] ?? null, templateItems[1] ?? null, "template columns"],
            [taskHeaderItems[0] ?? null, taskHeaderItems[1] ?? null, "task status/control"],
          ]
            .filter(([first, second]) => overlaps(box(first as Element | null), box(second as Element | null)))
            .map(([, , name]) => name as string);
          const mainBox = box(main);
          const expectedContentWidth = Math.min(
            (mainBox?.width ?? 0) - (viewportWidth < 640 ? 32 : 40),
            1160,
          );
          const headerBox = box(headerContent);
          return {
            apiKeys: Object.keys(window.onePix).sort(),
            bodyWidth: document.body.clientWidth,
            bodyText: document.body.innerText,
            clipped,
            contentWidth: headerBox?.width ?? 0,
            documentWidth: document.documentElement.clientWidth,
            expectedContentWidth,
            hasProcess: Reflect.has(window, "process"),
            hasRequire: Reflect.has(window, "require"),
            layout: main?.getAttribute("data-layout"),
            main: mainBox,
            outOfViewport,
            overlapNames,
            zeroGeometry,
            widthMatchesViewport: document.documentElement.scrollWidth <= viewportWidth,
            expectedLayout,
          };
        }, { expectedLayout: layout, viewportWidth: width });

        expect(security).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });
        expect(runtimeIdentity.electronVersion).toBe(electronPackageVersion);
        expect(realpathSync(runtimeIdentity.executablePath)).toBe(electronExecutable);
        expect(geometry.apiKeys).toEqual([
          "dialog",
          "health",
          "settings",
          "task",
          "templates",
        ]);
        expect(geometry.hasProcess).toBe(false);
        expect(geometry.hasRequire).toBe(false);
        expect(geometry.layout).toBe(layout);
        expect(geometry.expectedLayout).toBe(layout);
        expect(geometry.documentWidth).toBe(width);
        expect(geometry.bodyWidth).toBeGreaterThan(0);
        expect(geometry.main?.width).toBe(geometry.bodyWidth);
        expect(geometry.main?.width).toBeLessThanOrEqual(width);
        expect(geometry.main?.height).toBeGreaterThan(400);
        expect(geometry.contentWidth).toBeCloseTo(geometry.expectedContentWidth, 0);
        expect(geometry.widthMatchesViewport).toBe(true);
        expect(geometry.zeroGeometry).toEqual([]);
        expect(geometry.clipped).toEqual([]);
        expect(geometry.outOfViewport).toEqual([]);
        expect(geometry.overlapNames).toEqual([]);
        expect(geometry.bodyText).toContain("onePix / 一素");
        expect(geometry.bodyText).toContain("Utility ready");
        expect(geometry.bodyText).toContain(longPath);
        expect(geometry.bodyText).toContain(longAction);
        expect(geometry.bodyText).toContain("Connection");
        const screenshot = await page.locator("main").screenshot();
        expect(screenshot.byteLength).toBeGreaterThan(5_000);
      } finally {
        await closeRuntime(runtime);
      }
    },
    30_000,
  );
});
