import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import type { Dirent } from "node:fs";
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

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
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
const STAGING_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000005",
  provider_id: "deterministic",
} as const;
const STAGING_SELECTION_KEY = JSON.stringify([
  STAGING_SELECTION.profile_id,
  STAGING_SELECTION.provider_id,
  STAGING_SELECTION.model_id,
  null,
]);
const IMAGE_SELECTION = {
  model_id: "wan2.7-image",
  profile_id: "provider_profile_00000000000000000000000001",
  provider_id: "dashscope",
} as const;

interface LayoutSnapshot {
  readonly actionVisible: boolean;
  readonly activityBelowForm: boolean;
  readonly clippedControls: string[];
  readonly clientWidth: number;
  readonly documentWidth: number;
  readonly overflow: boolean;
}

interface MainDiagnostics {
  readonly activeTaskSubscriptions: number;
  readonly fixtureCapabilities: boolean;
  readonly fixtureDialogSelections: number;
  readonly taskStarts: readonly {
    readonly mode: string;
    readonly pipelineId: string;
    readonly pipelineVersion: string;
    readonly providerSnapshotId: string;
    readonly selections: readonly {
      readonly purpose: string;
      readonly selection: typeof DETERMINISTIC_SELECTION | typeof STAGING_SELECTION |
        typeof IMAGE_SELECTION;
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

async function waitForReady(page: Page): Promise<void> {
  await expect(page.getByText("Utility ready")).toBeVisible();
  await expect
    .poll(() => page.getByRole("combobox", { name: "Template" }).locator("option").count())
    .toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: "Create video" })).toBeEnabled();
}

async function useEnglish(page: Page): Promise<void> {
  await page.locator(".language-preference__control").waitFor();
  await page.getByRole("button", { exact: true, name: "English" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe("en-US");
}

async function playableDuration(page: Page): Promise<number> {
  const video = page.getByLabel("Completed video");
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
    await new Promise<void>((resolvePlayback) =>
      window.setTimeout(resolvePlayback, 180)
    );
    media.pause();
    return media.duration;
  });
}

