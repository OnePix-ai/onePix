import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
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
import { productIdentity } from "@onepix/contracts";
import { computeTemplateBundleDigest } from "@onepix/resources";

import { trustedAppUrl } from "../../apps/desktop/src/main/security-policy.js";
import { onePixElectronArgs } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutablePath = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const electronLaunchTimeout = 30_000;
const previewBundle = {
  displayName: "E2E preview",
  id: "onepix.320x180.static-e2e",
  version: "1.0.0",
} as const;

async function expectedDesktopIdentity(): Promise<{
  readonly name: "onePix";
  readonly version: string;
}> {
  const manifest: unknown = JSON.parse(
    await readFile(join(desktopRoot, "package.json"), "utf8"),
  );
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    !("name" in manifest) ||
    manifest.name !== `${productIdentity.npmScope}/desktop` ||
    !("version" in manifest) ||
    typeof manifest.version !== "string" ||
    manifest.version.length === 0
  ) {
    throw new TypeError("Desktop package identity is invalid");
  }
  return { name: productIdentity.name, version: manifest.version };
}

async function useEnglish(page: Page): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    name: /^(?:Settings|设置)$/u,
  }).click();
  const language = page.locator(".language-preference__control");
  await language.waitFor();
  await language.selectOption("en-US");
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe("en-US");
}

interface ElectronFixtures {
  electronApp: ElectronApplication;
  inputFilePath: string;
  page: Page;
  profilePath: string;
  resourcesPath: string | undefined;
  runtimeLog: string[];
  standardPipelineFixtureCapabilities: boolean;
}

interface MainDiagnosticsSnapshot {
  activeSenders: number;
  activeTaskSubscriptions: number;
  blockedNavigationUrls: string[];
  restoreFailures: number;
  trustedDocumentGeneration: number;
  webContentsId: number | undefined;
  windowId: number | undefined;
}

async function writePreviewBundle(resourcesPath: string): Promise<void> {
  const html = Buffer.from(
    "<!doctype html><html><body><main data-onepix-field=\"title\">Preview</main></body></html>",
  );
  const htmlDigest = createHash("sha256").update(html).digest("hex");
  const candidate = {
    agentMetadata: {
      compatibleInputs: [],
      summary: "Production preview E2E fixture",
      tags: ["fixture"],
      visualTraits: ["deterministic"],
    },
    assets: [],
    capabilities: { inputs: [], media: [] },
    canvas: { dpr: 1, height: 180, width: 320 },
    category: "static",
    digest: undefined,
    displayName: previewBundle.displayName,
    entry: "index.html",
    files: [
      {
        license: "Apache-2.0",
        mediaType: "text/html",
        path: "index.html",
        sha256: htmlDigest,
        size: html.byteLength,
      },
    ],
    fonts: [],
    hidden: false,
    id: previewBundle.id,
    parameters: {
      title: { default: "Production preview", type: "string" },
    },
    schemaVersion: 1,
    version: previewBundle.version,
  };
  const digest = await computeTemplateBundleDigest(candidate);
  const blobDirectory = join(
    resourcesPath,
    "templates",
    "blobs",
    "sha256",
    htmlDigest.slice(0, 2),
  );
  await mkdir(blobDirectory, { recursive: true });
  await writeFile(join(blobDirectory, htmlDigest), html);
  const manifestDirectory = join(
    resourcesPath,
    "templates",
    "builtin",
    previewBundle.id,
    previewBundle.version,
    digest,
  );
  await mkdir(manifestDirectory, { recursive: true });
  await writeFile(
    join(manifestDirectory, "manifest.json"),
    `${JSON.stringify({ ...candidate, digest })}\n`,
  );
}

