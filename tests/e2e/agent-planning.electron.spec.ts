import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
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
import { onePixElectronArgs } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const AGENT_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;
const PROVIDER_CONFIGURATION_FAILURE_MARKER =
  "[onepix-agent-fixture-provider-configuration-invalid]";

interface MainDiagnostics {
  readonly activeAgentSubscriptions: number;
  readonly activeBatchSubscriptions: number;
  readonly activeTaskSubscriptions: number;
  readonly taskStarts: readonly {
    readonly providerSnapshotId: string;
    readonly selections: readonly {
      readonly purpose: string;
      readonly selection: typeof AGENT_SELECTION;
    }[];
  }[];
  readonly utilityReady: boolean;
  readonly windowId: number | undefined;
}

interface AgentLayoutSnapshot {
  readonly clippedControls: string[];
  readonly composerFillsWorkspace: boolean;
  readonly controlsOverlap: boolean;
  readonly overlappingControls: string[];
  readonly nestedCards: number;
  readonly overflow: boolean;
  readonly primaryActions: number;
  readonly settingsFirst: boolean;
  readonly summaryChipsContained: boolean;
  readonly toolbarOrder: boolean;
}

interface AgentComposerControlsGeometry {
  readonly attachmentControlsShareRow: boolean;
  readonly controlsFlowFromLeft: boolean;
  readonly focusRingIsInset: boolean;
  readonly skillTagsFlowRight: boolean;
}

interface AgentConversationGeometry {
  readonly composerBottomAnchored: boolean;
  readonly composerAfterLog: boolean;
  readonly latestAtBottom: boolean;
  readonly latestVisible: boolean;
  readonly scrollable: boolean;
  readonly workspaceContained: boolean;
}

interface DurableConversationGeometry {
  readonly composerVisible: boolean;
  readonly historyScrollable: boolean;
  readonly workspaceContained: boolean;
}

interface SkillPopupGeometry {
  readonly composerHeightDelta: number;
  readonly contained: boolean;
  readonly opensAbove: boolean;
  readonly positioned: boolean;
  readonly sharesPickerRoot: boolean;
}

interface ModelSettingsGeometry {
  readonly actionsFullyVisible: boolean;
  readonly composerContained: boolean;
  readonly fieldsScrollable: boolean;
  readonly overflowY: string;
}

test("previews and plays a real video from the global file panel", async ({}, testInfo) => {
  test.setTimeout(60_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-video-preview-profile");
  const workspaceRoot = join(profilePath, "home", ".onepix", "data", "workspace");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  await copyFile(
    join(repositoryRoot, "tests", "fixtures", "media", "input.mp4"),
    join(workspaceRoot, "workspace-video.mp4"),
  );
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
        ONEPIX_AGENT_CREATION_FIXTURE: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);

    await page.getByRole("button", { exact: true, name: "workspace-video.mp4" }).click();
    const preview = page.locator('video[aria-label="workspace-video.mp4"]');
    await expect(preview).toBeVisible();
    await expect(page.getByRole("button", { name: "Reference in Agent context" }))
      .toBeDisabled();
    await expect.poll(() => preview.evaluate((video: HTMLVideoElement) => ({
      duration: Number.isFinite(video.duration) ? Math.round(video.duration * 100) : 0,
      error: video.error?.code ?? 0,
      metadataLoaded: video.readyState >= HTMLMediaElement.HAVE_METADATA,
    })), { timeout: 10_000 }).toEqual({ duration: 100, error: 0, metadataLoaded: true });
    await preview.evaluate(async (video: HTMLVideoElement) => {
      video.muted = true;
      await video.play();
    });
    await expect.poll(() => preview.evaluate((video: HTMLVideoElement) => video.currentTime), {
      timeout: 5_000,
    }).toBeGreaterThan(0);
  } finally {
    await electronApp?.close();
  }
});

