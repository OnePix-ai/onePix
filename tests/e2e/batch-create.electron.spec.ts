import { mkdir, readFile, readdir, rm } from "node:fs/promises";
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
const DETERMINISTIC_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;
const DETERMINISTIC_SELECTION_KEY = JSON.stringify([
  DETERMINISTIC_SELECTION.profile_id,
  DETERMINISTIC_SELECTION.provider_id,
  DETERMINISTIC_SELECTION.model_id,
  null,
]);

interface BatchSummary {
  readonly batch_id: string;
  readonly counts: {
    readonly cancelled: number;
    readonly failed: number;
    readonly not_started: number;
    readonly succeeded: number;
    readonly total: number;
  };
  readonly items: readonly {
    readonly status: "cancelled" | "failed" | "not_started" | "succeeded";
    readonly task_id: string | null;
  }[];
}

interface MainDiagnostics {
  readonly activeBatchSubscriptions: number;
  readonly taskStarts: readonly {
    readonly providerSnapshotId: string;
    readonly selections: readonly {
      readonly purpose: string;
      readonly selection: typeof DETERMINISTIC_SELECTION;
    }[];
  }[];
}

async function diagnostics(app: ElectronApplication): Promise<MainDiagnostics> {
  return app.evaluate(({ app: electronApp }) => {
    const hook = Reflect.get(
      electronApp,
      Symbol.for("onepix.e2e.desktop-diagnostics.v1"),
    ) as { snapshot?: () => unknown } | undefined;
    if (typeof hook?.snapshot !== "function") {
      throw new Error("Desktop diagnostics hook is unavailable");
    }
    return hook.snapshot() as MainDiagnostics;
  });
}

async function directoryNames(root: string): Promise<string[]> {
  try {
    return (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

async function taskDirectoryNames(profilePath: string): Promise<string[]> {
  return (await directoryNames(join(profilePath, "home", ".onepix", "runtime-v1", "data", "tasks")))
    .filter((name) => name.startsWith("task_"));
}

async function batchSummaries(profilePath: string): Promise<BatchSummary[]> {
  const batchesRoot = join(profilePath, "home", ".onepix", "runtime-v1", "data", "batches");
  const names = await directoryNames(batchesRoot);
  const summaries: BatchSummary[] = [];
  for (const name of names) {
    try {
      summaries.push(JSON.parse(await readFile(
        join(batchesRoot, name, "batch.json"),
        "utf8",
      )) as BatchSummary);
    } catch {
      // Atomic publication may not have completed during polling.
    }
  }
  return summaries;
}

async function openBatch(page: Page): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    name: /^(?:Settings|设置)$/u,
  }).click();
  const english = page.locator(".language-preference__control");
  await english.waitFor();
  await english.selectOption("en-US");
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe("en-US");
  await expect(english).toBeEnabled();
  await page.locator(".new-task-button").click();
  await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
  await expect.poll(() => page.evaluate(async () => {
    try {
      await window.onePix.health.get();
      return true;
    } catch {
      return false;
    }
  })).toBe(true);
  await page.getByRole("button", { exact: true, name: "Batch" }).click();
  await expect(page.getByRole("textbox", { name: "Topics" })).toBeVisible();
  const topics = page.getByRole("combobox", { name: "Topics provider" });
  const speech = page.getByRole("combobox", { name: "Speech" });
  const visual = page.getByRole("combobox", { name: "Visual" });
  for (const capability of [topics, speech, visual]) {
    await capability.selectOption(DETERMINISTIC_SELECTION_KEY);
    await expect(capability).toHaveValue(DETERMINISTIC_SELECTION_KEY);
  }
  await expect(page.getByRole("button", { exact: true, name: "Create" })).toBeEnabled();
}

async function submitTopics(page: Page, topics: readonly string[]): Promise<void> {
  const edit = page.getByRole("button", { name: "Edit and generate again" });
  if (await edit.isVisible().catch(() => false)) {
    await edit.click();
    for (const name of ["Topics provider", "Speech", "Visual"] as const) {
      await page.getByRole("combobox", { name }).selectOption(DETERMINISTIC_SELECTION_KEY);
    }
  }
  const field = page.getByRole("textbox", { name: "Topics" });
  await field.fill(topics.join("\n"));
  await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
  await page.getByRole("button", { exact: true, name: "Create" }).click();
}

