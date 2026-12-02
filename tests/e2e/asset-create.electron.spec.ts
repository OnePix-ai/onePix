import { mkdir, readFile, rm } from "node:fs/promises";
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
import { PNG } from "pngjs";
import { onePixElectronArgs, waitForInitializedTask, observeElectronProcess } from "./support/onepix-electron-launch.js";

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

async function useEnglish(page: Page): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    name: /^(?:Settings|设置)$/u,
  }).click();
  const language = page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u });
  await language.waitFor();
  await language.selectOption("en-US");
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe("en-US");
  await page.locator(".new-task-button").click();
}

interface MainDiagnostics {
  readonly fixtureCapabilities: boolean;
  readonly fixtureDialogSelections: number;
  readonly taskStarts: readonly {
    readonly mode: string;
    readonly pipelineId: string;
    readonly pipelineVersion: string;
    readonly providerSnapshotId: string;
    readonly selections: readonly {
      readonly purpose: string;
      readonly selection: typeof DETERMINISTIC_SELECTION;
    }[];
    readonly speechMode: string;
    readonly taskId: string;
    readonly visualProvider: string | null;
  }[];
  readonly utilityReady: boolean;
  readonly windowId: number | undefined;
}

interface CapabilityAudit {
  readonly network: false;
  readonly operation: string;
  readonly paid: false;
  readonly provider: "deterministic";
}