test("routes an Agent-created video into durable output controls", async ({}, testInfo) => {
  test.setTimeout(180_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-batch-profile");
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
        ONEPIX_AGENT_CREATION_FIXTURE: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);

    await plan(page, "Create a deterministic launch video.");
    await waitForReview(page, 60_000);
    await page.getByRole("button", { name: /^(?:Approve and run|Approve generation)$/u }).click();

    await expect(page.locator(".task-status")).toHaveText("Completed", { timeout: 90_000 });
    expect(await stressedTaskStatusHeight(page)).toBeLessThanOrEqual(30);
    await expect(page.getByLabel("Final video")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save final video" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Export archive" })).toBeEnabled();
    await expect(page.getByText(/Process details/iu)).toBeVisible();
    expect(await durableConversationGeometry(page)).toEqual({
      composerVisible: true,
      historyScrollable: true,
      workspaceContained: true,
    });
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(1);
    const visibleSurface = await page.evaluate(() => document.body.textContent ?? "");
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);
  } finally {
    await electronApp?.close();
  }
});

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

async function durableConversationGeometry(page: Page): Promise<DurableConversationGeometry> {
  return page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>(".workspace-main");
    const timeline = document.querySelector<HTMLElement>(".task-session-timeline");
    const composer = document.querySelector<HTMLElement>(".task-session-composer");
    const turn = timeline?.lastElementChild;
    if (
      workspace === null ||
      timeline === null ||
      composer === null ||
      turn === null ||
      turn === undefined
    ) {
      throw new Error("Durable Agent conversation geometry is unavailable");
    }
    for (let index = 0; index < 12; index += 1) timeline.append(turn.cloneNode(true));
    timeline.scrollTop = timeline.scrollHeight;
    const composerRect = composer.getBoundingClientRect();
    const workspaceRect = workspace.getBoundingClientRect();
    return {
      composerVisible: composerRect.top >= workspaceRect.top - 1 &&
        composerRect.bottom <= workspaceRect.bottom + 1,
      historyScrollable: getComputedStyle(timeline).overflowY === "auto" &&
        timeline.scrollHeight > timeline.clientHeight,
      workspaceContained: workspace.scrollHeight <= workspace.clientHeight + 1,
    };
  });
}

async function stressedTaskStatusHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const source = document.querySelector<HTMLElement>(
      ".workspace-task-context__output .task-status",
    );
    if (source === null) throw new Error("Task status is unavailable");
    const fixture = document.createElement("section");
    fixture.className = "task-run-panel";
    fixture.style.height = "600px";
    fixture.style.position = "fixed";
    fixture.style.visibility = "hidden";
    fixture.append(source.cloneNode(true));
    document.body.append(fixture);
    const height = fixture.firstElementChild?.getBoundingClientRect().height ?? 0;
    fixture.remove();
    return height;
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

async function waitForReady(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(async () => {
    try {
      await window.onePix.health.get();
      return true;
    } catch {
      return false;
    }
  }), { timeout: 20_000 }).toBe(true);
}

async function useEnglish(page: Page): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    name: /^(?:Settings|设置)$/u,
  }).click();
  const language = page.locator(".language-preference__control");
  await language.waitFor();
  await language.selectOption("en-US");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
  await page.locator(".new-task-button").click();
}

async function enterAgent(page: Page): Promise<void> {
  const manualParameters = page.getByRole("switch", { name: "Manual parameters" });
  if (await manualParameters.getAttribute("aria-checked") === "true") {
    await manualParameters.click();
  }
  await expect(manualParameters).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("textbox", {
    name: "Describe what you want to create",
  })).toBeVisible();
}

async function plan(page: Page, goal: string): Promise<void> {
  const input = page.getByRole("textbox", { name: "Describe what you want to create" });
  await input.fill(goal);
  await page.getByRole("button", {
    exact: true,
    name: /^(?:Generate plan|Start)$/u,
  }).click();
}

async function waitForReview(page: Page, timeout = 20_000): Promise<void> {
  await expect(page.getByRole("heading", { name: "Plan review" }).last()).toBeVisible({
    timeout,
  });
  await expect(page.getByRole("button", {
    name: /^(?:Approve and run|Approve generation)$/u,
  })).toBeEnabled();
}

