import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import { trustedAppUrl } from "../../apps/desktop/src/main/security-policy.js";

const require = createRequire(import.meta.url);
const electronExecutablePath = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");

interface ElectronFixtures {
  electronApp: ElectronApplication;
  inputFilePath: string;
  page: Page;
}

const test = base.extend<ElectronFixtures>({
  inputFilePath: async ({}, use, testInfo) => {
    const inputFilePath = testInfo.outputPath("input.mp4");
    await mkdir(dirname(inputFilePath), { recursive: true });
    await writeFile(inputFilePath, "onepix e2e fixture");
    await use(inputFilePath);
  },
  electronApp: async ({}, use, testInfo) => {
    const profilePath = testInfo.outputPath("profile");
    await mkdir(profilePath, { recursive: true });
    const electronApp = await electron.launch({
      args: [desktopRoot, `--user-data-dir=${profilePath}`],
      cwd: repositoryRoot,
      executablePath: electronExecutablePath,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
      },
    });
    try {
      await use(electronApp);
    } finally {
      await electronApp.close().catch(() => undefined);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow({ timeout: 10_000 });
    await use(page);
  },
});

async function expectSecureLaunch(
  electronApp: ElectronApplication,
  page: Page,
): Promise<void> {
  const identity = await electronApp.evaluate(({ app }) => ({
    name: app.getName(),
    version: app.getVersion(),
  }));

  expect(identity).toEqual({ name: "onePix", version: "0.1.0" });
  await expect(page).toHaveTitle("onePix / 一素");
  expect(page.url()).toBe(trustedAppUrl);
  await expect(page.getByRole("main", { name: "onePix workbench" })).toBeVisible();

  const sandbox = await page.evaluate(() => {
    const candidate = window as typeof window & Record<string, unknown>;
    return {
      apiKeys: Object.keys(window.onePix).sort(),
      electron: typeof candidate.electron,
      ipcRenderer: typeof candidate.ipcRenderer,
      process: typeof candidate.process,
      require: typeof candidate.require,
    };
  });
  expect(sandbox).toEqual({
    apiKeys: ["dialog", "health", "settings", "task"],
    electron: "undefined",
    ipcRenderer: "undefined",
    process: "undefined",
    require: "undefined",
  });
  const effectiveMetaPolicy = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute("content");
  expect(effectiveMetaPolicy).toBe(
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: onepix-media: onepix-resource:; media-src 'self' onepix-media:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'",
  );
  expect(effectiveMetaPolicy).not.toContain("'unsafe-inline'");
  const frameIdentity = await electronApp.evaluate(
    ({ BrowserWindow, webFrameMain }) => {
      const frame = BrowserWindow.getAllWindows()[0]?.webContents.mainFrame;
      if (frame === undefined) {
        return { missing: true } as const;
      }
      const current = webFrameMain.fromFrameToken(frame.processId, frame.frameToken);
      return {
        currentMatches: current === frame,
        constructorName: current?.constructor.name,
        currentPrototypeMatches:
          current !== null && Object.getPrototypeOf(current) === Object.getPrototypeOf(frame),
        origin: frame.origin,
        topMatches: frame.top === frame,
        webFrameMainType: typeof webFrameMain,
        url: frame.url,
      } as const;
    },
  );
  expect(frameIdentity).toEqual({
    constructorName: "WebFrameMain",
    currentMatches: true,
    currentPrototypeMatches: true,
    origin: "onepix://app",
    topMatches: true,
    url: trustedAppUrl,
    webFrameMainType: "object",
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        try {
          await window.onePix.health.get();
          return { ok: true } as const;
        } catch (error) {
          const candidate = error as { code?: unknown; message?: unknown };
          return {
            code: typeof candidate.code === "string" ? candidate.code : "unknown",
            message:
              typeof candidate.message === "string" ? candidate.message : "unknown",
            ok: false,
          } as const;
        }
      }),
    )
    .toEqual({ ok: true });
  await expect(
    page.evaluate(async () => {
      try {
        await fetch("https://fixture.invalid/csp-probe");
        return false;
      } catch {
        return true;
      }
    }),
  ).resolves.toBe(true);
}

async function currentWindowId(
  electronApp: ElectronApplication,
): Promise<number | undefined> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const [mainWindow] = BrowserWindow.getAllWindows();
    return mainWindow?.id;
  });
}

