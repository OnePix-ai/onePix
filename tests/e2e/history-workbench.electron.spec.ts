import { chmod, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
import { onePixElectronArgs } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const legacyFixture = join(
  repositoryRoot,
  "tests",
  "fixtures",
  "compatibility",
  "history",
  "v1",
);
const LEGACY_TASK_ID = "20250102_030405_abcd";

interface HistoryDiagnostics {
  readonly historyDeleteConfirmations: number;
  readonly historyExportSelections: number;
  readonly historyImportSelections: number;
  readonly historyVideoSaveSelections: number;
  readonly utilityReady: boolean;
  readonly windowId: number | undefined;
}

async function diagnostics(
  electronApp: ElectronApplication,
): Promise<HistoryDiagnostics> {
  return electronApp.evaluate(({ app }) => {
    const hook = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.e2e.desktop-diagnostics.v1")];
    if (
      hook === null ||
      typeof hook !== "object" ||
      !("snapshot" in hook) ||
      typeof hook.snapshot !== "function"
    ) {
      throw new Error("Desktop diagnostics hook is unavailable");
    }
    return hook.snapshot() as HistoryDiagnostics;
  });
}

async function prepareLegacySource(sourceRoot: string): Promise<void> {
  await cp(legacyFixture, sourceRoot, { recursive: true });
  await mkdir(join(sourceRoot, "frames"));
  await cp(
    join(repositoryRoot, "tests", "fixtures", "media", "input.mp4"),
    join(sourceRoot, "final.mp4"),
  );
  await writeFile(
    join(sourceRoot, "frames", "01_composed.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await makeReadOnly(sourceRoot);
}

async function makeReadOnly(root: string): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await makeReadOnly(path);
      await chmod(path, 0o555);
    } else {
      await chmod(path, 0o444);
    }
  }
  await chmod(root, 0o555);
}

async function makeWritable(root: string): Promise<void> {
  await chmod(root, 0o755).catch(() => undefined);
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else await chmod(path, 0o644).catch(() => undefined);
  }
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

test("runs the production History Workbench offline without leaking native paths", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profilePath = testInfo.outputPath("profile");
  const sourceRoot = testInfo.outputPath("legacy-source");
  const exportRoot = testInfo.outputPath("exports");
  const saveRoot = testInfo.outputPath("saved-videos");
  await rm(profilePath, { force: true, recursive: true });
  await rm(sourceRoot, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  await mkdir(exportRoot, { recursive: true });
  await mkdir(saveRoot, { recursive: true });
  await prepareLegacySource(sourceRoot);
  const finalBytes = await readFile(join(sourceRoot, "final.mp4"));
  let electronApp: ElectronApplication | undefined;

  try {
    electronApp = await _electron.launch({
      args: onePixElectronArgs(profilePath, [
        "--force-color-profile=srgb",
      ]),
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        ONEPIX_HISTORY_STORAGE_EXPORT_ROOT: exportRoot,
        ONEPIX_HISTORY_STORAGE_FIXTURES: "1",
        ONEPIX_HISTORY_STORAGE_IMPORT_ROOT: sourceRoot,
        ONEPIX_HISTORY_WORKBENCH_FIXTURES: "1",
        ONEPIX_HISTORY_WORKBENCH_VIDEO_SAVE_ROOT: saveRoot,
      },
      timeout: 20_000,
    });
    const page = await electronApp.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(async () => (await diagnostics(electronApp!)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await useEnglish(page);
    const initial = await diagnostics(electronApp);

    await page.getByRole("button", { name: "Open Other history" }).click();
    await expect(page.getByText("No history yet")).toBeVisible();
    await page.getByRole("button", { name: "Import legacy history" }).first().click();
    await expect(page.getByText(/1 imported/iu)).toBeVisible();
    await expect(page.getByText("1 tasks")).toBeVisible();

    const importNotice = await page.locator(".history-notice").textContent();
    await page.getByRole("button", { name: "Import legacy history" }).click();
    await expect(page.locator(".history-notice")).toHaveText(importNotice ?? "");

    await page.getByLabel("Search history").fill("missing task");
    await expect(page.getByText("No matching history")).toBeVisible();
    await expect(page.getByText("0 tasks")).toBeVisible();
    await page.getByLabel("Search history").fill("Legacy");
    await page.getByRole("button", { name: "Open Legacy fixture" }).click();
    const finalVideo = page.locator('video[aria-label="Final video"]');
    await expect(finalVideo).toBeVisible();
    await expect.poll(async () => finalVideo.evaluate(
      (video) => (video as HTMLVideoElement).readyState,
    )).toBeGreaterThanOrEqual(1);

    await page.getByRole("button", { name: "Save final video" }).click();
    await expect(page.getByText(`Saved ${LEGACY_TASK_ID}.mp4`)).toBeVisible();
    await page.getByRole("button", { name: "Save final video" }).click();
    await page.getByRole("button", { name: "Save final video" }).click();
    expect(await readFile(join(saveRoot, `${LEGACY_TASK_ID}.mp4`))).toEqual(finalBytes);

    await page.getByRole("button", { name: "Export archive" }).click();
    await expect(page.getByText(`Exported ${LEGACY_TASK_ID}-1.zip`)).toBeVisible();
    await page.getByRole("button", { name: "Export archive" }).click();
    await expect(page.getByText(`Exported ${LEGACY_TASK_ID}-2.zip`)).toBeVisible();
    await page.getByRole("button", { name: "Export archive" }).click();
    expect((await readFile(join(exportRoot, `${LEGACY_TASK_ID}-1.zip`))).byteLength)
      .toBeGreaterThan(0);
    expect((await readFile(join(exportRoot, `${LEGACY_TASK_ID}-2.zip`))).byteLength)
      .toBeGreaterThan(0);

    await page.getByRole("button", { name: "Delete task" }).click();
    await expect(page.getByText("No matching history")).toBeVisible();
    await expect(page.getByText("Deleted Legacy fixture")).toBeVisible();

    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain(profilePath);
    expect(bodyText).not.toContain(sourceRoot);
    expect(bodyText).not.toContain(exportRoot);
    expect(bodyText).not.toContain(saveRoot);
    expect(bodyText).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/iu);
    expect(await electronApp.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);
    expect(await diagnostics(electronApp)).toMatchObject({
      historyDeleteConfirmations: 1,
      historyExportSelections: 3,
      historyImportSelections: 2,
      historyVideoSaveSelections: 3,
      windowId: initial.windowId,
    });
  } finally {
    await electronApp?.close().catch(() => undefined);
    await makeWritable(sourceRoot);
  }
});