async function agentLayoutSnapshot(page: Page): Promise<AgentLayoutSnapshot> {
  return page.evaluate(() => {
    const rendered = (element: Element): element is HTMLElement => {
      const node = element as HTMLElement;
      const style = window.getComputedStyle(node);
      const rawBox = node.getBoundingClientRect();
      return style.visibility !== "hidden" &&
        style.display !== "none" &&
        rawBox.width > 0 &&
        rawBox.height > 0;
    };
    const visibleBox = (element: Element): DOMRect | undefined => {
      if (!rendered(element)) return undefined;
      const node = element as HTMLElement;
      const rawBox = node.getBoundingClientRect();
      let { bottom, left, right, top } = rawBox;
      for (let ancestor = node.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
        const ancestorStyle = window.getComputedStyle(ancestor);
        const ancestorBox = ancestor.getBoundingClientRect();
        if (/^(?:auto|clip|hidden|scroll)$/u.test(ancestorStyle.overflowX)) {
          left = Math.max(left, ancestorBox.left);
          right = Math.min(right, ancestorBox.right);
        }
        if (/^(?:auto|clip|hidden|scroll)$/u.test(ancestorStyle.overflowY)) {
          top = Math.max(top, ancestorBox.top);
          bottom = Math.min(bottom, ancestorBox.bottom);
        }
        if (right - left <= 0 || bottom - top <= 0) return undefined;
      }
      return new DOMRect(left, top, right - left, bottom - top);
    };
    const controls = [...document.querySelectorAll<HTMLElement>("button, input, select, textarea")]
      .flatMap((control) => {
        const box = visibleBox(control);
        return box === undefined ? [] : [{ box, control }];
      });
    const clippedControls = controls.flatMap(({ control }) => {
      const box = control.getBoundingClientRect();
      return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5
        ? [control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName]
        : [];
    });
    const controlLabel = (control: HTMLElement): string =>
      control.getAttribute("aria-label") ?? control.textContent?.trim() ?? control.tagName;
    const overlappingControls = controls.flatMap(({ box: first, control }, index) =>
      controls.slice(index + 1).flatMap(({ box: second, control: candidate }) => {
        const overlapWidth = Math.min(first.right, second.right) - Math.max(first.left, second.left);
        const overlapHeight = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
        return overlapWidth > 2 && overlapHeight > 2
          ? [`${controlLabel(control)} <> ${controlLabel(candidate)}`]
          : [];
      })
    );
    return {
      clippedControls,
      composerFillsWorkspace: (() => {
        const workspace = document.querySelector(".agent-planning-workspace")
          ?.getBoundingClientRect();
        const composer = document.querySelector(".agent-composer")?.getBoundingClientRect();
        return workspace !== undefined && composer !== undefined &&
          Math.abs(workspace.width - composer.width) <= 1;
      })(),
      controlsOverlap: overlappingControls.length > 0,
      overlappingControls,
      nestedCards: document.querySelectorAll(".agent-plan-review .task-card, .task-card .task-card")
        .length,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      primaryActions: [...document.querySelectorAll(".agent-planning-workspace .action-button")]
        .filter(rendered).length,
      settingsFirst: document.querySelector(".agent-composer__body")?.firstElementChild
        ?.classList.contains("new-task-settings") === true,
      summaryChipsContained: [...document.querySelectorAll<HTMLElement>(
        ".collapsible-settings__chips",
      )].every((chips) => chips.scrollWidth <= chips.clientWidth + 1),
      toolbarOrder: (() => {
        const toolbar = document.querySelector(".agent-composer-toolbar");
        const labels = [...(toolbar?.querySelectorAll("button") ?? [])]
          .map((button) => button.textContent?.trim());
        return labels[0] === "Add context" && labels[1] === "Add skill";
      })(),
    };
  });
}