async function layoutSnapshot(page: Page): Promise<LayoutSnapshot> {
  return page.evaluate(() => {
    const form = document.querySelector(".quick-create-form")?.getBoundingClientRect();
    const activity = document.querySelector(".task-activity-card")?.getBoundingClientRect();
    const action = document.querySelector<HTMLButtonElement>(
      ".quick-create-actions .action-button",
    );
    action?.scrollIntoView({ block: "center" });
    const actionBox = action?.getBoundingClientRect();
    const clippedControls = [
      ...document.querySelectorAll<HTMLElement>(
        "button, input, select, textarea, video",
      ),
    ].flatMap((control) => {
      const box = control.getBoundingClientRect();
      return box.left < -0.5 ||
          box.right > document.documentElement.clientWidth + 0.5
        ? [
            control.getAttribute("aria-label") ??
              control.textContent?.trim() ??
              control.tagName,
          ]
        : [];
    });
    return {
      actionVisible:
        actionBox !== undefined &&
        actionBox.top >= 0 &&
        actionBox.bottom <= window.innerHeight,
      activityBelowForm:
        form !== undefined && activity !== undefined && activity.top >= form.bottom,
      clippedControls,
      clientWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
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
    const color =
      `${String(png.data[offset])}:${String(png.data[offset + 1])}:${String(png.data[offset + 2])}`;
    colors.add(color);
    if (color !== "245:246:246" && color !== "255:255:255") {
      nonBackground += 1;
    }
  }
  expect({ height: png.height, width: png.width }).toEqual({ height, width });
  expect(colors.size).toBeGreaterThan(32);
  expect(nonBackground).toBeGreaterThan(width * height * 0.01);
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

async function terminalStatus(page: Page, timeout = 75_000): Promise<string> {
  await expect
    .poll(
      async () =>
        (await page.locator(".task-status").textContent())?.trim().toLowerCase(),
      { timeout },
    )
    .toMatch(/^(?:cancelled|completed|failed|interrupted)$/u);
  return (await page.locator(".task-status").textContent())?.trim().toLowerCase() ?? "";
}

async function filesNamed(
  root: string,
  name: string,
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
      matches.push(...await filesNamed(root, name, child));
    } else if (entry.isFile() && entry.name === name) {
      matches.push(join(root, child));
    }
  }
  return matches;
}

async function capabilityOperationCount(
  profilePath: string,
  operation: string,
): Promise<number> {
  try {
    const text = await readFile(
      join(profilePath, "onepix", "standard-pipeline-fixture-capability-audit.jsonl"),
      "utf8",
    );
    return text.trim().split("\n").filter((line) =>
      (JSON.parse(line) as CapabilityAudit).operation === operation
    ).length;
  } catch {
    return 0;
  }
}

test("runs Quick Create through the production desktop pipeline", async ({}, testInfo) => {
  test.setTimeout(240_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("quick-create-profile");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const app = await _electron.launch({
      args: [
        "--force-color-profile=srgb",
        "--lang=en-US",
        desktopRoot,
        `--user-data-dir=${profilePath}`,
      ],
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await page.setViewportSize({ height: 800, width: 1280 });
    const browserWindow = await app.browserWindow(page);
    const initialWindow = await browserWindow.evaluate(
      (window: { id: number }) => window.id,
    );
    await browserWindow.dispose();
    expect(await page.evaluate(() => Object.keys(window.onePix).sort())).toEqual([
      "agent",
      "batch",
      "health",
      "history",
      "providers",
      "resource",
      "settings",
      "task",
      "templates",
      "updates",
    ]);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "Production deterministic warning success.",
    );
    await page.getByRole("button", { name: "Select BGM" }).click();
    await expect(page.getByText("bgm.wav")).toBeVisible();
    await page.getByRole("button", { name: "Create video" }).click();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    expect((await diagnostics(app)).taskStarts.at(-1)).toMatchObject({
      selections: [
        { purpose: "text", selection: DETERMINISTIC_SELECTION },
        { purpose: "speech", selection: DETERMINISTIC_SELECTION },
        { purpose: "visual", selection: IMAGE_SELECTION },
      ],
      visualProvider: "dashscope",
    });
    expect(await terminalStatus(page)).toBe("completed");
    await expect(page.getByRole("list", { name: "Task warnings" })).toContainText(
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
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-fail-until-resume] Fixed failure.",
    );
    await page.getByRole("button", { name: "Create video" }).click();
    await expect(page.locator(".task-status")).toHaveText("Failed", {
      timeout: 20_000,
    });
    const diagnostic = page.getByRole("alert");
    await expect(diagnostic).toHaveCount(1);
    await expect(diagnostic).toContainText(
      "Text provider is temporarily unavailable",
    );
    await page.waitForTimeout(100);
    await expect(diagnostic).toContainText(
      "Text provider is temporarily unavailable",
    );
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText(/^(?:Resuming|Running|Completed)$/u);
    expect(await terminalStatus(page)).toBe("completed");

    await waitForReady(page);
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-delay-once] Cancel and resume.",
    );
    const textCallsBeforeCancel = await capabilityOperationCount(
      profilePath,
      "text.generate",
    );
    await page.getByRole("button", { name: "Create video" }).click();
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect
      .poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCancel);
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Cancelled", {
      timeout: 20_000,
    });

    await waitForReady(page);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-delay-once] Interrupt and resume.",
    );
    const textCallsBeforeCrash = await capabilityOperationCount(
      profilePath,
      "text.generate",
    );
    await page.getByRole("button", { name: "Create video" }).click();
    await expect
      .poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCrash);
    await crashUtility(app);
    await expect(page.locator(".task-status")).toHaveText("Interrupted", {
      timeout: 20_000,
    });
    await expect
      .poll(async () => (await diagnostics(app)).utilityReady, {
        timeout: 20_000,
      })
      .toBe(true);
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText(/^(?:Resuming|Running|Completed)$/u);
    expect(await terminalStatus(page)).toBe("completed");
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await page.setViewportSize({ height: 844, width: 390 });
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
      ...[...document.querySelectorAll<HTMLInputElement>("input")].map(
        (input) => input.value,
      ),
    ].join("\n"));
    expect(visibleSurface).not.toMatch(
      /\/(?:Users|private|tmp)\/|provider-secret/u,
    );

    const snapshot = await diagnostics(app);
    expect(snapshot.fixtureCapabilities).toBe(true);
    expect(snapshot.fixtureDialogSelections).toBe(1);
    expect(snapshot.windowId).toBe(initialWindow);
    expect(snapshot.taskStarts.map(({ mode }) => mode)).toEqual([
      "generate",
      "fixed",
      "generate",
      "generate",
    ]);
    for (const start of snapshot.taskStarts) {
      expect(start).toMatchObject({
        pipelineId: "standard",
        pipelineVersion: "1.0.0",
        selections: [
          { purpose: "text", selection: DETERMINISTIC_SELECTION },
          { purpose: "speech", selection: DETERMINISTIC_SELECTION },
          { purpose: "visual", selection: IMAGE_SELECTION },
        ],
        speechMode: "direct",
        visualProvider: "dashscope",
      });
    }
    expect(new Set(snapshot.taskStarts.map(({ providerSnapshotId }) =>
      providerSnapshotId
    )).size).toBe(1);
    expect(snapshot.taskStarts[0]?.providerSnapshotId).toMatch(
      /^provider_snapshot_[a-f0-9]{64}$/u,
    );
    expect(
      await app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
      ),
    ).toBe(1);

    const resourceManifests = await filesNamed(profilePath, "task-resources.json");
    expect(resourceManifests).toHaveLength(1);
    const manifestText = await readFile(resourceManifests[0]!, "utf8");
    expect(manifestText).not.toMatch(/\/(?:Users|private|tmp)\//u);
    const manifest = JSON.parse(manifestText) as {
      readonly resources: readonly {
        readonly digest: string;
        readonly display_name: string;
        readonly id: string;
        readonly task_id: string;
      }[];
    };
    expect(manifest.resources).toHaveLength(1);
    expect(manifest.resources[0]?.display_name).toBe("bgm.wav");
    expect(manifest.resources[0]?.task_id).toBe(snapshot.taskStarts[0]?.taskId);

    const auditText = await readFile(
      join(profilePath, "onepix", "standard-pipeline-fixture-capability-audit.jsonl"),
      "utf8",
    );
    const audit = auditText.trim().split("\n").map(
      (line) => JSON.parse(line) as CapabilityAudit,
    );
    expect(audit.length).toBeGreaterThan(0);
    expect(new Set(audit.map(({ provider }) => provider))).toEqual(
      new Set(["deterministic"]),
    );
    expect(audit.every(({ network, paid }) => !network && !paid)).toBe(true);
    expect(audit.some(({ operation }) => operation === "text.generate")).toBe(true);
    expect(audit.some(({ operation }) => operation === "image.generate")).toBe(true);
    expect(audit.some(({ operation }) => operation === "speech.synthesize")).toBe(true);

    const firstTaskArtifacts = JSON.parse(await readFile(
      join(
        profilePath,
        "onepix",
        "tasks",
        snapshot.taskStarts[0]!.taskId,
        "artifacts.json",
      ),
      "utf8",
    )) as { readonly artifacts: readonly { readonly kind: string }[] };
    expect(new Set(firstTaskArtifacts.artifacts.map(({ kind }) => kind)))
      .toEqual(new Set(["audio", "image", "video"]));

    const utilityAuditText = await readFile(
      join(profilePath, "onepix", "standard-pipeline-fixture-utility-events.jsonl"),
      "utf8",
    );
    expect(utilityAuditText).not.toMatch(
      /\/(?:Users|private|tmp)\/|provider-secret/u,
    );
    const utilityEvents = utilityAuditText.trim().split("\n").map(
      (line) => JSON.parse(line) as {
        readonly event?: {
          readonly event?: { readonly type?: string };
          readonly kind?: string;
        };
        readonly task_id?: string;
        readonly type?: string;
      },
    );
    expect(utilityEvents.some(({ type }) => type === "render.requested")).toBe(true);
    const pipelineEvents = utilityEvents.filter(
      ({ event, type }) => type === "task.event" && event?.kind === "pipeline",
    );
    const pipelineEventTypes = pipelineEvents.map(
      ({ event }) => event?.event?.type,
    );
    expect(pipelineEventTypes).toContain("pipeline.started");
    expect(pipelineEventTypes).toContain("pipeline.resumed");
    expect(pipelineEventTypes).toContain("pipeline.failed");
    expect(pipelineEventTypes).toContain("pipeline.cancelled");
    expect(pipelineEventTypes.filter((type) => type === "pipeline.completed")).toHaveLength(3);
    for (const start of snapshot.taskStarts) {
      expect(pipelineEvents.some(({ task_id }) => task_id === start.taskId)).toBe(true);
    }
  } finally {
    await electronApp?.close().catch(() => undefined);
  }
});

