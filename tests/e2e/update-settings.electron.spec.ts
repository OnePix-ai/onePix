import { mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import react from "@vitejs/plugin-react";
import { createServer, type ViteDevServer } from "vite";

import { bundleElectronFixture } from "../support/electron-fixture-launch.js";
import {
  startUpdateFixtureServer,
  type UpdateFixtureServer,
} from "../support/update-fixture-server.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const electronMain = join(
  desktopRoot,
  "test",
  "fixtures",
  "renderer-layout-electron-main.cjs",
);
const fixtureManifestPath = join(
  repositoryRoot,
  "tests",
  "fixtures",
  "update",
  "fixture-manifest.json",
);
const updateRuntimeEntry = join(
  repositoryRoot,
  "tests",
  "support",
  "update-fixture-electron-runtime.ts",
);

interface UpdateDiagnostics {
  readonly active: boolean;
  readonly active_requests: number;
  readonly disposed: boolean;
  readonly errors: readonly unknown[];
  readonly install_requests: number;
  readonly partial_bytes: number;
  readonly status: unknown;
}

let origin: string;
let rendererServer: ViteDevServer | undefined;

test.beforeAll(async () => {
  const candidate = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await candidate.listen();
  const address = candidate.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string") {
    await candidate.close();
    throw new Error("Update settings E2E server has no TCP address");
  }
  origin = `http://127.0.0.1:${String(address.port)}`;
  rendererServer = candidate;
});

test.afterAll(async () => {
  await rendererServer?.close();
});

async function launch(
  profilePath: string,
  downloadPath: string,
  runtimePath: string,
  server: UpdateFixtureServer,
): Promise<{ app: ElectronApplication; page: Page }> {
  await mkdir(profilePath, { recursive: true });
  await mkdir(downloadPath, { recursive: true });
  const app = await _electron.launch({
    args: [electronMain, origin, profilePath, "980", "760"],
    chromiumSandbox: true,
    cwd: desktopRoot,
    env: {
      ...process.env,
      ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_CERTIFICATE: server.certificatePath,
      ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_DOWNLOAD_ROOT: downloadPath,
      ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_ORIGIN: server.origin,
      ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_RUNTIME: runtimePath,
    },
    executablePath: electronExecutable,
    timeout: 20_000,
  });
  const page = await app.firstWindow({ timeout: 20_000 });
  await page.waitForLoadState("domcontentloaded");
  return { app, page };
}

async function updateDiagnostics(
  application: ElectronApplication,
): Promise<UpdateDiagnostics> {
  return application.evaluate(({ app }) => {
    const hook = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.test.update-fixture.v1")];
    if (
      hook === null ||
      typeof hook !== "object" ||
      !("snapshot" in hook) ||
      typeof hook.snapshot !== "function"
    ) {
      throw new Error("Update fixture diagnostics are unavailable");
    }
    return hook.snapshot();
  });
}

async function setWorkflowActive(
  application: ElectronApplication,
  active: boolean,
): Promise<void> {
  await application.evaluate(({ app }, next) => {
    const hook = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.test.update-fixture.v1")];
    if (
      hook === null ||
      typeof hook !== "object" ||
      !("setActive" in hook) ||
      typeof hook.setActive !== "function"
    ) {
      throw new Error("Update fixture control is unavailable");
    }
    hook.setActive(next);
  }, active);
}

async function disposeUpdateFixture(
  application: ElectronApplication,
): Promise<void> {
  await application.evaluate(async ({ app }) => {
    const hook = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.test.update-fixture.v1")];
    if (
      hook !== null &&
      typeof hook === "object" &&
      "dispose" in hook &&
      typeof hook.dispose === "function"
    ) {
      await hook.dispose();
    }
  });
}