async function agentConversationGeometry(page: Page): Promise<AgentConversationGeometry> {
  return page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>(
      ".agent-planning-workspace--conversation",
    );
    const log = document.querySelector<HTMLElement>(".agent-conversation");
    const composer = document.querySelector<HTMLElement>(".agent-composer");
    const taskContent = workspace?.closest<HTMLElement>(".task-content");
    const workbench = workspace?.closest<HTMLElement>(".workbench-band");
    const workspaceMain = workspace?.closest<HTMLElement>(".workspace-main");
    const latest = log?.lastElementChild;
    if (
      workspace === null ||
      log === null ||
      composer === null ||
      taskContent === null ||
      taskContent === undefined ||
      workbench === null ||
      workbench === undefined ||
      workspaceMain === null ||
      workspaceMain === undefined ||
      latest === null ||
      latest === undefined
    ) {
      throw new Error("Agent conversation geometry is unavailable");
    }
    const taskContentStyle = getComputedStyle(taskContent);
    const taskContentBottom = taskContent.getBoundingClientRect().bottom -
      Number.parseFloat(taskContentStyle.paddingBottom);
    return {
      composerBottomAnchored:
        Math.abs(composer.getBoundingClientRect().bottom - taskContentBottom) <= 2 &&
        Math.abs(
          workbench.getBoundingClientRect().bottom -
            workspaceMain.getBoundingClientRect().bottom,
        ) <= 2,
      composerAfterLog: Boolean(
        log.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      latestAtBottom: Math.abs(log.scrollHeight - log.clientHeight - log.scrollTop) <= 2,
      latestVisible: latest.getBoundingClientRect().bottom <=
        log.getBoundingClientRect().bottom + 1,
      scrollable: getComputedStyle(log).overflowY === "auto",
      workspaceContained: workspace.scrollWidth <= workspace.clientWidth + 1,
    };
  });
}

async function agentComposerControlsGeometry(
  page: Page,
): Promise<AgentComposerControlsGeometry> {
  return page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>(".agent-composer-toolbar");
    const context = document.querySelector<HTMLElement>(
      ".agent-composer-toolbar > .agent-attachment-button",
    );
    const skill = document.querySelector<HTMLElement>(
      '.agent-skill-picker > button[aria-haspopup="dialog"]',
    );
    const goal = document.querySelector<HTMLTextAreaElement>("#agent-goal");
    const tags = [...document.querySelectorAll<HTMLElement>(".agent-skill-tag")];
    if (toolbar === null || context === null || skill === null || goal === null) {
      throw new Error("Agent composer control geometry is unavailable");
    }
    const toolbarRect = toolbar.getBoundingClientRect();
    const contextRect = context.getBoundingClientRect();
    const skillRect = skill.getBoundingClientRect();
    const tagRects = tags.map((tag) => tag.getBoundingClientRect());
    const focusStyle = getComputedStyle(goal);
    return {
      attachmentControlsShareRow: Math.abs(contextRect.top - skillRect.top) <= 1,
      controlsFlowFromLeft: Math.abs(contextRect.left - toolbarRect.left) <= 1 &&
        skillRect.left >= contextRect.right && skillRect.left - contextRect.right <= 14,
      focusRingIsInset: focusStyle.outlineStyle === "none" &&
        focusStyle.boxShadow.includes("inset"),
      skillTagsFlowRight: tagRects.length >= 2 && tagRects.every((rect, index) => {
        if (index === 0) return rect.left >= skillRect.right;
        const previous = tagRects[index - 1]!;
        return Math.abs(rect.top - previous.top) <= 1 && rect.left >= previous.right;
      }),
    };
  });
}

async function skillPopupGeometry(
  page: Page,
  composerHeightBefore: number,
): Promise<SkillPopupGeometry> {
  return page.evaluate((before) => {
    const composer = document.querySelector<HTMLElement>(".agent-composer");
    const popup = document.querySelector<HTMLElement>(".agent-skill-picker__popup");
    const trigger = document.querySelector<HTMLElement>(
      '.agent-skill-picker > button[aria-haspopup="dialog"]',
    );
    if (composer === null || popup === null || trigger === null) {
      throw new Error("Agent skill popup geometry is unavailable");
    }
    const rect = popup.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    return {
      composerHeightDelta: Math.abs(composer.getBoundingClientRect().height - before),
      contained: rect.left >= -0.5 && rect.right <= window.innerWidth + 0.5 &&
        rect.top >= -0.5 && rect.bottom <= window.innerHeight + 0.5,
      opensAbove: rect.bottom <= triggerRect.top + 0.5,
      positioned: getComputedStyle(popup).position === "fixed",
      sharesPickerRoot: popup.closest(".agent-skill-picker") ===
        trigger.closest(".agent-skill-picker"),
    };
  }, composerHeightBefore);
}