test("retains exact same-provider profiles and task-owned snapshots after settings drift", async ({}, testInfo) => {
  test.setTimeout(120_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("quick-create-provider-instances");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const app = await _electron.launch({
      args: [
        "--force-color-profile=srgb",
        "--lang=en-US",
        desktopRoot,
        `--user-data-dir=${profilePath}`,
      ],
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);

    const textProvider = page.getByRole("combobox", { name: "Script provider" });
    const speechProvider = page.getByRole("combobox", { name: "Speech" });
    await textProvider.selectOption(DETERMINISTIC_SELECTION_KEY);
    await speechProvider.selectOption(DETERMINISTIC_SELECTION_KEY);
    await expect(textProvider).toHaveValue(DETERMINISTIC_SELECTION_KEY);
    await expect(speechProvider).toHaveValue(DETERMINISTIC_SELECTION_KEY);
    await expect(textProvider.locator("option")).toContainText(["Production", "Staging"]);

    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill("Exact Production selection.");
    await page.getByRole("button", { name: "Create video" }).click();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    const firstAtStart = structuredClone((await diagnostics(app)).taskStarts[0]!);
    expect(firstAtStart.selections).toMatchObject([
      { purpose: "text", selection: DETERMINISTIC_SELECTION },
      { purpose: "speech", selection: DETERMINISTIC_SELECTION },
      { purpose: "visual", selection: IMAGE_SELECTION },
    ]);
    await terminalStatus(page);

    await page.evaluate(async () => {
      await window.onePix.providers.create({
        alias: "Snapshot Drift",
        template_id: "openai-compatible",
      });
    });
    await waitForReady(page);
    await textProvider.selectOption(STAGING_SELECTION_KEY);
    await speechProvider.selectOption(STAGING_SELECTION_KEY);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill("Exact Staging selection.");
    await page.getByRole("button", { name: "Create video" }).click();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(2);

    const afterDrift = await diagnostics(app);
    expect(afterDrift.taskStarts[0]).toEqual(firstAtStart);
    expect(afterDrift.taskStarts[1]?.selections).toMatchObject([
      { purpose: "text", selection: STAGING_SELECTION },
      { purpose: "speech", selection: STAGING_SELECTION },
      { purpose: "visual", selection: IMAGE_SELECTION },
    ]);
    expect(afterDrift.taskStarts[1]?.providerSnapshotId)
      .not.toBe(firstAtStart.providerSnapshotId);
    for (const start of afterDrift.taskStarts) {
      expect(start.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
      expect(start.providerSnapshotId.slice("provider_snapshot_".length))
        .toMatch(/^[a-f0-9]{64}$/u);
      expect(Object.keys(start).sort()).toEqual([
        "mode",
        "pipelineId",
        "pipelineVersion",
        "providerSnapshotId",
        "selections",
        "speechMode",
        "taskId",
        "visualProvider",
      ]);
      for (const selection of start.selections) {
        expect(Object.keys(selection).sort()).toEqual(["purpose", "selection"]);
        expect(Object.keys(selection.selection).sort()).toEqual([
          "model_id",
          "profile_id",
          "provider_id",
        ]);
      }
    }
  } finally {
    await electronApp?.close().catch(() => undefined);
  }
});