test("keeps interrupted updates inside one safe localized settings flow", async ({}, testInfo) => {
  let application: ElectronApplication | undefined;
  let server: UpdateFixtureServer | undefined;
  const downloadPath = testInfo.outputPath("update-downloads");
  const profilePath = testInfo.outputPath("update-profile");
  try {
    server = await startUpdateFixtureServer({ manifestPath: fixtureManifestPath });
    server.setScenario("disconnected");
    const runtimePath = await bundleElectronFixture({
      entryPath: updateRuntimeEntry,
      outputPath: testInfo.outputPath("update-fixture-runtime.cjs"),
    });
    const runtime = await launch(profilePath, downloadPath, runtimePath, server);
    application = runtime.app;
    const { page } = runtime;
    await expect(page.getByText("Utility ready")).toBeVisible();
    await page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    await page.getByRole("button", { name: "Open Utility" }).click();
    const about = page.getByRole("region", { name: "About onePix" });
    await expect(about).toBeVisible();
    await expect(about.locator("[data-update-status]")).toBeVisible();
    const update = page.locator("[data-update-status]");
    await update.scrollIntoViewIfNeeded();
    await expect(update.getByRole("button", { name: "Check for updates" }))
      .toBeVisible();

    await update.getByRole("button", { name: "Check for updates" }).click();
    await expect.poll(
      async () => (await updateDiagnostics(application!)).status,
      { message: "Main update check must reach the available state" },
    ).toEqual({
      current_version: "0.1.0",
      schema_version: 1,
      state: "available",
      version: "0.2.0",
    });
    await expect(update.getByText("Version 0.2.0 is available.")).toBeVisible();
    await update.getByRole("button", { name: "Download update" }).click();
    await expect(update.getByText("A network error interrupted the update."))
      .toBeVisible();
    await expect(update.getByText("Current version 0.1.0")).toBeVisible();
    await expect(update.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(await readdir(downloadPath)).toEqual([]);

    server.setScenario("complete");
    await update.getByRole("button", { name: "Retry" }).click();
    await expect(update.getByText("Version 0.2.0 is available.")).toBeVisible();
    await update.getByRole("button", { name: "Download update" }).click();
    await expect(update.getByText("Version 0.2.0 is ready to install."))
      .toBeVisible();
    expect(await readdir(downloadPath)).toHaveLength(1);

    await setWorkflowActive(application, true);
    await update.getByRole("button", { name: "Restart and install" }).click();
    await expect(update.getByText(
      "Installation will wait until active tasks finish.",
    )).toBeVisible();
    await page.getByRole("combobox", { name: "Interface language" })
      .selectOption("zh-CN");
    await expect(update.getByRole("heading", { name: "更新" })).toBeVisible();
    await expect(update.getByText("将在进行中的任务结束后安装。")).toBeVisible();

    await setWorkflowActive(application, false);
    await update.getByRole("button", { name: "重启并安装" }).click();
    await expect.poll(async () => (await updateDiagnostics(application!)).install_requests)
      .toBe(1);
    expect(await updateDiagnostics(application)).toMatchObject({
      active: false,
      active_requests: 0,
      disposed: false,
      errors: [expect.objectContaining({ code: "NETWORK", operation: "download" })],
      install_requests: 1,
      partial_bytes: 0,
    });

    const rendererSnapshot = await page.evaluate(() => JSON.stringify({
      html: document.documentElement.outerHTML,
      text: document.body.innerText,
    }));
    for (const privateValue of [
      server.origin,
      server.certificatePath,
      server.privateKeyPath,
      downloadPath,
      "ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE",
    ]) {
      expect(rendererSnapshot).not.toContain(privateValue);
    }
    expect(server.requests().every(({ host }) =>
      host.startsWith("127.0.0.1:")
    )).toBe(true);
  } finally {
    const cleanupErrors: unknown[] = [];
    if (application !== undefined) {
      try {
        await disposeUpdateFixture(application);
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        await application.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    try {
      await server?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await rm(downloadPath, { force: true, recursive: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, "Update fixture cleanup failed");
    }
  }
});