async function modelSettingsGeometry(page: Page): Promise<ModelSettingsGeometry> {
  return page.evaluate(() => {
    const actions = document.querySelector<HTMLElement>(".agent-planning-actions");
    const composer = document.querySelector<HTMLElement>(".agent-composer");
    const fields = document.querySelector<HTMLElement>(".agent-model-settings__fields");
    if (actions === null || composer === null || fields === null) {
      throw new Error("Agent model settings geometry is unavailable");
    }
    const actionRect = actions.getBoundingClientRect();
    const composerRect = composer.getBoundingClientRect();
    return {
      actionsFullyVisible: actionRect.top >= -0.5 && actionRect.bottom <= window.innerHeight + 0.5,
      composerContained: composerRect.top >= -0.5 &&
        composerRect.bottom <= window.innerHeight + 0.5,
      fieldsScrollable: fields.scrollHeight > fields.clientHeight,
      overflowY: getComputedStyle(fields).overflowY,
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

test("keeps an Agent planning fallback visible without blanking the renderer", async ({}, testInfo) => {
  test.setTimeout(120_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-provider-configuration-failure-profile");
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
        ONEPIX_AGENT_CREATION_FIXTURE: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    const rendererErrors: string[] = [];
    page.on("pageerror", (error) => rendererErrors.push(error.message));
    await page.waitForLoadState("domcontentloaded");
    await page.setViewportSize({ height: 800, width: 1280 });
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);

    await plan(
      page,
      `${PROVIDER_CONFIGURATION_FAILURE_MARKER} Create a diagnostic launch video.`,
    );
    const agentReply = page.locator(".task-session-assistant-bubble").last();
    await expect(agentReply.getByText(/Process details/iu)).toBeVisible({ timeout: 20_000 });
    await expect(agentReply.getByRole("alert")).toContainText(
      "provider_configuration_invalid",
    );
    await expect(page.locator(".task-session-route > .inline-error")).toHaveCount(0);
    await expect(page.getByRole("textbox", {
      name: "Message",
    })).toBeEnabled();
    await expect(page.locator("#root")).not.toBeEmpty();
    expect(rendererErrors).toEqual([]);

    const screenshot = testInfo.outputPath("agent-provider-configuration-failure.png");
    await page.screenshot({ path: screenshot, scale: "css" });
    await expectNonblankScreenshot(screenshot, 1280, 800);
  } finally {
    await electronApp?.close();
  }
});

test.skip("legacy inline Agent layout is superseded by durable task conversations", async ({}, testInfo) => {
  test.setTimeout(360_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-planning-profile");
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
        ONEPIX_AGENT_CREATION_FIXTURE: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await page.setViewportSize({ height: 800, width: 1280 });
    await waitForReady(page);
    const initialWindow = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.id,
    );

    await enterAgent(page);
    await expect(page.getByText("Agent planning unavailable")).toHaveCount(0);
    await expect(page.getByText("What would you like to create?")).toHaveCount(0);
    await expect(page.getByLabel("Prompt suggestions")).toHaveCount(0);
    await expect(page.getByRole("log", { name: "Agent conversation" })).toHaveCount(0);
    const wideComposerHeight = await page.locator(".agent-composer").evaluate((composer) =>
      composer.getBoundingClientRect().height
    );
    await page.getByRole("button", { name: "Add skill" }).click();
    const skillPicker = page.getByRole("dialog", { name: "Skill picker" });
    await expect(skillPicker).toBeVisible();
    expect(await skillPopupGeometry(page, wideComposerHeight)).toEqual({
      composerHeightDelta: 0,
      contained: true,
      opensAbove: true,
      positioned: true,
      sharesPickerRoot: false,
    });
    await skillPicker.getByRole("checkbox", { name: /digital-human/iu }).click();
    await skillPicker.getByRole("checkbox", { name: /script-to-video/iu }).click();
    await skillPicker.getByRole("button", { name: "Close" }).click();
    await expect(skillPicker).toHaveCount(0);
    const selectedSkill = page.getByText(/script-to-video · 1\.0\.0/iu);
    await expect(selectedSkill).toBeVisible();
    expect(await selectedSkill.locator("..").evaluate((tag) =>
      tag.getBoundingClientRect().height
    )).toBeLessThanOrEqual(26);
    await page.getByRole("textbox", { name: "Describe what you want to create" }).focus();
    expect(await agentComposerControlsGeometry(page)).toEqual({
      attachmentControlsShareRow: true,
      controlsFlowFromLeft: true,
      focusRingIsInset: true,
      skillTagsFlowRight: true,
    });

    await page.setViewportSize({ height: 600, width: 390 });
    const compactComposerHeight = await page.locator(".agent-composer").evaluate((composer) =>
      composer.getBoundingClientRect().height
    );
    await page.getByRole("button", { name: "Add skill" }).click();
    await expect(skillPicker).toBeVisible();
    expect(await skillPopupGeometry(page, compactComposerHeight)).toEqual({
      composerHeightDelta: 0,
      contained: true,
      opensAbove: true,
      positioned: true,
      sharesPickerRoot: false,
    });
    await skillPicker.getByRole("button", { name: "Close" }).click();
    await expect(skillPicker).toHaveCount(0);
    await page.setViewportSize({ height: 800, width: 1280 });

    await page.getByRole("button", { name: "Model settings" }).click();
    expect(await modelSettingsGeometry(page)).toEqual({
      actionsFullyVisible: true,
      composerContained: true,
      fieldsScrollable: true,
      overflowY: "auto",
    });
    await page.getByRole("button", { name: "Model settings" }).click();

    await page.setViewportSize({ height: 600, width: 390 });
    await page.getByRole("button", { name: "Task settings" }).click();
    await page.getByRole("button", { name: "Model settings" }).click();
    expect(await modelSettingsGeometry(page)).toEqual({
      actionsFullyVisible: true,
      composerContained: true,
      fieldsScrollable: true,
      overflowY: "auto",
    });
    await page.getByRole("button", { name: "Model settings" }).click();
    await page.getByRole("button", { name: "Task settings" }).click();
    await page.setViewportSize({ height: 800, width: 1280 });

    await plan(page, "[onepix-agent-fixture-delay] Cancel this local plan.");
    const pendingConversation = page.getByRole("log", { name: "Agent conversation" });
    await expect(pendingConversation.getByRole("article", { name: "You" }).last())
      .toContainText("Cancel this local plan.");
    await expect(pendingConversation.getByRole("article", { name: "Agent" }).last())
      .toContainText("Planning");
    expect(await agentConversationGeometry(page)).toEqual({
      composerBottomAnchored: true,
      composerAfterLog: true,
      latestAtBottom: true,
      latestVisible: true,
      scrollable: true,
      workspaceContained: true,
    });
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByText("Planning cancelled")).toBeVisible({ timeout: 20_000 });

    await plan(page, "Create a concise deterministic launch video.");
    await waitForReview(page);
    expect(await agentConversationGeometry(page)).toEqual({
      composerBottomAnchored: true,
      composerAfterLog: true,
      latestAtBottom: true,
      latestVisible: true,
      scrollable: true,
      workspaceContained: true,
    });
    expect(await agentLayoutSnapshot(page)).toEqual({
      clippedControls: [],
      composerFillsWorkspace: true,
      controlsOverlap: false,
      overlappingControls: [],
      nestedCards: 0,
      overflow: false,
      primaryActions: 1,
      settingsFirst: true,
      summaryChipsContained: true,
      toolbarOrder: true,
    });
    await expect.poll(() => page.evaluate(async () =>
      (await window.onePix.agent.current()).session?.selected_skills ?? []
    )).toContainEqual({ id: "script-to-video", version: "1.0.0" });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(/chat history/iu)).toHaveCount(0);

    await page.getByRole("button", { name: "Revise" }).click();
    const goal = page.getByRole("textbox", { name: "Describe what you want to create" });
    await expect(goal).toBeFocused();
    await page.getByRole("button", { exact: true, name: "Start" }).click();
    await waitForReview(page);
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText("Plan rejected").last()).toBeVisible();

    await plan(page, "Create the recoverable deterministic launch video.");
    await waitForReview(page);
    const wideScreenshot = testInfo.outputPath("agent-planning-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);
    await expect(page.getByRole("heading", { name: "Plan review" })).toHaveCount(3);
    await expect(page.getByText(/^Production —/u)).toHaveCount(9);
    await expect(page.getByText(AGENT_SELECTION.profile_id, { exact: true }))
      .toHaveCount(9);

    await app.evaluate(() => {
      process.env.ONEPIX_E2E_AGENT_CATALOG_DRIFT = "1";
    });
    await crashUtility(app);
    await expect.poll(async () => (await diagnostics(app)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await waitForReady(page);
    await expect.poll(async () => (await diagnostics(app)).activeAgentSubscriptions).toBe(1);
    const recoveryAgentArticle = page.getByRole("log", { name: "Agent conversation" })
      .getByRole("article", { name: "Agent" }).last();
    const recoveryAlert = recoveryAgentArticle.getByRole("alert");
    await expect(recoveryAlert).toContainText("Session recovery failed", {
      timeout: 20_000,
    });
    await expect(recoveryAlert).toContainText("the task context changed");
    await expect(recoveryAlert).toContainText("stale_context");
    await expect(recoveryAgentArticle.getByText("Plan needs revision", { exact: true }))
      .toHaveCount(0);
    await expect(recoveryAgentArticle.getByRole("heading", { name: "Plan review" }))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve and run" }))
      .toHaveCount(0);
    const recoveredSessionId = await page.evaluate(async () => {
      const session = (await window.onePix.agent.current()).session;
      if (session === null) throw new Error("Recovered Agent session is unavailable");
      return session.agent_session_id;
    });
    const authoritativeRejection = await page.evaluate(async () => {
      const current = await window.onePix.agent.current();
      const session = current.session;
      const summary = session?.plan;
      if (session === null || summary === undefined) {
        throw new Error("Reviewed Agent session is unavailable");
      }
      try {
        await window.onePix.agent.approveAndStart({
          agent_session_id: session.agent_session_id,
          approval_id: `approval-${summary.plan_id}-${String(session.revision)}`,
          budget: summary.budget,
          bundle_digest: summary.bundle_digest,
          context_digest: summary.context_digest,
          decision: "approved",
          owner_token: session.owner_token,
          plan_id: summary.plan_id,
          schema_version: 1,
        });
        return { accepted: true };
      } catch {
        return { accepted: false };
      }
    });
    expect(authoritativeRejection).toEqual({ accepted: false });
    await expect(recoveryAlert).toContainText("stale_context");
    await expect(recoveryAgentArticle.getByText("Plan needs revision", { exact: true }))
      .toHaveCount(0);
    expect((await diagnostics(app)).taskStarts).toHaveLength(0);

    await app.evaluate(() => {
      delete process.env.ONEPIX_E2E_AGENT_CATALOG_DRIFT;
    });
    await crashUtility(app);
    await expect.poll(async () => (await diagnostics(app)).utilityReady, {
      timeout: 20_000,
    }).toBe(true);
    await waitForReady(page);
    await expect(page.getByRole("button", { exact: true, name: "Start" })).toBeEnabled();
    await page.getByRole("button", { exact: true, name: "Start" }).click();
    await expect.poll(async () =>
      (await page.evaluate(async () => window.onePix.agent.current())).session?.agent_session_id
    ).not.toBe(recoveredSessionId);
    await waitForReview(page);
    await expect(page.getByRole("heading", { name: "Plan review" })).toHaveCount(3);
    await expect(page.getByText(/^Production —/u)).toHaveCount(9);
    await expect(page.getByText(AGENT_SELECTION.profile_id, { exact: true }))
      .toHaveCount(9);
    await expect.poll(async () => (await diagnostics(app)).activeAgentSubscriptions).toBe(1);

    await page.setViewportSize({ height: 844, width: 390 });
    expect(await agentLayoutSnapshot(page)).toEqual({
      clippedControls: [],
      composerFillsWorkspace: true,
      controlsOverlap: false,
      overlappingControls: [],
      nestedCards: 0,
      overflow: false,
      primaryActions: 1,
      settingsFirst: true,
      summaryChipsContained: true,
      toolbarOrder: true,
    });
    const compactScreenshot = testInfo.outputPath("agent-planning-390x844.png");
    await page.screenshot({ path: compactScreenshot, scale: "css" });
    await expectNonblankScreenshot(compactScreenshot, 390, 844);

    await page.getByRole("button", { name: "Approve and run" }).click();
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length, {
      timeout: 30_000,
    }).toBe(1);
    const exactStart = (await diagnostics(app)).taskStarts.at(-1)!;
    expect(exactStart.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
    expect(exactStart.providerSnapshotId.slice("provider_snapshot_".length))
      .toMatch(/^[a-f0-9]{64}$/u);
    expect(exactStart).toMatchObject({
      selections: [
        { purpose: "text", selection: AGENT_SELECTION },
        { purpose: "speech", selection: AGENT_SELECTION },
        { purpose: "visual", selection: AGENT_SELECTION },
      ],
    });
    await expect(page.getByLabel("Task activity")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("log", { name: "Agent conversation" })
      .getByLabel("Task activity")).toBeVisible();
    await expect(page.locator(".task-activity-card--completed")).toBeVisible({ timeout: 75_000 });
    expect(await agentConversationGeometry(page)).toEqual({
      composerBottomAnchored: true,
      composerAfterLog: true,
      latestAtBottom: true,
      latestVisible: true,
      scrollable: true,
      workspaceContained: true,
    });
    expect((await diagnostics(app)).windowId).toBe(initialWindow);
    expect(
      await app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length,
      ),
    ).toBe(1);

    const visibleSurface = await page.evaluate(() => document.body.textContent ?? "");
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);

    await page.setViewportSize({ height: 800, width: 1280 });
    await page.getByTestId("configuration-nav").getByRole("button", {
      name: "Settings",
    }).click();
    const language = page.locator(".language-preference__control");
    await language.selectOption("zh-CN");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.locator(".new-task-button").click();
    await expect(page.getByRole("log", { name: "Agent 对话" })).toHaveCount(0);
    await expect(page.getByText("Create the recoverable deterministic launch video."))
      .toHaveCount(0);
    const addSkillChinese = page.getByRole("button", { name: "添加技能" });
    await expect(addSkillChinese).toBeVisible();
    await addSkillChinese.click();
    const chinesePicker = page.getByRole("dialog", { name: "技能选择" });
    await expect(chinesePicker).toBeVisible();
    expect(await chinesePicker.textContent()).not.toMatch(/Skill/iu);
  } finally {
    await electronApp?.close();
  }
});

test("keeps Direct creation available when Agent planning has no provider", async ({}, testInfo) => {
  test.setTimeout(120_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-unavailable-profile");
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
      env: { ...process.env, ONEPIX_E2E_TEST_MODE: "1" },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);
    const start = page.getByRole("button", { exact: true, name: "Start" });
    await expect(start).toBeDisabled();
    await expect(page.getByText("Agent planning unavailable")).toBeVisible();
    await expect(page.locator("#root")).not.toBeEmpty();
    await page.getByRole("switch", { name: "Manual parameters" }).click();
    await expect(page.getByRole("group", { name: "Source type" })).toBeVisible();
  } finally {
    await electronApp?.close();
  }
});