const test = base.extend<ElectronFixtures>({
  inputFilePath: async ({}, use, testInfo) => {
    const inputFilePath = testInfo.outputPath("input.mp4");
    await mkdir(dirname(inputFilePath), { recursive: true });
    await writeFile(inputFilePath, "onepix e2e fixture");
    await use(inputFilePath);
  },
  profilePath: async ({}, use, testInfo) => {
    const profilePath = testInfo.outputPath("profile");
    await mkdir(profilePath, { recursive: true });
    await use(profilePath);
  },
  resourcesPath: async ({}, use) => {
    await use(undefined);
  },
  runtimeLog: async ({}, use) => {
    await use([]);
  },
  standardPipelineFixtureCapabilities: async ({}, use) => {
    await use(false);
  },
  electronApp: async ({
    profilePath,
    resourcesPath,
    runtimeLog,
    standardPipelineFixtureCapabilities,
  }, use) => {
    const electronApp = await electron.launch({
      args: onePixElectronArgs(profilePath, [
        "--force-color-profile=srgb",
        "--lang=en-US",
      ]),
      cwd: repositoryRoot,
      executablePath: electronExecutablePath,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ...(standardPipelineFixtureCapabilities
          ? { ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1" }
          : {}),
        ...(resourcesPath === undefined
          ? {}
          : { ONEPIX_E2E_RESOURCES_ROOT: resourcesPath }),
      },
    });
    const stderr = electronApp.process().stderr;
    const captureStderr = (value: Buffer): void => {
      runtimeLog.push(value.toString("utf8"));
    };
    stderr?.on("data", captureStderr);
    try {
      await use(electronApp);
    } finally {
      await electronApp.close().catch(() => undefined);
      stderr?.off("data", captureStderr);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow({
      timeout: electronLaunchTimeout,
    });
    await use(page);
  },
});

const previewTest = test.extend({
  resourcesPath: async ({}, use, testInfo) => {
    const resourcesPath = testInfo.outputPath("preview-resources");
    await mkdir(resourcesPath, { recursive: true });
    await cp(
      join(repositoryRoot, "resources", "workflows"),
      join(resourcesPath, "workflows"),
      { recursive: true },
    );
    await cp(
      join(repositoryRoot, "resources", "skills"),
      join(resourcesPath, "skills"),
      { recursive: true },
    );
    await cp(
      join(repositoryRoot, "resources", "compiled-skills"),
      join(resourcesPath, "compiled-skills"),
      { recursive: true },
    );
    await writePreviewBundle(resourcesPath);
    await use(resourcesPath);
  },
});

const failureTest = test.extend({
  standardPipelineFixtureCapabilities: async ({}, use) => {
    await use(true);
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

  expect(identity).toEqual(await expectedDesktopIdentity());
  await expect(page).toHaveTitle("onePix / 一素");
  expect(page.url()).toBe(trustedAppUrl);
  await expect(page.locator('main[data-onepix-workbench="ready"]')).toBeVisible();
  await useEnglish(page);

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
    apiKeys: [
      "agent",
      "app",
      "batch",
      "health",
      "history",
      "library",
      "project",
      "providers",
      "renderStyles",
      "resource",
      "searchConnectors",
      "settings",
      "storage",
      "task",
      "taskSession",
      "templates",
      "updates",
    ],
    electron: "undefined",
    ipcRenderer: "undefined",
    process: "undefined",
    require: "undefined",
  });
  const effectiveMetaPolicy = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute("content");
  expect(effectiveMetaPolicy).toBe(
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: onepix-media: onepix-project: onepix-resource:; media-src 'self' onepix-media: onepix-project:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'",
  );
  expect(effectiveMetaPolicy).not.toContain("'unsafe-inline'");
  const routedAppUrl = page.url();
  const frameIdentity = await electronApp.evaluate(
    ({ BrowserWindow, webFrameMain }, expectedUrl) => {
      const matchingWindows = BrowserWindow.getAllWindows().filter(
        (window) => window.webContents.getURL() === expectedUrl,
      );
      const frame = matchingWindows.length === 1
        ? matchingWindows[0]?.webContents.mainFrame
        : undefined;
      if (frame === undefined) {
        return { matchingWindows: matchingWindows.length, missing: true } as const;
      }
      const current = webFrameMain.fromFrameToken(frame.processId, frame.frameToken);
      return {
        currentMatches: current === frame,
        constructorName: current?.constructor.name,
        currentPrototypeMatches:
          current !== null && Object.getPrototypeOf(current) === Object.getPrototypeOf(frame),
        matchingWindows: matchingWindows.length,
        origin: frame.origin,
        topMatches: frame.top === frame,
        webFrameMainType: typeof webFrameMain,
        url: frame.url,
      } as const;
    },
    routedAppUrl,
  );
  expect(frameIdentity).toEqual({
    constructorName: "WebFrameMain",
    currentMatches: true,
    currentPrototypeMatches: true,
    matchingWindows: 1,
    origin: "onepix://app",
    topMatches: true,
    url: routedAppUrl,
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

async function mainDiagnostics(
  electronApp: ElectronApplication,
): Promise<MainDiagnosticsSnapshot> {
  return electronApp.evaluate(({ app }) => {
    const diagnostics = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.e2e.desktop-diagnostics.v1")];
    if (
      diagnostics === null ||
      typeof diagnostics !== "object" ||
      !("snapshot" in diagnostics) ||
      typeof diagnostics.snapshot !== "function"
    ) {
      throw new Error("Desktop diagnostics hook is unavailable");
    }
    return diagnostics.snapshot() as MainDiagnosticsSnapshot;
  });
}

async function filesContaining(
  root: string,
  needle: string,
  relative = "",
): Promise<string[]> {
  const matches: string[] = [];
  let entries: Dirent<string>[];
  try {
    entries = await readdir(join(root, relative), { withFileTypes: true });
  } catch {
    return matches;
  }
  for (const entry of entries) {
    const child = join(relative, entry.name);
    if (entry.isDirectory()) {
      matches.push(...await filesContaining(root, needle, child));
    } else if (entry.isFile()) {
      try {
        const bytes = await readFile(join(root, child));
        if (bytes.includes(Buffer.from(needle, "utf8"))) {
          matches.push(child);
        }
      } catch {
        // Files removed by Chromium during shutdown do not contain durable app state.
      }
    }
  }
  return matches;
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

previewTest("renders a production template through Main, Utility, and the preview protocol", async ({
  electronApp,
  page,
}) => {
  previewTest.setTimeout(120_000);
  await expectSecureLaunch(electronApp, page);
  await page.locator(".new-task-button").click();
  await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
  const template = page.locator("#tasks").getByRole("combobox", {
    exact: true,
    name: "Rendering style",
  });
  await expect(template).toBeVisible();
  await expect(
    template.getByRole("option", { name: previewBundle.displayName }),
  ).toBeAttached();

  await page.getByRole("button", { exact: true, name: "Rendering styles" }).click();
  await expect(page.getByRole("button", {
    exact: true,
    name: `Select ${previewBundle.displayName}`,
  })).toHaveAttribute("aria-pressed", "true");

  const previewRegion = page.getByRole("region", {
    exact: true,
    name: "Rendering style visual preview",
  });
  const image = previewRegion.getByAltText(previewBundle.displayName, {
    exact: true,
  });
  await expect(image).toHaveCount(1);
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element) => {
        const candidate = element as HTMLImageElement;
        return {
          complete: candidate.complete,
          height: candidate.naturalHeight,
          src: candidate.src,
          width: candidate.naturalWidth,
        };
      }),
    )
    .toEqual({
      complete: true,
      height: 180,
      src: expect.stringMatching(
        /^onepix-media:\/\/preview_[a-z0-9]{26}\/[a-f0-9]{64}\.png$/u,
      ),
      width: 320,
    });
  await expect(previewRegion.getByText("Rendering preview", { exact: true }))
    .toHaveCount(0);
  await expect(previewRegion.locator(".preview-stage"))
    .not.toHaveAttribute("aria-busy", "true");
});

test("closes the native main window without reporting cleanup failure", async ({
  electronApp,
  page,
  runtimeLog,
}) => {
  await expectSecureLaunch(electronApp, page);
  const closed = new Promise<number | null>((resolveClose) => {
    electronApp.process().once("close", (code) => resolveClose(code));
  });

  await electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) {
      throw new Error("Main window is unavailable");
    }
    window.close();
  });
  const exitCode = await closed;

  expect(exitCode).toBe(0);
  expect(runtimeLog.join("\n")).not.toContain(
    '"event":"desktop.window_cleanup_failed"',
  );
});