async function terminalPhase(page: Page): Promise<string> {
  const status = page.locator(".batch-activity .task-status");
  await expect(status).toHaveText(/^(?:Cancelled|Completed|Failed)$/u, {
    timeout: 180_000,
  });
  return await status.textContent() ?? "";
}

async function waitForFirstBatchKernel(profilePath: string): Promise<void> {
  await expect.poll(async () => {
    let journal: string;
    try {
      journal = await readFile(join(profilePath, "home", ".onepix", "runtime-v1", "cache",
        "standard-pipeline-fixture-utility-events.jsonl"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    const rows = journal.split("\n").slice(0, -1).map(line => JSON.parse(line) as {
      type?: string; batch_id?: string; task_id?: string;
      activity?: { items?: { index: number; task_id?: string }[] };
      event?: { kind?: string; event?: { type?: string } };
    });
    const batches = rows.filter(row => row.type === "batch.event");
    const batchIds = new Set(batches.map(row => row.batch_id));
    if (batchIds.size !== 1 || batchIds.has(undefined)) return false;
    const firstChild = batches.flatMap(row => row.activity?.items ?? [])
      .find(item => item.index === 0 && item.task_id)?.task_id;
    return firstChild !== undefined && rows.some(row =>
      row.type === "task.event" && row.task_id === firstChild &&
      row.event?.kind === "pipeline" && row.event.event?.type === "pipeline.started");
  }, { timeout: 75_000 }).toBe(true);
}

async function rowStatuses(page: Page): Promise<string[]> {
  return page.locator(".batch-progress-status > span").allTextContents();
}

async function installActivityProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = {
      maxRunning: 0,
      observer: undefined as MutationObserver | undefined,
    };
    const sample = (): void => {
      state.maxRunning = Math.max(
        state.maxRunning,
        document.querySelectorAll(".batch-progress-status--running").length,
      );
    };
    state.observer = new MutationObserver(sample);
    state.observer.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    Reflect.set(window, "__onePixBatchE2eProbe", state);
    sample();
  });
}

