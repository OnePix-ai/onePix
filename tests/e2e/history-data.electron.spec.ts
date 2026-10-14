import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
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
import { seedCurrentHistoryFixture } from "../support/current-history-fixture.js";
import { onePixElectronArgs, waitForInitializedTask, observeElectronProcess } from "./support/onepix-electron-launch.js";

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
const RECOVERED_TASK_ID = "task_history_recovered";

interface HistoryDiagnostics {
  readonly historyDeleteConfirmations: number;
  readonly historyExportSelections: number;
  readonly historyFixtureCapabilities: boolean;
  readonly historyVideoSaveFixtureCapabilities: boolean;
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

async function crashUtility(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ app }) => {
    const crash = (
      app as typeof app & Record<symbol, unknown>
    )[Symbol.for("onepix.e2e.crash-utility.v1")];
    if (typeof crash !== "function" || crash() !== true) {
      throw new Error("Utility crash hook is unavailable");
    }
  });
}

async function digestTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  await digestEntry(root, ".", hash);
  return hash.digest("hex");
}

async function digestEntry(
  root: string,
  relative: string,
  hash: ReturnType<typeof createHash>,
): Promise<void> {
  const path = relative === "." ? root : join(root, relative);
  const metadata = await lstat(path);
  hash.update(`${relative}:${metadata.mode & 0o7777}:${metadata.size}:`);
  if (metadata.isFile()) {
    hash.update(await readFile(path));
    return;
  }
  const entries = await readdir(path);
  entries.sort();
  for (const entry of entries) {
    await digestEntry(root, relative === "." ? entry : join(relative, entry), hash);
  }
}

async function makeReadOnly(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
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
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else await chmod(path, 0o644).catch(() => undefined);
  }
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

async function prepareRetainedInterruptedTask(profilePath: string): Promise<void> {
  const taskRoot = join(
    profilePath,
    "home",
    ".onepix",
    "runtime-v1",
    "data",
    "tasks",
    RECOVERED_TASK_ID,
  );
  await mkdir(taskRoot, { recursive: true });
  await writeFile(join(taskRoot, "run.json"), `${JSON.stringify({
    created_at: "2026-08-04T01:00:00.000Z",
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    // An explicit retained interrupted record; startup does not invent worker-loss evidence.
    status: "interrupted",
    task_id: RECOVERED_TASK_ID,
    updated_at: "2026-08-04T01:00:01.000Z",
  }, null, 2)}\n`);
}

async function protocolRange(
  electronApp: ElectronApplication,
  url: string,
): Promise<{ readonly body: number[]; readonly contentRange: string | null; readonly status: number }> {
  return electronApp.evaluate(async ({ session }, input) => {
    const response = await session.defaultSession.fetch(input, {
      headers: { Range: "bytes=0-3" },
    });
    return {
      body: [...new Uint8Array(await response.arrayBuffer())],
      contentRange: response.headers.get("content-range"),
      status: response.status,
    };
  }, url);
}