test("blocks hostile navigation and restores a later trusted document", async ({
  electronApp,
  page,
}) => {
  test.setTimeout(120_000);
  await expectSecureLaunch(electronApp, page);
  const initial = await mainDiagnostics(electronApp);
  expect(initial.windowId).toBeGreaterThan(0);
  expect(initial.webContentsId).toBeGreaterThan(0);

  for (const hostileUrl of [
    "https://fixture.invalid/navigation-probe",
    "onepix://app/not-the-entry.html",
    "onepix://app/index.html?debug=1",
  ]) {
    await page.evaluate(() => {
      const dispose = window.onePix.task.subscribe(
        "task_navigation_probe",
        () => undefined,
      );
      Object.defineProperty(window, "__onePixNavigationSubscription", {
        configurable: true,
        value: dispose,
      });
    });
    await expect.poll(async () =>
      (await mainDiagnostics(electronApp)).activeTaskSubscriptions,
    ).toBe(1);
    const before = await mainDiagnostics(electronApp);
    const priorObservations = before.blockedNavigationUrls.filter(
      (url) => url === hostileUrl,
    ).length;

    await page.evaluate((url) => {
      window.location.assign(url);
    }, hostileUrl);

    await expect.poll(async () => {
      const snapshot = await mainDiagnostics(electronApp);
      return {
        observed: snapshot.blockedNavigationUrls.filter(
          (url) => url === hostileUrl,
        ).length > priorObservations,
        trustedDocumentAdvanced:
          snapshot.trustedDocumentGeneration > before.trustedDocumentGeneration,
      };
    }).toEqual({ observed: true, trustedDocumentAdvanced: true });
    await expect.poll(async () =>
      (await mainDiagnostics(electronApp)).activeTaskSubscriptions,
    ).toBe(0);

    const restored = await mainDiagnostics(electronApp);
    expect(restored.windowId).toBe(initial.windowId);
    expect(restored.webContentsId).toBe(initial.webContentsId);
    expect(restored.restoreFailures).toBe(0);
    expect(page.url()).toBe(trustedAppUrl);
    await expect(page.locator('main[data-onepix-workbench="ready"]')).toBeVisible();
  }

  expect(page.isClosed()).toBe(false);
  expect(
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(1);
});

test("persists provider settings and encrypted credentials without echo", async ({
  electronApp,
  page,
  profilePath,
  runtimeLog,
}) => {
  test.setTimeout(120_000);
  await expectSecureLaunch(electronApp, page);
  const providerUrl = "https://persisted.onepix.invalid";
  const secret = "onepix-e2e-provider-secret-7f93c2";

  const directUpdate = await page.evaluate(
    async ({ providerUrl: url, secret: apiKey }) => {
      const profile = await window.onePix.providers.create({
        alias: "Persistent custom provider",
        template_id: "openai-compatible",
      });
      const credential = await window.onePix.providers.setCredential(
        profile.profile_id,
        { kind: "bearer", secret: apiKey },
      );
      const updated = await window.onePix.providers.update({
        enabled: true,
        endpoint: { origin: url },
        profile_id: profile.profile_id,
      });
      return {
        credential,
        profiles: await window.onePix.providers.list(),
        updated,
      };
    },
    { providerUrl, secret },
  );
  expect(directUpdate.credential).toMatchObject({ credential_configured: true });
  expect(directUpdate.updated).toMatchObject({
    credential_configured: true,
    enabled: true,
    endpoint: { origin: providerUrl },
  });
  expect(directUpdate.profiles).toEqual(expect.arrayContaining([
    expect.objectContaining({
      credential_configured: true,
      enabled: true,
      endpoint: expect.objectContaining({ origin: providerUrl }),
      profile_id: directUpdate.updated.profile_id,
    }),
  ]));
  expect(JSON.stringify(directUpdate)).not.toContain(secret);

  await page.evaluate(() => window.history.replaceState(null, "", "/index.html"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await expectSecureLaunch(electronApp, page);
  await page.getByRole("button", { name: /^Persistent custom provider/u }).click();
  await expect(page.getByLabel("Base URL")).toHaveValue(providerUrl);
  await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
  expect(await page.locator("body").textContent()).not.toContain(secret);
  const loaded = await page.evaluate(() => window.onePix.providers.list());
  expect(loaded).toEqual(expect.arrayContaining([
    expect.objectContaining({
      credential_configured: true,
      enabled: true,
      endpoint: expect.objectContaining({ origin: providerUrl }),
      profile_id: directUpdate.updated.profile_id,
    }),
  ]));
  expect(JSON.stringify(loaded)).not.toContain(secret);

  await electronApp.close();
  expect(runtimeLog.join("\n")).not.toContain(secret);
  expect(await filesContaining(profilePath, secret)).toEqual([]);

  const relaunchLog: string[] = [];
  const relaunched = await electron.launch({
    args: onePixElectronArgs(profilePath, [
      "--force-color-profile=srgb",
      "--lang=en-US",
    ]),
    cwd: repositoryRoot,
    executablePath: electronExecutablePath,
    env: {
      ...process.env,
      ONEPIX_E2E_TEST_MODE: "1",
    },
  });
  const stderr = relaunched.process().stderr;
  const captureStderr = (value: Buffer): void => {
    relaunchLog.push(value.toString("utf8"));
  };
  stderr?.on("data", captureStderr);
  try {
    const relaunchedPage = await relaunched.firstWindow({
      timeout: electronLaunchTimeout,
    });
    await expectSecureLaunch(relaunched, relaunchedPage);
    await expect.poll(() =>
      relaunchedPage.evaluate(async () => {
        const profile = (await window.onePix.providers.list())[0];
        return profile === undefined
          ? undefined
          : {
              credential_configured: profile.credential_configured,
              enabled: profile.enabled,
              origin: profile.endpoint.origin,
            };
      }),
    ).toEqual({
      credential_configured: true,
      enabled: true,
      origin: providerUrl,
    });
    expect(await relaunchedPage.locator("body").textContent()).not.toContain(secret);
  } finally {
    await relaunched.close().catch(() => undefined);
    stderr?.off("data", captureStderr);
  }
  expect(relaunchLog.join("\n")).not.toContain(secret);
  expect(await filesContaining(profilePath, secret)).toEqual([]);
});

failureTest("survives a Utility crash after a task failure", async ({
  electronApp,
  page,
}, testInfo) => {
  failureTest.setTimeout(120_000);
  await expectSecureLaunch(electronApp, page);
  await page.locator(".new-task-button").click();
  await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();

  await page.getByRole("textbox", { name: "Script" }).fill(
    "[onepix-fixture-fail-until-resume] Utility crash recovery",
  );
  await page.getByRole("button", { exact: true, name: "Create" }).click();
  await expect(page.locator(".task-status")).toHaveText("Failed");
  await expect(page.locator('.history-diagnostic[role="alert"]'))
    .toContainText("Text provider is temporarily unavailable");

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

  await expect(page.locator(".task-status")).toHaveText("Failed");
  await expect(page.locator('.history-diagnostic[role="alert"]'))
    .toContainText("Text provider is temporarily unavailable");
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
  await expect(page.locator('main[data-onepix-workbench="ready"]')).toBeVisible();
  await expectContainedWorkbench(page);
  const desktopScreenshot = await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("onepix-desktop-1280x800.png"),
  });
  expect(desktopScreenshot.byteLength).toBeGreaterThan(5_000);

  await page.setViewportSize({ height: 844, width: 390 });
  await expect(page.locator("main[data-onepix-workbench]")).toHaveAttribute(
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