test("runs serial Batch failure continuation and cancellation offline", async ({}, testInfo) => {
  test.setTimeout(420_000);
  let electronApp: ElectronApplication | undefined;
  const rendererDiagnostics: string[] = [];
  const profilePath = testInfo.outputPath("batch-create-profile");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const app = await _electron.launch({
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
        ONEPIX_BATCH_CREATION_FIXTURE_FAILURE_INDEX: "1",
        ONEPIX_BATCH_CREATION_FIXTURE_SLOW_SECOND: "1",
        ONEPIX_BATCH_CREATION_FIXTURE_SECRET: "fixture-secret-never-render",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    page.on("console", (message) => {
      if (message.type() === "error") rendererDiagnostics.push(message.text());
    });
    page.on("pageerror", (error) => rendererDiagnostics.push(error.message));
    await page.waitForLoadState("domcontentloaded");
    await page.setViewportSize({ height: 800, width: 1280 });
    await openBatch(page);
    await installActivityProbe(page);

    await submitTopics(page, ["Alpha release", "Beta failure", "Gamma release"]);
    await waitForFirstBatchKernel(profilePath);
    expect(await terminalPhase(page)).toBe("Completed");
    await expect.poll(
      async () => (await batchSummaries(profilePath)).length,
      { timeout: 60_000 },
    ).toBe(1);
    await expect.poll(async () => ({
      activeBatchSubscriptions:
        (await diagnostics(electronApp!)).activeBatchSubscriptions,
      phase: await page.locator(".batch-activity .task-status").textContent(),
    }), { timeout: 20_000 }).toEqual({
      activeBatchSubscriptions: 0,
      phase: "Completed",
    });
    expect(await terminalPhase(page)).toBe("Completed");
    await expect(page.getByRole("heading", { name: "3 of 3 complete" }))
      .toBeVisible();
    expect(await rowStatuses(page)).toEqual(["Succeeded", "Failed", "Succeeded"]);

    const [firstSummary] = await batchSummaries(profilePath);
    expect(firstSummary?.counts).toEqual({
      cancelled: 0,
      failed: 1,
      not_started: 0,
      succeeded: 2,
      total: 3,
    });
    const firstTaskIds = firstSummary?.items.flatMap((item) =>
      item.task_id === null ? [] : [item.task_id]
    ) ?? [];
    expect(firstTaskIds).toHaveLength(3);

    const taskDirectoriesBeforeCancel = await taskDirectoryNames(profilePath);
    expect(taskDirectoriesBeforeCancel).toEqual(
      expect.arrayContaining(firstTaskIds),
    );

    await submitTopics(page, ["Slow first", "Never second", "Never third"]);
    await expect(page.locator(".batch-progress-status--running")).toHaveCount(1);
    await page.getByRole("button", { name: "Cancel task" }).click();
    expect(await terminalPhase(page)).toBe("Cancelled");
    expect(await rowStatuses(page)).toEqual([
      "Cancelled",
      "Not started",
      "Not started",
    ]);
    await expect.poll(
      async () => (await batchSummaries(profilePath)).length,
      { timeout: 20_000 },
    ).toBe(2);
    const summaries = await batchSummaries(profilePath);
    const cancelledSummary = summaries.find((summary) =>
      summary.counts.cancelled === 1 && summary.counts.not_started === 2
    );
    expect(cancelledSummary?.items.map((item) => item.status)).toEqual([
      "cancelled",
      "not_started",
      "not_started",
    ]);
    const taskDirectoriesAfterCancel = await taskDirectoryNames(profilePath);
    const newTaskDirectories = taskDirectoriesAfterCancel.filter(
      (taskId) => !taskDirectoriesBeforeCancel.includes(taskId),
    );
    const cancelledTaskId = cancelledSummary?.items[0]?.task_id;
    expect(newTaskDirectories).toHaveLength(4);
    expect(newTaskDirectories).toEqual(expect.arrayContaining([
      cancelledSummary!.batch_id,
      cancelledTaskId!,
    ]));
    const notStartedDirectories = newTaskDirectories.filter((taskId) =>
      taskId !== cancelledSummary!.batch_id && taskId !== cancelledTaskId
    );
    expect(notStartedDirectories).toHaveLength(2);
    for (const taskId of notStartedDirectories) {
      await expect(readFile(
        join(profilePath, "home", ".onepix", "runtime-v1", "data", "tasks", taskId, "run.json"),
        "utf8",
      )).rejects.toMatchObject({ code: "ENOENT" });
    }

    const activityProbe = await page.evaluate(() => {
      const state = Reflect.get(window, "__onePixBatchE2eProbe") as {
        maxRunning: number;
      };
      return {
        maxRunning: state.maxRunning,
      };
    });
    expect(activityProbe).toEqual({ maxRunning: 1 });
    expect(await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);

    const visibleSurface = await page.evaluate(() => [
      document.body.textContent ?? "",
      ...[...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input, textarea",
      )].map((input) => input.value),
    ].join("\n"));
    expect(visibleSurface).not.toMatch(
      /\/(?:Users|private|tmp)\/|fixture-secret|provider-secret|child output|unhandled(?:promise)?rejection/iu,
    );
    expect(rendererDiagnostics.join("\n")).not.toMatch(
      /\/(?:Users|private|tmp)\/|fixture-secret|provider-secret|unhandled(?:promise)?rejection/iu,
    );
    expect(rendererDiagnostics).toEqual([]);
    const audit = (await readFile(
      join(
        profilePath,
        "home",
        ".onepix",
        "runtime-v1",
        "cache",
        "standard-pipeline-fixture-capability-audit.jsonl",
      ),
      "utf8",
    )).trim().split("\n").map((line) => JSON.parse(line) as {
      readonly network: boolean;
      readonly operation: string;
      readonly paid: boolean;
      readonly provider: string;
    });
    expect(audit.every(({ network, paid, provider }) =>
      !network && !paid && provider === "deterministic"
    )).toBe(true);
    for (const operation of [
      "image.generate",
      "speech.synthesize",
      "text.generate",
    ]) {
      expect(audit.some((entry) => entry.operation === operation)).toBe(true);
    }
  } finally {
    await electronApp?.close().catch(() => undefined);
  }
});
