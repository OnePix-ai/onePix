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
import { utilityReadinessTimeoutMs } from "../../apps/desktop/src/main/utility-readiness.js";
import { onePixElectronArgs, waitForInitializedTask, observeElectronProcess } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const I2V_SELECTION = {
  model_id: "fixture-i2v",
  profile_id: "provider_profile_00000000000000000000000003",
  provider_id: "fixture",
} as const;
const I2V_SELECTION_KEY = JSON.stringify([
  I2V_SELECTION.profile_id,
  I2V_SELECTION.provider_id,
  I2V_SELECTION.model_id,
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
      readonly selection: typeof I2V_SELECTION;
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
  readonly operation: "video.generate";
  readonly paid: false;
  readonly provider: "fixture";
  readonly resource_ids: readonly string[];
}

interface ResourceManifest {
  readonly resources: readonly {
    readonly display_name: string;
    readonly id: string;
    readonly media_type: string;
    readonly task_id: string;
  }[];
}

const firstSelectedImage = "daylight-portrait-4x5.webp";
const ignoredSelectedImage = "modern-technology-workspace-16x9.webp";

async function diagnostics(app: ElectronApplication): Promise<MainDiagnostics> {
  return app.evaluate(({ app: electronApp }) => {
    const hook = (
      electronApp as typeof electronApp & Record<symbol, unknown>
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

async function crashUtility(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp }) => {
    const crash = (
      electronApp as typeof electronApp & Record<symbol, unknown>
    )[Symbol.for("onepix.e2e.crash-utility.v1")];
    if (typeof crash !== "function" || crash() !== true) {
      throw new Error("Utility crash hook is unavailable");
    }
  });
}

async function waitForMotion(page: Page): Promise<void> {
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
  const select = page.getByRole("button", { name: "Select images" });
  await expect(select).toBeVisible();
  await expect(select).toBeEnabled();
  const capability = page.getByRole("combobox", {
    name: "Image-to-Video capability",
  });
  await expect(capability).toBeEnabled();
  await capability.selectOption(I2V_SELECTION_KEY);
  await expect(capability).toHaveValue(I2V_SELECTION_KEY);
}

async function selectTwoImages(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Select images" }).click();
  await expect(page.getByText("2 images selected")).toBeVisible();
  await expect(page.getByText("First image will be used")).toBeVisible();
}

async function replacePrompt(page: Page, value: string): Promise<void> {
  const prompt = page.getByRole("textbox", { name: "Motion prompt" });
  await prompt.clear();
  await prompt.fill(value);
}

async function terminalStatus(page: Page, timeout = 75_000): Promise<string> {
  await expect.poll(
    () => page.locator(".task-status").textContent(),
    { timeout },
  ).toMatch(/^(?:Cancelled|Completed|Failed|Interrupted)$/u);
  return await page.locator(".task-status").textContent() ?? "";
}

async function waitForStage(
  profilePath: string,
  taskId: string,
  stage: string,
): Promise<void> {
  await expect.poll(async () => {
    try {
      const journal = await readFile(
        join(profilePath, "home", ".onepix", "data", "tasks", taskId, "events.ndjson"),
        "utf8",
      );
      return journal.split("\n").some((line) => {
        if (line.length === 0) return false;
        const entry = JSON.parse(line) as {
          readonly event?: { readonly stage?: string; readonly type?: string };
        };
        return entry.event?.stage === stage && entry.event.type === "stage.started";
      });
    } catch {
      return false;
    }
  }, { timeout: 30_000 }).toBe(true);
}

async function resourceManifest(
  profilePath: string,
  taskId: string,
): Promise<ResourceManifest> {
  const path = join(
    profilePath,
    "home",
    ".onepix",
    "data",
    "tasks",
    taskId,
    "task-resources.json",
  );
  const text = await readFile(path, "utf8");
  expect(text).not.toMatch(/\/(?:Users|private|tmp)\//u);
  return JSON.parse(text) as ResourceManifest;
}

function resourceId(manifest: ResourceManifest, displayName: string): string {
  const resource = manifest.resources.find(
    ({ display_name: candidate }) => candidate === displayName,
  );
  if (resource === undefined) {
    throw new Error(`Expected E2E resource is missing: ${displayName}`);
  }
  return resource.id;
}

async function capabilityAudit(profilePath: string): Promise<CapabilityAudit[]> {
  try {
    const text = await readFile(
      join(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-capability-audit.jsonl"),
      "utf8",
    );
    return text.trim().split("\n").filter(Boolean).map(
      (line) => JSON.parse(line) as CapabilityAudit,
    );
  } catch {
    return [];
  }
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

async function layoutSnapshot(page: Page): Promise<{
  readonly actionReachable: boolean;
  readonly activityInOutputPanel: boolean;
  readonly blankMain: boolean;
  readonly clippedControls: string[];
  readonly controlsOverlap: boolean;
  readonly overflow: boolean;
}> {
  return page.evaluate(() => {
    const activity = document.querySelector<HTMLElement>(
      ".task-activity-card, .task-run-panel",
    );
    const action = document.querySelector<HTMLButtonElement>(
      ".image-to-video-form .action-button, .manual-task-editor .action-button",
    );
    action?.scrollIntoView({ block: "center" });
    const actionBox = action?.getBoundingClientRect();
    const main = document.querySelector("main")?.getBoundingClientRect();
    const regions = [
      document.querySelector(".motion-image-picker")?.getBoundingClientRect(),
      document.querySelector(".motion-prompt-field")?.getBoundingClientRect(),
      document.querySelector(".motion-capability-field")?.getBoundingClientRect(),
      document.querySelector(".quick-create-actions")?.getBoundingClientRect(),
      document.querySelector(".manual-task-editor textarea")?.getBoundingClientRect(),
      document.querySelector(".manual-task-editor .task-session-composer-actions")
        ?.getBoundingClientRect(),
    ].filter((box): box is DOMRect => box !== undefined);
    const controlsOverlap = regions.some((left, index) =>
      regions.slice(index + 1).some((right) =>
        left.left < right.right - 0.5 && left.right > right.left + 0.5 &&
        left.top < right.bottom - 0.5 && left.bottom > right.top + 0.5
      )
    );
    const clippedControls = [...document.querySelectorAll<HTMLElement>(
      ".image-to-video-form button, .image-to-video-form select, .image-to-video-form textarea, video",
    )].flatMap((control) => {
      const box = control.getBoundingClientRect();
      return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5
        ? [control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName]
        : [];
    });
    return {
      actionReachable:
        actionBox !== undefined && actionBox.top >= 0 && actionBox.bottom <= window.innerHeight,
      activityInOutputPanel:
        activity !== null &&
        activity.closest(".workspace-task-context__output") !== null,
      blankMain: main === undefined || main.width < 100 || main.height < 100,
      clippedControls,
      controlsOverlap,
      overflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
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

test("runs Motion first-image-only, cancellation, and recovery offline", async ({}, testInfo) => {
  test.setTimeout(420_000);
  let electronApp: ElectronApplication | undefined;
  let flushObservation = async () => {};
  const profilePath = testInfo.outputPath("image-to-video-profile");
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
    const initialWindow = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.id,
    );
    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await page.getByRole("button", { name: "Motion" }).click();

    await waitForMotion(page);
    await selectTwoImages(page);
    await replacePrompt(page, "A slow camera push-in.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 1);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    const exactFirstStart = (await diagnostics(app)).taskStarts.at(-1)!;
    expect(exactFirstStart.providerSnapshotId)
      .toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
    expect(exactFirstStart.providerSnapshotId.slice("provider_snapshot_".length))
      .toMatch(/^[a-f0-9]{64}$/u);
    expect(exactFirstStart).toMatchObject({
      selections: [{ purpose: "video", selection: I2V_SELECTION }],
    });
    expect(await terminalStatus(page)).toBe("Completed");
    expect(await playableDuration(page)).toBeGreaterThan(0);
    const firstTaskId = (await diagnostics(app)).taskStarts.at(-1)!.taskId;
    const firstManifest = await resourceManifest(profilePath, firstTaskId);
    expect(firstManifest.resources).toHaveLength(2);
    expect(firstManifest.resources.every(({ media_type }) => media_type.startsWith("image/")))
      .toBe(true);

    await waitForMotion(page);
    await selectTwoImages(page);
    await replacePrompt(page, "[onepix-fixture-delay-once] Cancel this motion.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 2);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(2);
    await selectGeneratedVersion(page, 2);
    const cancelledTaskId = (await diagnostics(app)).taskStarts.at(-1)!.taskId;
    const cancelledManifest = await resourceManifest(profilePath, cancelledTaskId);
    await waitForStage(profilePath, cancelledTaskId, "generate_video");
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Cancelled", {
      timeout: 20_000,
    });

    await waitForMotion(page);
    await selectTwoImages(page);
    await replacePrompt(page, "[onepix-fixture-delay-once] Recover this motion.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 3);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(3);
    await selectGeneratedVersion(page, 3);
    const resumedTaskId = (await diagnostics(app)).taskStarts.at(-1)!.taskId;
    const resumedManifest = await resourceManifest(profilePath, resumedTaskId);
    await waitForStage(profilePath, resumedTaskId, "generate_video");
    await crashUtility(app);
    await expect(page.locator(".task-status")).toHaveText("Interrupted", {
      timeout: 20_000,
    });
    await expect.poll(async () => (await diagnostics(app)).utilityReady, {
      timeout: utilityReadinessTimeoutMs(false),
    }).toBe(true);
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Completed", { timeout: 75_000 });
    expect(await playableDuration(page)).toBeGreaterThan(0);

    expect(await layoutSnapshot(page)).toEqual({
      actionReachable: true,
      activityInOutputPanel: true,
      blankMain: false,
      clippedControls: [],
      controlsOverlap: false,
      overflow: false,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    const wideScreenshot = testInfo.outputPath("image-to-video-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);

    await page.setViewportSize({ height: 844, width: 390 });
    await expect(page.locator(".workspace-root")).toHaveAttribute("data-viewport", "compact");
    expect(await layoutSnapshot(page)).toEqual({
      actionReachable: true,
      activityInOutputPanel: false,
      blankMain: false,
      clippedControls: [],
      controlsOverlap: false,
      overflow: false,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    const compactScreenshot = testInfo.outputPath("image-to-video-390x844.png");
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
        mode: "image-to-video",
        pipelineId: "image-to-video",
        pipelineVersion: "1.0.0",
        selections: [{ purpose: "video", selection: I2V_SELECTION }],
        speechMode: "none",
        visualProvider: "fixture",
      });
    }
    expect(await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);

    const audit = await capabilityAudit(profilePath);
    expect(audit).toHaveLength(2);
    expect(audit.every(({ network, paid }) => !network && !paid)).toBe(true);
    expect(audit.every(({ operation, provider }) =>
      operation === "video.generate" && provider === "fixture"
    )).toBe(true);
    expect(audit.map(({ resource_ids }) => resource_ids)).toEqual([
      [resourceId(firstManifest, firstSelectedImage)],
      [resourceId(resumedManifest, firstSelectedImage)],
    ]);
    const auditedResourceIds = audit.flatMap(({ resource_ids }) => resource_ids);
    expect(auditedResourceIds).not.toContain(
      resourceId(firstManifest, ignoredSelectedImage),
    );
    expect(auditedResourceIds).not.toContain(
      resourceId(resumedManifest, ignoredSelectedImage),
    );
    for (const resource of cancelledManifest.resources) {
      expect(auditedResourceIds).not.toContain(resource.id);
    }

    const artifacts = JSON.parse(await readFile(
      join(profilePath, "home", ".onepix", "data", "tasks", resumedTaskId, "artifacts.json"),
      "utf8",
    )) as { readonly artifacts: readonly { readonly kind: string; readonly path: string }[] };
    expect(artifacts.artifacts).toContainEqual(expect.objectContaining({
      kind: "video",
      path: "video/final.mp4",
    }));
  } finally {
    await electronApp?.close().catch(() => undefined);
    await flushObservation();
  }
});