async function listHistory(page: Page, overrides: Record<string, unknown> = {}) {
  return page.evaluate((queryOverrides) => window.onePix.history.list({
    page: 1,
    page_size: 20,
    schema_version: 1,
    sort: "created_desc",
    ...queryOverrides,
  }), overrides);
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

test("runs the offline history data plane through the trusted Preload API", async ({}, testInfo) => {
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
  await prepareRetainedInterruptedTask(profilePath);
  await seedCurrentHistoryFixture(join(profilePath, "home", ".onepix", "runtime-v1", "data", "tasks"), sourceRoot);
  const finalBytes = await readFile(join(sourceRoot, "final.mp4"));
  const finalPrefix = [...finalBytes.subarray(0, 4)];
  const sourceBefore = await digestTree(sourceRoot);
  let electronApp: ElectronApplication | undefined;
  let flushObservation = async () => {};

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
        ONEPIX_HISTORY_WORKBENCH_FIXTURES: "1",
        ONEPIX_HISTORY_WORKBENCH_VIDEO_SAVE_ROOT: saveRoot,
      },
      timeout: 20_000,
    });
    flushObservation = observeElectronProcess(electronApp, profilePath);
    const page = await electronApp.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(async () => (await diagnostics(electronApp!)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await useEnglish(page);
    const initial = await diagnostics(electronApp);
    expect(initial.historyFixtureCapabilities).toBe(true);
    expect(initial.historyVideoSaveFixtureCapabilities).toBe(true);


    const pageOne = await listHistory(page, { page_size: 1, sort: "created_asc" });
    expect(pageOne).toMatchObject({ page: 1, page_size: 1, total: 2, total_pages: 2 });
    expect(pageOne.items).toHaveLength(1);
    const pageTwo = await listHistory(page, {
      page: 2,
      page_size: 1,
      sort: "created_asc",
    });
    expect(pageTwo.items).toHaveLength(1);
    expect(new Set([...pageOne.items, ...pageTwo.items].map(({ task_id }) => task_id)))
      .toEqual(new Set([LEGACY_TASK_ID, RECOVERED_TASK_ID]));
    await expect(listHistory(page, { pipeline_id: "standard" }))
      .resolves.toMatchObject({ total: 2 });
    await expect(listHistory(page, { pipeline_id: "standard", status: "completed" }))
      .resolves.toMatchObject({ total: 1 });
    await expect(listHistory(page, { search: "Current fixture" }))
      .resolves.toMatchObject({ total: 1 });
    await expect(listHistory(page, { status: "interrupted" }))
      .resolves.toMatchObject({ total: 1 });

    const detail = await page.evaluate(
      (taskId) => window.onePix.history.get(taskId),
      LEGACY_TASK_ID,
    );
    expect(detail).toMatchObject({
      delete_eligible: true,
      export_eligible: true,
      summary: {
        pipeline_id: "standard",
        status: "completed",
        task_id: LEGACY_TASK_ID,
        title: "Current fixture",
      },
    });
    expect(detail.final_media).toBeDefined();
    const frameMedia = detail.frames.find(({ media }) => media !== undefined)?.media;
    expect(frameMedia).toBeDefined();
    expect(await protocolRange(electronApp, detail.final_media!.url)).toMatchObject({
      body: finalPrefix,
      contentRange: `bytes 0-3/${String(detail.final_media!.size)}`,
      status: 206,
    });
    expect(await protocolRange(electronApp, frameMedia!.url)).toMatchObject({
      status: 206,
    });

    const savedVideo = await page.evaluate(
      (taskId) => window.onePix.history.saveVideo(taskId),
      LEGACY_TASK_ID,
    );
    expect(savedVideo).toEqual({
      display_name: `${LEGACY_TASK_ID}.mp4`,
      schema_version: 1,
      status: "saved",
    });
    const savedVideoPath = join(saveRoot, `${LEGACY_TASK_ID}.mp4`);
    expect(await readFile(savedVideoPath)).toEqual(finalBytes);
    await writeFile(savedVideoPath, "stale video bytes");
    await expect(page.evaluate(
      (taskId) => window.onePix.history.saveVideo(taskId),
      LEGACY_TASK_ID,
    )).resolves.toEqual(savedVideo);
    expect(await readFile(savedVideoPath)).toEqual(finalBytes);
    const cancelledVideoSave = await page.evaluate(
      (taskId) => window.onePix.history.saveVideo(taskId),
      LEGACY_TASK_ID,
    );
    expect(cancelledVideoSave).toEqual({ schema_version: 1, status: "cancelled" });

    expect(await page.evaluate(
      (taskId) => window.onePix.history.exportTask(taskId),
      LEGACY_TASK_ID,
    )).toMatchObject({ status: "exported" });
    expect(await page.evaluate(
      (taskId) => window.onePix.history.exportTask(taskId),
      LEGACY_TASK_ID,
    )).toMatchObject({ status: "exported" });
    expect(await readFile(join(exportRoot, `${LEGACY_TASK_ID}-1.zip`)))
      .toEqual(await readFile(join(exportRoot, `${LEGACY_TASK_ID}-2.zip`)));
    expect(await page.evaluate(
      (taskId) => window.onePix.history.exportTask(taskId),
      LEGACY_TASK_ID,
    )).toEqual({ schema_version: 1, status: "cancelled" });

    await page.locator(".new-task-button").click();
    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-delay-once] Keep this history task active.",
    );
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(electronApp, profilePath, 1);
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect.poll(async () => {
      const snapshot = await electronApp!.evaluate(({ app }) => {
        const hook = (
          app as typeof app & Record<symbol, unknown>
        )[Symbol.for("onepix.e2e.desktop-diagnostics.v1")] as {
          snapshot(): { taskStarts: readonly { taskId: string }[] };
        };
        return hook.snapshot().taskStarts;
      });
      return snapshot.at(-1)?.taskId;
    }).toMatch(/^task_/u);
    const activeTaskId = await electronApp.evaluate(({ app }) => {
      const hook = (
        app as typeof app & Record<symbol, unknown>
      )[Symbol.for("onepix.e2e.desktop-diagnostics.v1")] as {
        snapshot(): { taskStarts: readonly { taskId: string }[] };
      };
      const taskId = hook.snapshot().taskStarts.at(-1)?.taskId;
      if (taskId === undefined) throw new Error("Active task id is unavailable");
      return taskId;
    });
    const activeRunPath = join(
      profilePath,
      "home",
      ".onepix",
      "runtime-v1",
      "data",
      "tasks",
      activeTaskId,
      "run.json",
    );
    await expect.poll(async () => {
      try {
        return (JSON.parse(await readFile(activeRunPath, "utf8")) as {
          readonly status?: unknown;
        }).status;
      } catch {
        return "missing";
      }
    }, { timeout: 10_000 }).toBe("running");
    expect(JSON.parse(await readFile(activeRunPath, "utf8")))
      .toMatchObject({ status: "running", task_id: activeTaskId });
    const activeDeletion = await page.evaluate(async (taskId) => {
      try {
        await window.onePix.history.deleteTask(taskId);
        return { ok: true } as const;
      } catch (error) {
        const candidate = error as { code?: unknown; message?: unknown };
        return {
          code: typeof candidate.code === "string" ? candidate.code : "unknown",
          message: typeof candidate.message === "string" ? candidate.message : "unknown",
          ok: false,
        } as const;
      }
    }, activeTaskId);
    expect(activeDeletion).toMatchObject({ ok: false });
    expect(activeDeletion.message).not.toMatch(
      /\/(?:Users|private|tmp)\/|credential|provider-secret/iu,
    );

    const pendingStarted = await page.evaluate(() => {
      const holder = window as typeof window & {
        __onePixHistoryPending?: Promise<string>;
      };
      holder.__onePixHistoryPending = window.onePix.history.list({
        page: 1,
        page_size: 20,
        schema_version: 1,
        sort: "created_desc",
      }).then(() => "fulfilled", () => "rejected");
      return true;
    });
    expect(pendingStarted).toBe(true);
    await crashUtility(electronApp);
    await expect(page.evaluate(async () => {
      const holder = window as typeof window & {
        __onePixHistoryPending?: Promise<string>;
      };
      return Promise.race([
        holder.__onePixHistoryPending,
        new Promise<string>((resolveTimeout) =>
          window.setTimeout(() => resolveTimeout("timeout"), 10_000)
        ),
      ]);
    })).resolves.not.toBe("timeout");
    await expect.poll(async () => (await diagnostics(electronApp!)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await expect(listHistory(page)).resolves.toMatchObject({ total: 3 });

    expect(await page.evaluate(
      (taskId) => window.onePix.history.deleteTask(taskId),
      LEGACY_TASK_ID,
    )).toEqual({
      schema_version: 1,
      status: "deleted",
      task_id: LEGACY_TASK_ID,
    });
    expect(await protocolRange(electronApp, detail.final_media!.url)).toMatchObject({
      body: [],
      contentRange: null,
      status: 404,
    });
    await expect(listHistory(page)).resolves.toMatchObject({ total: 2 });

    const rendererValues = JSON.stringify({
      cancelledVideoSave,
      detail,
      pageOne,
      pageTwo,
      savedVideo,
    });
    expect(rendererValues).not.toContain(profilePath);
    expect(rendererValues).not.toContain(sourceRoot);
    expect(rendererValues).not.toContain(exportRoot);
    expect(rendererValues).not.toContain(saveRoot);
    expect(rendererValues).not.toMatch(/\/(?:Users|private|tmp)\//u);
    expect(await electronApp.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);
    const finalDiagnostics = await diagnostics(electronApp);
    expect(finalDiagnostics).toMatchObject({
      historyDeleteConfirmations: 1,
      historyExportSelections: 3,
      historyFixtureCapabilities: true,
      historyVideoSaveFixtureCapabilities: true,
      historyVideoSaveSelections: 3,
      windowId: initial.windowId,
    });
    expect(await digestTree(sourceRoot)).toBe(sourceBefore);
  } finally {
    await electronApp?.close().catch(() => undefined);
    await flushObservation();
    await makeWritable(sourceRoot);
  }
});