async function expectContainedWorkbench(page: Page): Promise<void> {
  const geometry = await page.evaluate(() => {
    const box = (selector: string): DOMRect | undefined =>
      document.querySelector(selector)?.getBoundingClientRect();
    const overlaps = (first: DOMRect | undefined, second: DOMRect | undefined): boolean =>
      first !== undefined &&
      second !== undefined &&
      Math.min(first.right, second.right) - Math.max(first.left, second.left) > 0.5 &&
      Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 0.5;
    const content = [
      ...document.querySelectorAll<HTMLElement>(".header-content, .band-content"),
    ];
    const main = box('main[aria-label="onePix workbench"]');
    return {
      mainHeight: main?.height ?? 0,
      mainWidth: main?.width ?? 0,
      outOfViewport: content.filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left < -0.5 || rect.right > window.innerWidth + 0.5;
      }).length,
      overlap: [
        [box(".brand"), box(".app-nav")],
        [box(".task-grid > :first-child"), box(".task-grid > :last-child")],
        [box(".settings-grid > :first-child"), box(".settings-grid > :last-child")],
      ].some(([first, second]) => overlaps(first, second)),
      scrollWidth: document.documentElement.scrollWidth,
      textLength: document.body.innerText.trim().length,
      viewportWidth: window.innerWidth,
    };
  });

  expect(geometry.mainHeight).toBeGreaterThan(0);
  expect(geometry.mainWidth).toBeGreaterThan(0);
  expect(geometry.outOfViewport).toBe(0);
  expect(geometry.overlap).toBe(false);
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  expect(geometry.textLength).toBeGreaterThan(50);
}

test("blocks external main-frame navigation", async ({ electronApp, page }) => {
  await expectSecureLaunch(electronApp, page);
  const windowId = await currentWindowId(electronApp);
  expect(windowId).toBeGreaterThan(0);

  await page.evaluate(() => {
    window.location.assign("https://fixture.invalid/navigation-probe");
  });
  await expect.poll(() => page.url()).toBe(trustedAppUrl);
  await expect(page.getByRole("main", { name: "onePix workbench" })).toBeVisible();
  expect(page.isClosed()).toBe(false);
  expect(
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);
  expect(await currentWindowId(electronApp)).toBe(windowId);
});

test("survives a Utility crash in the same main window", async ({
  electronApp,
  inputFilePath,
  page,
}, testInfo) => {
  await expectSecureLaunch(electronApp, page);

  await electronApp.evaluate(({ dialog }, selectedPath) => {
    Object.defineProperty(dialog, "showOpenDialog", {
      configurable: true,
      value: async () => ({ canceled: false, filePaths: [selectedPath] }),
    });
  }, inputFilePath);
  await page.getByRole("button", { name: "Select files" }).click();
  await expect(page.getByText(inputFilePath)).toBeVisible();
  await page.getByRole("button", { name: "Start task" }).click();
  await expect(page.locator(".task-status")).toHaveText("running");

  const windowId = await currentWindowId(electronApp);
  expect(windowId).toBeGreaterThan(0);

  await electronApp.evaluate(({ app }) => {
    const crash = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.e2e.crash-utility.v1")];
    if (typeof crash !== "function") {
      throw new Error("Utility crash hook is unavailable");
    }
    crash();
  });

  await expect(page.locator(".task-status")).toHaveText("interrupted");
  await expect(page.getByRole("heading", { name: "Utility restarting" })).toBeVisible();
  expect(page.isClosed()).toBe(false);
  expect(
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);
  expect(await currentWindowId(electronApp)).toBe(windowId);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        try {
          await window.onePix.health.get();
          return true;
        } catch {
          return false;
        }
      }),
    )
    .toBe(true);

  await page.setViewportSize({ height: 800, width: 1280 });
  await expect(page.getByRole("main", { name: "onePix workbench" })).toBeVisible();
  await expectContainedWorkbench(page);
  const desktopScreenshot = await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("onepix-desktop-1280x800.png"),
  });
  expect(desktopScreenshot.byteLength).toBeGreaterThan(5_000);

  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.getByRole("main", { name: "onePix workbench" })).toHaveAttribute(
    "data-layout",
    "compact",
  );
  await expectContainedWorkbench(page);
  const mobileScreenshot = await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("onepix-mobile-390x844.png"),
  });
  expect(mobileScreenshot.byteLength).toBeGreaterThan(5_000);
});
