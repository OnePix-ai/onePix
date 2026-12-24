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
const PRESENTER_SELECTION = {
  model_id: "wan2.7-image",
  profile_id: "provider_profile_00000000000000000000000001",
  provider_id: "dashscope",
} as const;
const VIDEO_SELECTION = {
  model_id: "wan2.7-r2v-2026-06-12",
  profile_id: "provider_profile_00000000000000000000000002",
  provider_id: "dashscope",
} as const;
const optionKey = (selection: {
  readonly model_id: string;
  readonly profile_id: string;
  readonly provider_id: string;
}) => JSON.stringify([
  selection.profile_id,
  selection.provider_id,
  selection.model_id,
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
      readonly selection: {
        readonly model_id: string;
        readonly profile_id: string;
        readonly provider_id: string;
      };
    }[];
    readonly speechMode: string;
    readonly taskId: string;
    readonly visualProvider: string | null;
    readonly voiceId?: string | undefined;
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

async function operationCount(profilePath: string, operation: string): Promise<number> {
  return (await capabilityAudit(profilePath)).filter(
    (entry) => entry.operation === operation,
  ).length;
}

async function waitForAvatar(page: Page): Promise<void> {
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
  const selectCharacter = page.getByRole("button", { name: "Select character" });
  await expect(selectCharacter).toBeVisible();
  await expect(selectCharacter).toBeEnabled();
  for (const [name, selection] of [
    ["Narration provider", DETERMINISTIC_SELECTION],
    ["Create video provider", VIDEO_SELECTION],
    ["Speech", DETERMINISTIC_SELECTION],
  ] as const) {
    const capability = page.getByRole("combobox", { name });
    await capability.selectOption(optionKey(selection));
    await expect(capability).toHaveValue(optionKey(selection));
  }
}

async function selectRole(page: Page, role: "character" | "product"): Promise<void> {
  const picker = page.locator(".role-picker").filter({
    has: page.getByRole("button", { name: `Select ${role}` }),
  });
  await picker.getByRole("button", { name: `Select ${role}` }).click();
  await expect(picker.getByText("Selected", { exact: true })).toBeVisible();
}

async function useMode(page: Page, mode: "Custom" | "Product"): Promise<void> {
  const button = page.getByRole("button", { name: mode, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  if (mode === "Product") {
    const capability = page.getByRole("combobox", { name: "Character provider" });
    await capability.selectOption(optionKey(PRESENTER_SELECTION));
    await expect(capability).toHaveValue(optionKey(PRESENTER_SELECTION));
  }
}

async function replaceText(page: Page, name: string, value: string): Promise<void> {
  const field = page.getByRole("textbox", { name, exact: true });
  await field.clear();
  await field.fill(value);
}

async function terminalStatus(page: Page, timeout = 120_000): Promise<string> {
  await expect.poll(
    () => page.locator(".task-status").textContent(),
    { timeout },
  ).toMatch(/^(?:Cancelled|Completed|Failed)$/u);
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
  readonly activityInOutputPanel: boolean;
  readonly blankMain: boolean;
  readonly clippedControls: string[];
  readonly overflow: boolean;
  readonly sourceModeOverlap: boolean;
}> {
  return page.evaluate(() => {
    const activity = document.querySelector<HTMLElement>(
      ".task-activity-card, .task-run-panel",
    );
    const source = document.querySelector(".source-type-control")?.getBoundingClientRect();
    const mode = document.querySelector('[aria-label="Avatar mode"]')?.getBoundingClientRect();
    const main = document.querySelector("main")?.getBoundingClientRect();
    const clippedControls = [...document.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, video",
    )].flatMap((control) => {
      // Closed disclosure content can retain layout geometry without being visible.
      // Inspect every ancestor so an inner summary cannot escape an outer fold.
      for (let ancestor: HTMLElement | null = control; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor instanceof HTMLDetailsElement && !ancestor.open &&
          !ancestor.querySelector(":scope > summary")?.contains(control)) return [];
      }
      const box = control.getBoundingClientRect();
      // The closed DSH drawer stays mounted to the left of the viewport.
      // A partially visible or interactive control must still fail this check.
      if (box.right <= 0 && control.closest('[inert] [data-slot="sidebar"]') &&
        getComputedStyle(control).visibility === "hidden") return [];
      return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5
        ? [control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName]
        : [];
    });
    const overlap = source !== undefined && mode !== undefined &&
      source.left < mode.right && source.right > mode.left &&
      source.top < mode.bottom && source.bottom > mode.top;
    return {
      activityInOutputPanel:
        activity !== null &&
        activity.closest(".workspace-task-context__output") !== null,
      blankMain: main === undefined || main.width < 100 || main.height < 100,
      clippedControls,
      overflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
      sourceModeOverlap: overlap,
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

test("runs Digital Human product, custom, cancellation, and recovery offline", async ({}, testInfo) => {
  test.setTimeout(480_000);
  let electronApp: ElectronApplication | undefined;
  let flushObservation = async () => {};
  const profilePath = testInfo.outputPath("digital-human-profile");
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
    await page.getByRole("button", { name: "Avatar" }).click();

    await waitForAvatar(page);
    await useMode(page, "Product");
    await selectRole(page, "character");
    await selectRole(page, "product");
    await replaceText(page, "Product name", "OnePix Camera");
    await replaceText(page, "Narration", "A supplied product narration.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 1);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    const exactFirstStart = (await diagnostics(app)).taskStarts.at(-1)!;
    expect(exactFirstStart.providerSnapshotId)
      .toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
    expect(exactFirstStart.providerSnapshotId.slice("provider_snapshot_".length))
      .toMatch(/^[a-f0-9]{64}$/u);
    expect(exactFirstStart).toMatchObject({
      selections: [
        { purpose: "text", selection: DETERMINISTIC_SELECTION },
        { purpose: "speech", selection: DETERMINISTIC_SELECTION },
        { purpose: "presenter", selection: PRESENTER_SELECTION },
        { purpose: "video", selection: VIDEO_SELECTION },
      ],
    });
    expect(await terminalStatus(page)).toBe("Completed");
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await waitForAvatar(page);
    await useMode(page, "Custom");
    await selectRole(page, "character");
    await replaceText(page, "Narration", "A custom avatar narration.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 2);
    await selectGeneratedVersion(page, 2);
    expect(await terminalStatus(page)).toBe("Completed");

    await waitForAvatar(page);
    await useMode(page, "Product");
    await selectRole(page, "character");
    await selectRole(page, "product");
    await replaceText(page, "Product name", "OnePix Lens");
    await replaceText(page, "Narration", "");
    const textCallsBeforeGeneration = await operationCount(profilePath, "text.generate");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 3);
    await selectGeneratedVersion(page, 3);
    expect(await terminalStatus(page)).toBe("Completed");
    expect(await operationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeGeneration);

    const directTts = await page.evaluate(async () => {
      const profile = await window.onePix.providers.create({
        alias: "Digital narration",
        model_ids: ["chatterbox"],
        template_id: "chatterbox-local",
      });
      await window.onePix.providers.update({
        enabled: true,
        profile_id: profile.profile_id,
      });
      return {
        model_id: "chatterbox",
        profile_id: profile.profile_id,
        provider_id: "chatterbox-local",
      };
    });
    await expect.poll(async () => {
      const catalog = await page.evaluate(() => window.onePix.providers.capabilityCatalog());
      return catalog.entries.some((entry) =>
        entry.capability === "speech" &&
        entry.voice_catalog === "profile-scoped" &&
        entry.profile_id === directTts.profile_id &&
        entry.provider_id === directTts.provider_id &&
        entry.model_id === directTts.model_id
      );
    }).toBe(true);
    await page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    const directTtsRow = page.getByRole("button", { name: /^Digital narration/u });
    await expect(directTtsRow).toBeVisible();
    await directTtsRow.click();
    await page.getByRole("button", { name: "Disable Digital narration" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Disabled");
    await page.getByRole("button", { name: "Enable Digital narration" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");
    await page.locator(".new-task-button").click();
    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await page.getByRole("button", { name: "Avatar" }).click();
    await waitForAvatar(page);
    await useMode(page, "Custom");
    await selectRole(page, "character");
    await replaceText(page, "Narration", "[onepix-fixture-delay-once] Direct voice.");
    const directSpeech = page.getByRole("combobox", { name: "Speech" });
    await directSpeech.selectOption(optionKey(directTts));
    await expect(directSpeech).toHaveValue(optionKey(directTts));
    const directVoice = page.locator('input[aria-label="Voice"]');
    await expect(directVoice).toBeVisible();
    await directVoice.fill("digital-human-voice");
    const startsBeforeDirectVoice = (await diagnostics(app)).taskStarts.length;
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, startsBeforeDirectVoice + 1);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length)
      .toBe(startsBeforeDirectVoice + 1);
    const directVoiceStart = (await diagnostics(app)).taskStarts.at(-1)!;
    expect(directVoiceStart.selections.find(({ purpose }) => purpose === "speech"))
      .toEqual({ purpose: "speech", selection: directTts });
    expect(directVoiceStart.voiceId).toBe("digital-human-voice");
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Cancelled", { timeout: 20_000 });

    await waitForAvatar(page);
    await useMode(page, "Custom");
    await selectRole(page, "character");
    await replaceText(page, "Narration", "[onepix-fixture-delay-once] Cancel avatar.");
    const startsBeforeCancel = (await diagnostics(app)).taskStarts.length;
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, startsBeforeCancel + 1);
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length)
      .toBe(startsBeforeCancel + 1);
    await selectGeneratedVersion(page, 2);
    const cancelTaskId = (await diagnostics(app)).taskStarts.at(-1)!.taskId;
    await waitForStage(profilePath, cancelTaskId, "generate_talking_video");
    await page.getByRole("button", { name: "Cancel task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Cancelled", { timeout: 20_000 });

    await waitForAvatar(page);
    await useMode(page, "Custom");
    await selectRole(page, "character");
    await replaceText(page, "Narration", "[onepix-fixture-delay-once] Resume avatar.");
    const startsBeforeCrash = (await diagnostics(app)).taskStarts.length;
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, startsBeforeCrash + 1);
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length)
      .toBe(startsBeforeCrash + 1);
    await selectGeneratedVersion(page, 3);
    const crashTaskId = (await diagnostics(app)).taskStarts.at(-1)!.taskId;
    await waitForStage(profilePath, crashTaskId, "generate_talking_video");
    await crashUtility(app);
    await expect(page.locator(".task-status")).toHaveText("Interrupted", {
      timeout: 20_000,
    });
    await expect.poll(async () => (await diagnostics(app)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Completed", { timeout: 120_000 });
    expect(await playableDuration(page)).toBeGreaterThan(0);

    expect(await layoutSnapshot(page)).toEqual({
      activityInOutputPanel: true,
      blankMain: false,
      clippedControls: [],
      overflow: false,
      sourceModeOverlap: false,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    const wideScreenshot = testInfo.outputPath("digital-human-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);
    await page.setViewportSize({ height: 844, width: 390 });
    await expect(page.locator(".workspace-root")).toHaveAttribute("data-viewport", "compact");
    await expect(page.locator('[inert] [data-slot="sidebar"]')).toHaveCSS("visibility", "hidden");
    await expect(page.locator("details.creation-intent")).toHaveCount(0);
    const edit = page.getByRole("button", { name: "Edit and generate again", exact: true });
    await expect(edit).toHaveCount(1);
    await expect(edit).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Content", exact: true })).toBeVisible();
    expect(await layoutSnapshot(page)).toEqual({
      activityInOutputPanel: false,
      blankMain: false,
      clippedControls: [],
      overflow: false,
      sourceModeOverlap: false,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    const compactScreenshot = testInfo.outputPath("digital-human-390x844.png");
    await page.screenshot({ path: compactScreenshot, scale: "css" });
    await expectNonblankScreenshot(compactScreenshot, 390, 844);

    await edit.click();
    const narration = page.getByRole("textbox", { name: "Narration", exact: true });
    await expect(narration).toHaveValue("[onepix-fixture-delay-once] Resume avatar.");
    await expect(page.getByRole("button", { name: "Create", exact: true })).toBeEnabled();
    await expect(page.locator("details.creation-intent")).toHaveCount(0);
    expect(await layoutSnapshot(page)).toEqual({
      activityInOutputPanel: false,
      blankMain: false,
      clippedControls: [],
      overflow: false,
      sourceModeOverlap: false,
    });
    await narration.scrollIntoViewIfNeeded();
    const expandedScreenshot = testInfo.outputPath("digital-human-390x844-edit.png");
    await page.screenshot({ path: expandedScreenshot, scale: "css" });
    await expectNonblankScreenshot(expandedScreenshot, 390, 844);

    const visibleSurface = await page.evaluate(() => [
      document.body.textContent ?? "",
      ...[...document.querySelectorAll<HTMLInputElement>("input")].map(
        (input) => input.value,
      ),
    ].join("\n"));
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);

    const snapshot = await diagnostics(app);
    expect(snapshot.fixtureCapabilities).toBe(true);
    expect(snapshot.fixtureDialogSelections).toBe(8);
    expect(snapshot.windowId).toBe(initialWindow);
    expect(snapshot.taskStarts).toHaveLength(6);
    expect(snapshot.taskStarts.map(({ mode }) => mode)).toEqual([
      "product",
      "custom",
      "product",
      "custom",
      "custom",
      "custom",
    ]);
    for (const [index, start] of snapshot.taskStarts.entries()) {
      expect(start.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
      expect(start.providerSnapshotId.slice("provider_snapshot_".length))
        .toMatch(/^[a-f0-9]{64}$/u);
      const speechSelection = index === 3 ? directTts : DETERMINISTIC_SELECTION;
      expect(start).toMatchObject({
        pipelineId: "digital-human",
        pipelineVersion: "1.0.0",
        selections: [
          { purpose: "text", selection: DETERMINISTIC_SELECTION },
          { purpose: "speech", selection: speechSelection },
          ...(start.mode === "product"
            ? [{ purpose: "presenter", selection: PRESENTER_SELECTION }]
            : []),
          { purpose: "video", selection: VIDEO_SELECTION },
        ],
        speechMode: "direct",
        visualProvider: "dashscope",
      });
      expect(start.voiceId).toBe(
        speechSelection === directTts
          ? "digital-human-voice"
          : "zh-CN-YunjianNeural",
      );
    }
    expect(await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
    )).toBe(1);

    const audit = await capabilityAudit(profilePath);
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every(({ network, paid }) => !network && !paid)).toBe(true);
    expect(new Set(audit.map(({ provider }) => provider))).toEqual(
      new Set(["deterministic"]),
    );
    for (const operation of [
      "image.generate",
      "speech.synthesize",
      "text.generate",
      "video.generate",
    ]) {
      expect(audit.some((entry) => entry.operation === operation)).toBe(true);
    }
  } finally {
    await electronApp?.close().catch(() => undefined);
    await flushObservation();
  }
});