async function diagnostics(electronApp: ElectronApplication): Promise<MainDiagnostics> {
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
    return hook.snapshot() as MainDiagnostics;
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

async function capabilityOperationCount(
  profilePath: string,
  operation: string,
): Promise<number> {
  try {
    const text = await readFile(
      join(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-capability-audit.jsonl"),
      "utf8",
    );
    return text.trim().split("\n").filter((line) =>
      (JSON.parse(line) as CapabilityAudit).operation === operation
    ).length;
  } catch {
    return 0;
  }
}

async function waitForAssetForm(page: Page): Promise<void> {
  const edit = page.getByRole("button", { name: "Edit and generate again" });
  if (await edit.isVisible().catch(() => false)) await edit.click();
  await expect.poll(() => page.evaluate(async () => {
    try {
      await window.onePix.health.get();
      return true;
    } catch {
      return false;
    }
  })).toBe(true);
  const select = page.getByRole("button", { name: "Select assets" });
  await expect(select).toBeVisible();
  await expect(select).toBeEnabled();
  for (const name of ["Assets analysis provider", "Direction provider", "Speech"]) {
    const capability = page.getByRole("combobox", { name });
    await capability.selectOption(DETERMINISTIC_SELECTION_KEY);
    await expect(capability).toHaveValue(DETERMINISTIC_SELECTION_KEY);
  }
}

async function selectAssetPair(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Select assets" }).click();
  const assets = page.getByRole("list", { name: "Selected assets" });
  await expect(assets).toContainText("daylight-portrait-4x5.webp");
  await expect(assets).toContainText("input.mp4");
}

async function replaceDirection(page: Page, value: string): Promise<void> {
  const direction = page.getByRole("textbox", { name: "Direction" });
  await direction.clear();
  await direction.fill(value);
}

async function terminalStatus(page: Page, timeout = 180_000): Promise<string> {
  await expect.poll(
    () => page.locator(".task-status").textContent(),
    { timeout },
  ).toMatch(/^(?:Cancelled|Completed|Failed)$/u);
  return await page.locator(".task-status").textContent() ?? "";
}

async function playableDuration(page: Page): Promise<number> {
  const video = page.getByLabel(/^(?:Completed video|Final video)$/u);
  await expect(video).toBeVisible();
  return video.evaluate(async (element) => {
    const media = element as HTMLVideoElement;
    if (media.readyState < HTMLMediaElement.HAVE_METADATA) {
      await new Promise<void>((resolveMetadata, rejectMetadata) => {
        const timeout = window.setTimeout(
          () => rejectMetadata(new Error("metadata timeout")),
          8_000,
        );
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
    await new Promise<void>((resolvePlayback) => window.setTimeout(resolvePlayback, 150));
    media.pause();
    return media.duration;
  });
}

async function selectGeneratedVersion(page: Page, ordinal: number): Promise<void> {
  const versions = page.getByRole("combobox", { name: "Select generated version" });
  await expect(versions.getByRole("option", { name: `Version ${String(ordinal)}` }))
    .toBeAttached();
  await versions.selectOption({ label: `Version ${String(ordinal)}` });
}

async function expectBoundedLayout(
  page: Page,
  activityInOutputPanel: boolean,
): Promise<void> {
  const snapshot = await page.evaluate(() => {
    const activity = document.querySelector<HTMLElement>(
      ".task-activity-card, .task-run-panel",
    );
    const controls = [...document.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, video",
    )];
    return {
      activityInOutputPanel:
        activity !== null &&
        activity.closest(".workspace-task-context__output") !== null,
      clipped: controls.some((control) => {
        const box = control.getBoundingClientRect();
        return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5;
      }),
      overflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
  expect(snapshot).toEqual({
    activityInOutputPanel,
    clipped: false,
    overflow: false,
  });
}

async function expectNonblankScreenshot(
  path: string,
  width: number,
  height: number,
): Promise<void> {
  const png = PNG.sync.read(await readFile(path));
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

test("runs Asset Create happy, cancel, and interrupted resume paths offline", async ({}, testInfo) => {
  // The fresh profile, initial render, cancellation and resumed render share this budget.
  test.setTimeout(630_000);
  let electronApp: ElectronApplication | undefined;
  let flushObservation = async () => {};
  const profilePath = testInfo.outputPath("asset-create-profile");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const app = await _electron.launch({
      args: onePixElectronArgs(profilePath, [
        "--force-color-profile=srgb",
        "--lang=en-US",
      ]),
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        ONEPIX_LOCAL_TASK_FIXTURES: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    flushObservation = observeElectronProcess(app, profilePath);
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await page.setViewportSize({ height: 800, width: 1280 });
    await expect.poll(async () => (await diagnostics(app)).utilityReady).toBe(true);
    const initialWindow = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.id,
    );

    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await page.getByRole("group", { name: "Source type" })
      .getByRole("button", { exact: true, name: "Assets" }).click();
    await waitForAssetForm(page);
    await selectAssetPair(page);
    await replaceDirection(page, "Create a measured story from these assets.");
    await page.getByRole("textbox", { exact: true, name: "Title" })
      .fill("Asset collection");
    await page.getByRole("spinbutton", { name: "Duration (seconds)" }).fill("15");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 1, { timeout: 100_000 });
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    const exactFirstStart = (await diagnostics(app)).taskStarts.at(-1)!;
    expect(exactFirstStart.providerSnapshotId)
      .toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
    expect(exactFirstStart.providerSnapshotId.slice("provider_snapshot_".length))
      .toMatch(/^[a-f0-9]{64}$/u);
    expect(exactFirstStart).toMatchObject({
      selections: [
        { purpose: "analysis", selection: DETERMINISTIC_SELECTION },
        { purpose: "text", selection: DETERMINISTIC_SELECTION },
        { purpose: "speech", selection: DETERMINISTIC_SELECTION },
      ],
    });
    expect(await terminalStatus(page)).toBe("Completed");
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await waitForAssetForm(page);
    await selectAssetPair(page);
    await replaceDirection(page, "[onepix-fixture-delay-once] Cancel assets.");
    const textCallsBeforeCancel = await capabilityOperationCount(profilePath, "text.generate");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 2);
    await selectGeneratedVersion(page, 2);
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect.poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCancel);
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Cancelled", { timeout: 20_000 });

    await waitForAssetForm(page);
    await selectAssetPair(page);
    await replaceDirection(page, "[onepix-fixture-delay-once] Resume assets.");
    const textCallsBeforeCrash = await capabilityOperationCount(profilePath, "text.generate");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 3);
    await selectGeneratedVersion(page, 3);
    await expect.poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCrash);
    await crashUtility(app);
    await expect(page.locator(".task-status")).toHaveText("Interrupted", {
      timeout: 20_000,
    });
    await expect.poll(async () => (await diagnostics(app)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Completed", { timeout: 180_000 });
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await expectBoundedLayout(page, true);
    const wideScreenshot = testInfo.outputPath("asset-create-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);
    await page.setViewportSize({ height: 844, width: 390 });
    await expect(page.locator(".workspace-root")).toHaveAttribute("data-viewport", "compact");
    await expectBoundedLayout(page, false);
    const compactScreenshot = testInfo.outputPath("asset-create-390x844.png");
    await page.screenshot({ path: compactScreenshot, scale: "css" });
    await expectNonblankScreenshot(compactScreenshot, 390, 844);

    const visibleSurface = await page.evaluate(() => [
      document.body.textContent ?? "",
      ...[...document.querySelectorAll<HTMLInputElement>("input")].map(
        (input) => input.value,
      ),
    ].join("\n"));
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);

    const snapshot = await diagnostics(app);
    expect(snapshot.fixtureCapabilities).toBe(true);
    expect(snapshot.fixtureDialogSelections).toBe(3);
    expect(snapshot.windowId).toBe(initialWindow);
    expect(snapshot.taskStarts).toHaveLength(3);
    for (const start of snapshot.taskStarts) {
      expect(start.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
      expect(start.providerSnapshotId.slice("provider_snapshot_".length))
        .toMatch(/^[a-f0-9]{64}$/u);
      expect(start).toMatchObject({
        mode: "asset-based",
        pipelineId: "asset-based",
        pipelineVersion: "1.0.0",
        selections: [
          { purpose: "analysis", selection: DETERMINISTIC_SELECTION },
          { purpose: "text", selection: DETERMINISTIC_SELECTION },
          { purpose: "speech", selection: DETERMINISTIC_SELECTION },
        ],
        speechMode: "direct",
        visualProvider: null,
      });
    }
    expect(await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);

    const auditText = await readFile(
      join(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-capability-audit.jsonl"),
      "utf8",
    );
    const audit = auditText.trim().split("\n").map(
      (line) => JSON.parse(line) as CapabilityAudit,
    );
    expect(audit.every(({ network, paid }) => !network && !paid)).toBe(true);
    expect(new Set(audit.map(({ provider }) => provider))).toEqual(
      new Set(["deterministic"]),
    );
    for (const operation of ["vision.analyze", "text.generate", "speech.synthesize"]) {
      expect(audit.some((entry) => entry.operation === operation)).toBe(true);
    }

    const artifacts = JSON.parse(await readFile(
      join(
        profilePath,
        "home",
        ".onepix",
        "data",
        "tasks",
        snapshot.taskStarts[0]!.taskId,
        "artifacts.json",
      ),
      "utf8",
    )) as { readonly artifacts: readonly { readonly kind: string }[] };
    expect(new Set(artifacts.artifacts.map(({ kind }) => kind)))
      .toEqual(new Set(["audio", "image", "video"]));
  } finally {
    await electronApp?.close().catch(() => undefined);
    await flushObservation();
  }
});
