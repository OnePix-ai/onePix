import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { PNG } from "pngjs";
import { observeElectronProcess, onePixElectronArgs, waitForInitializedTask } from "./support/onepix-electron-launch.js";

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
const NAMED_LLM_MODEL_ID = "ollama-e2e-model";

interface LayoutSnapshot {
  readonly actionVisible: boolean;
  readonly activityInOutputPanel: boolean;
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

async function listenNamedLlmFixture(): Promise<{
  readonly operations: readonly string[];
  readonly origin: string;
  readonly requests: readonly { readonly route: string; readonly body: string }[];
  close(): Promise<void>;
}> {
  const operations: string[] = [];
  const requests: { route: string; body: string }[] = [];
  const server: Server = createServer(async (request, response) => {
    const observed = { route: `${request.method ?? ""} ${request.url ?? ""}`, body: "" };
    requests.push(observed);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > 64 * 1024) {
        request.destroy();
        return;
      }
      chunks.push(bytes);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    observed.body = body;
    const operation = [
      "STANDARD_NARRATIONS_V1",
      "STANDARD_TITLE_V1",
      "STANDARD_VISUAL_PROMPTS_V1",
    ].find((candidate) => body.includes(candidate));
    if (operation === undefined) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Unknown fixture operation" } }));
      return;
    }
    operations.push(operation);
    const content = operation === "STANDARD_NARRATIONS_V1"
      ? JSON.stringify(["Named local narration"])
      : operation === "STANDARD_VISUAL_PROMPTS_V1"
        ? JSON.stringify([Array.from(
            { length: 30 },
            (_, index) => `named${String(index + 1)}`,
          ).join(" ")])
        : "Named local title";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        index: 0,
        message: { content, role: "assistant" },
      }],
      model: NAMED_LLM_MODEL_ID,
      usage: { completion_tokens: 3, prompt_tokens: 4, total_tokens: 7 },
    }));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Named LLM fixture has no TCP address");
  }
  return {
    close: () => new Promise<void>((resolveClose, rejectClose) =>
      server.close((error) => error === undefined ? resolveClose() : rejectClose(error))
    ),
    operations,
    origin: `http://127.0.0.1:${address.port}`,
    requests,
  };
}

async function launchNamedLlmApp(profilePath: string): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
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
      ONEPIX_PROVIDER_TASK_FIXTURES: "1",
      ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
      ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC: "1",
    },
    timeout: 20_000,
  });
  const page = await app.firstWindow({ timeout: 20_000 });
  await page.waitForLoadState("domcontentloaded");
  await useEnglish(page);
  await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
  await waitForReady(page);
  return { app, page };
}

async function waitForReady(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(async () => {
    try {
      await window.onePix.health.get();
      return true;
    } catch {
      return false;
    }
  })).toBe(true);
  await expect
    .poll(() => page.getByRole("combobox", { name: "Rendering style" }).locator("option").count())
    .toBeGreaterThan(0);
  await expect(page.getByRole("button", { exact: true, name: "Create" })).toBeEnabled();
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
  await page.locator(".new-task-button").click();
}

async function playableDuration(page: Page): Promise<number> {
  const video = page.locator(
    'video[aria-label="Completed video"], video[aria-label="Final video"]',
  );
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
  await page.locator(
    ".quick-create-actions .action-button, .task-session-composer-actions .action-button",
  ).first()
    .scrollIntoViewIfNeeded();
  return page.evaluate(() => {
    const activity = document.querySelector<HTMLElement>(
      ".task-activity-card, .task-run-panel",
    );
    const action = document.querySelector<HTMLButtonElement>(
      ".quick-create-actions .action-button, .task-session-composer-actions .action-button",
    );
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
      activityInOutputPanel:
        activity !== null &&
        activity.closest(".workspace-task-context__output") !== null,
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

async function editAndGenerateAgain(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Edit and generate again" }).click();
  await waitForReady(page);
}

async function selectGeneratedVersion(page: Page, ordinal: number): Promise<void> {
  const versions = page.getByRole("combobox", { name: "Select generated version" });
  await expect(versions.getByRole("option", { name: `Version ${String(ordinal)}` }))
    .toBeAttached();
  await versions.selectOption({ label: `Version ${String(ordinal)}` });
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

test("runs Quick Create through the production desktop pipeline", async ({}, testInfo) => {
  // Allow four sequential creations, including intentional failure, cancellation, and crash recovery.
  test.setTimeout(360_000);
  let electronApp: ElectronApplication | undefined;
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  let processExit: { code: number | null; signal: string | null } | undefined;
  const profilePath = testInfo.outputPath("quick-create-profile");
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
        ONEPIX_PROVIDER_TASK_FIXTURES: "1",
        ONEPIX_METADATA_FAILURE_FIXTURE: "1",
        ONEPIX_TASK_ADMISSION_OBSERVATION: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
      },
      timeout: 20_000,
    });
    electronApp = app;
    app.process().stderr?.on("data", (chunk: Buffer) => {
      const retained = Buffer.from(chunk).subarray(0, Math.max(0, 65_536 - stderrBytes));
      stderrBytes += retained.length;
      if (retained.length > 0) stderrChunks.push(retained);
    });
    app.process().once("exit", (code, signal) => { processExit = { code, signal }; });
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await waitForReady(page);
    await page.setViewportSize({ height: 800, width: 1280 });
    const browserWindow = await app.browserWindow(page);
    const initialWindow = await browserWindow.evaluate(
      (window: { id: number }) => window.id,
    );
    await browserWindow.dispose();
    expect(await page.evaluate(() => Object.keys(window.onePix).sort())).toEqual([
      "agent",
      "app",
      "batch",
      "cliSkill",
      "health",
      "history",
      "project",
      "providers",
      "resource",
      "searchConnectors",
      "settings",
      "storage",
      "task",
      "taskResources",
      "taskSession",
      "templates",
      "updates",
    ]);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "Production deterministic warning success.",
    );
    await page.getByRole("button", { name: "Select BGM" }).click();
    await expect(page.getByText("bgm.wav")).toBeVisible();
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 1);
    expect(await terminalStatus(page)).toBe("completed");
    expect((await diagnostics(app)).taskStarts.at(-1)).toMatchObject({
      selections: [
        { purpose: "text", selection: DETERMINISTIC_SELECTION },
        { purpose: "speech", selection: DETERMINISTIC_SELECTION },
        { purpose: "visual", selection: IMAGE_SELECTION },
      ],
      visualProvider: "dashscope",
    });
    await expect(page.getByRole("list", { name: "Task warnings" })).toContainText(
      "Some task history could not be saved",
    );
    expect(await playableDuration(page)).toBeGreaterThan(0);

    const wideLayout = await layoutSnapshot(page);
    expect(wideLayout).toMatchObject({
      actionVisible: true,
      activityInOutputPanel: true,
      clippedControls: [],
      overflow: false,
    });
    expect(wideLayout.documentWidth).toBeLessThanOrEqual(wideLayout.clientWidth);
    const wideScreenshot = testInfo.outputPath("quick-create-1280x800.png");
    await page.screenshot({ path: wideScreenshot, scale: "css" });
    await expectNonblankScreenshot(wideScreenshot, 1280, 800);

    await editAndGenerateAgain(page);
    await page.getByRole("button", { name: "Fixed" }).click();
    await expect(page.getByRole("combobox", { name: "Split mode" })).toBeVisible();
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-fail-until-resume] Fixed failure.",
    );
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 2);
    await selectGeneratedVersion(page, 2);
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
    await expect(page.locator(".task-status")).toHaveText("Completed", {
      timeout: 75_000,
    });

    await editAndGenerateAgain(page);
    await page.getByRole("button", { name: "Generate" }).click();
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-delay-once] Cancel and resume.",
    );
    const textCallsBeforeCancel = await capabilityOperationCount(
      profilePath,
      "text.generate",
    );
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 3);
    await expect(page.getByRole("button", { name: "Cancel task" })).toBeVisible();
    await expect
      .poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCancel);
    await page.getByRole("button", { name: "Cancel task" }).click();
    await selectGeneratedVersion(page, 3);
    await expect(page.locator(".task-status")).toHaveText("Cancelled", {
      timeout: 20_000,
    });

    await editAndGenerateAgain(page);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill(
      "[onepix-fixture-delay-once] Interrupt and resume.",
    );
    const textCallsBeforeCrash = await capabilityOperationCount(
      profilePath,
      "text.generate",
    );
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 4);
    await expect
      .poll(() => capabilityOperationCount(profilePath, "text.generate"))
      .toBeGreaterThan(textCallsBeforeCrash);
    await crashUtility(app);
    await selectGeneratedVersion(page, 4);
    await expect(page.locator(".task-status")).toHaveText("Interrupted", {
      timeout: 20_000,
    });
    await expect
      .poll(async () => (await diagnostics(app)).utilityReady, {
        timeout: 20_000,
      })
      .toBe(true);
    await page.getByRole("button", { name: "Resume task" }).click();
    await expect(page.locator(".task-status")).toHaveText("Completed", {
      timeout: 75_000,
    });
    expect(await playableDuration(page)).toBeGreaterThan(0);

    await page.setViewportSize({ height: 844, width: 390 });
    const compactLayout = await layoutSnapshot(page);
    expect(compactLayout).toMatchObject({
      actionVisible: true,
      activityInOutputPanel: false,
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
    const completedOwners = snapshot.taskStarts.filter((_, index) => index !== 2)
      .map(start => start.taskId);
    const ownerIds = resourceManifests.map(path => basename(dirname(path)));
    for (const taskId of completedOwners) expect(ownerIds).toContain(taskId);
    const previewManifests = resourceManifests.filter(path =>
      !snapshot.taskStarts.some(start => basename(dirname(path)) === start.taskId));
    // Initialized packaged Style sources are already validated. Reading and
    // using them must not create a separate representative preview operation.
    expect(previewManifests).toHaveLength(0);
    const manifests = await Promise.all(resourceManifests.map(async path => {
      const manifestText = await readFile(path, "utf8");
      expect(manifestText).not.toMatch(/\/(?:Users|private|tmp)\//u);
      const manifest = JSON.parse(manifestText) as {
        readonly schema_version: number;
        readonly resources: readonly {
          readonly digest: string;
          readonly display_name: string;
          readonly id: string;
          readonly task_id: string;
        }[];
      };
      expect(manifest.schema_version).toBe(1);
      // Current creation also retains task-owned style/source evidence.
      expect(manifest.resources.length).toBeGreaterThan(0);
      expect(new Set(manifest.resources.map(resource => resource.id)).size)
        .toBe(manifest.resources.length);
      for (const resource of manifest.resources) {
        expect(resource.id).toMatch(/^res_[a-z0-9]{26}$/u);
        expect(resource.digest).toMatch(/^[a-f0-9]{64}$/u);
        expect(resource.task_id).toBe(basename(dirname(path)));
      }
      return manifest;
    }));
    const bgmResources = manifests.flatMap(manifest => manifest.resources)
      .filter(resource => resource.display_name === "bgm.wav");
    expect(bgmResources).toHaveLength(1);
    expect(bgmResources[0]?.task_id).toBe(snapshot.taskStarts[0]?.taskId);

    const auditText = await readFile(
      join(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-capability-audit.jsonl"),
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
        "home",
        ".onepix",
        "data",
        "tasks",
        snapshot.taskStarts[0]!.taskId,
        "artifacts.json",
      ),
      "utf8",
    )) as { readonly artifacts: readonly { readonly kind: string }[] };
    expect(new Set(firstTaskArtifacts.artifacts.map(({ kind }) => kind)))
      .toEqual(new Set(["audio", "image", "video"]));

    const utilityAuditText = await readFile(
      join(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-utility-events.jsonl"),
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
    try {
      await writeFile(testInfo.outputPath("quick-create-electron-stderr.txt"), Buffer.concat([
        Buffer.from(JSON.stringify({ processExit, retained_bytes: stderrBytes }) + "\n"),
        ...stderrChunks,
      ]));
    } catch {
      testInfo.annotations.push({ type: "diagnostic", description: "Electron process diagnostic could not be saved" });
    }
  }
});

test("retains exact same-provider profiles and task-owned snapshots after settings drift", async ({}, testInfo) => {
  // Two complete creations retain their 75s terminal deadlines; the scenario
  // also includes cold Style preparation and the settings/edit transition.
  test.setTimeout(240_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("quick-create-provider-instances");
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
      },
      timeout: 20_000,
    });
    electronApp = app;
    const page = await app.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
    await waitForReady(page);

    const textProvider = page.getByRole("combobox", { name: "Script provider" });
    const speechProvider = page.getByRole("combobox", { name: "Speech" });
    await textProvider.selectOption(DETERMINISTIC_SELECTION_KEY);
    await speechProvider.selectOption(DETERMINISTIC_SELECTION_KEY);
    await expect(textProvider).toHaveValue(DETERMINISTIC_SELECTION_KEY);
    await expect(speechProvider).toHaveValue(DETERMINISTIC_SELECTION_KEY);
    for (const provider of [textProvider, speechProvider]) {
      await expect.poll(() => provider.locator("optgroup").evaluateAll((groups) =>
        groups.map((group) => group.getAttribute("label"))
      )).toEqual(["Production", "Staging"]);
    }

    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill("Exact Production selection.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 1);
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
    await editAndGenerateAgain(page);
    await waitForReady(page);
    await textProvider.selectOption(STAGING_SELECTION_KEY);
    await speechProvider.selectOption(STAGING_SELECTION_KEY);
    await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
    await page.getByRole("textbox", { name: "Script" }).fill("Exact Staging selection.");
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await waitForInitializedTask(app, profilePath, 2);
    await expect.poll(async () => (await diagnostics(app)).taskStarts.length).toBe(2);
    await selectGeneratedVersion(page, 2);
    await terminalStatus(page);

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
        "voiceId",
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

test("selects the exact named LLM profile across Utility restart with safe diagnostics", async ({}, testInfo) => {
  // Covers two full storyboard/final creations across app and Utility restarts.
  // Keep each stage deadline; the selected overall budget is not a total-latency gate.
  test.setTimeout(360_000);
  let electronApp: ElectronApplication | undefined;
  let observeProcess: (() => Promise<void>) | undefined;
  const restartObservations: unknown[] = [];
  const observe = (stage: string, value: unknown): void => {
    if (restartObservations.length < 64) restartObservations.push({ at: new Date().toISOString(), stage, value });
  };
  const observeBoundary = async (app: ElectronApplication, page: Page, stage: string): Promise<void> => {
    observe(stage, {
      main: await diagnostics(app),
      renderer: await page.evaluate(() => ({
        location: window.location.href,
        task_status: document.querySelector(".task-status")?.textContent?.trim(),
        buttons: Array.from(document.querySelectorAll("button")).filter(button =>
          /^(?:Edit and generate again|Create|Retry)$/u.test(button.textContent?.trim() ?? "")
        ).map(button => ({ name: button.textContent?.trim(), disabled: button.disabled })),
        task_sessions: document.querySelectorAll(".project-sidebar-task").length,
      })),
    });
    await writeFile(join(profilePath, "named-restart-boundary-observation.json"), JSON.stringify(restartObservations, null, 2)).catch(() => undefined);
  };
  const fixture = await listenNamedLlmFixture();
  const profilePath = testInfo.outputPath("quick-create-named-llm");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const launched = await launchNamedLlmApp(profilePath);
    let app = launched.app;
    electronApp = app;
    let page = launched.page;

    const created = await page.evaluate(async () =>
      window.onePix.providers.create({
        alias: "Named Local Text",
        template_id: "ollama",
      })
    );
    await page.evaluate(async ({ modelId, origin, profileId }) => {
      await window.onePix.providers.update({
        enabled: true,
        endpoint: { origin },
        model_ids: [modelId],
        profile_id: profileId,
      });
      await window.onePix.providers.setDefault({
        capability: "text",
        model_id: modelId,
        profile_id: profileId,
      });
    }, {
      modelId: NAMED_LLM_MODEL_ID,
      origin: fixture.origin,
      profileId: created.profile_id,
    });
    await app.close();
    electronApp = undefined;
    const restarted = await launchNamedLlmApp(profilePath);
    app = restarted.app;
    page = restarted.page;
    electronApp = app;
    observeProcess = observeElectronProcess(app, profilePath);
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) observe("renderer.navigation", frame.url()); });
    page.on("pageerror", error => observe("renderer.error", error.message.slice(0, 512)));
    page.on("crash", () => observe("renderer.crash", true));
    const selection = {
      model_id: NAMED_LLM_MODEL_ID,
      profile_id: created.profile_id,
      provider_id: "ollama",
    } as const;
    const selectionKey = JSON.stringify([
      selection.profile_id,
      selection.provider_id,
      selection.model_id,
      null,
    ]);
    await expect.poll(async () => (await page.evaluate(() =>
      window.onePix.providers.capabilityCatalog()
    )).entries.some(({ capability, model_id, profile_id, provider_id }) =>
      capability === "text" &&
      model_id === NAMED_LLM_MODEL_ID &&
      profile_id === selection.profile_id &&
      provider_id === "ollama"
    )).toBe(true);

    const textProvider = page.getByRole("combobox", { name: "Script provider" });
    await expect(textProvider.locator(`option[value='${selectionKey}']`)).toHaveCount(1);
    await textProvider.selectOption(selectionKey);
    const visualProvider = page.getByRole("combobox", { name: "Visual workflow" });
    await visualProvider.selectOption(DETERMINISTIC_SELECTION_KEY);
    await expect(visualProvider).toHaveValue(DETERMINISTIC_SELECTION_KEY);
    const terminalStatuses: string[] = [];
    for (const expectedStarts of [1, 2]) {
      if (expectedStarts > 1) {
        await editAndGenerateAgain(page);
        await waitForReady(page);
      }
      await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
      await page.getByRole("textbox", { name: "Script" }).fill(
        `Named LLM exact selection ${String(expectedStarts)}.`,
      );
      await page.getByRole("button", { exact: true, name: "Create" }).click();
      await waitForInitializedTask(app, profilePath, expectedStarts);
      await expect.poll(async () => (await diagnostics(app)).taskStarts.length)
        .toBe(expectedStarts);
      await selectGeneratedVersion(page, expectedStarts);
      const start = (await diagnostics(app)).taskStarts.at(-1)!;
      const text = start.selections.find(({ purpose }) => purpose === "text");
      expect(text).toEqual({ purpose: "text", selection });
      expect(Object.keys(text!.selection).sort()).toEqual([
        "model_id",
        "profile_id",
        "provider_id",
      ]);
      expect(start.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
      expect(JSON.stringify({
        providerSnapshotId: start.providerSnapshotId,
        selection: text!.selection,
      })).not.toMatch(/credential|endpoint|http|path|prompt|request|response|secret/iu);
      terminalStatuses.push(await terminalStatus(page));
      if (expectedStarts === 1) {
        await observeBoundary(app, page, "first-run-terminal");
        await crashUtility(app);
        await expect.poll(async () => (await diagnostics(app)).utilityReady, {
          timeout: 20_000,
        }).toBe(true);
        await observeBoundary(app, page, "utility-ready-after-crash");
      }
    }
    const requests = fixture.requests.map(({ route, body }) => ({ route, body: JSON.parse(body) }));
    const probes = requests.filter(({ body }) => Array.isArray(body.messages) && body.messages.length === 1 &&
      typeof body.messages[0]?.content === "string" && /^Return only a JSON object for nonce [a-f0-9]{32}\./u.test(body.messages[0].content));
    expect(probes).toHaveLength(2);
    for (const probe of probes) {
      const nonce = /^Return only a JSON object for nonce ([a-f0-9]{32})\./u.exec(probe.body.messages[0].content)![1]!;
      expect(probe.route).toBe("POST /v1/chat/completions");
      expect(probe.body).toEqual({
        max_tokens: expect.any(Number), model: NAMED_LLM_MODEL_ID, n: 1,
        messages: [{ role: "user", content: `Return only a JSON object for nonce ${nonce}. It must exactly match this nested schema, with no extra fields: {"nonce":"${nonce}","result":{"ok":true,"values":[1,2]}}. Echo the nonce exactly.` }],
        response_format: { type: "json_object" }, stream: false, temperature: 0,
      });
      expect(Number.isSafeInteger(probe.body.max_tokens)).toBe(true);
      expect(probe.body.max_tokens).toBeGreaterThan(0);
      expect(probe.body.max_tokens).toBeLessThanOrEqual(32768);
    }
    const production = requests.filter(request => !probes.includes(request));
    expect(production.map(({ route }) => route)).toEqual([
      "POST /v1/chat/completions",
      "POST /v1/chat/completions",
      "POST /v1/chat/completions",
      "POST /v1/chat/completions",
      "POST /v1/chat/completions",
      "POST /v1/chat/completions",
    ]);
    for (const request of production) expect(request.body.model).toBe(NAMED_LLM_MODEL_ID);
    expect(fixture.operations).toEqual([
      "STANDARD_NARRATIONS_V1",
      "STANDARD_TITLE_V1",
      "STANDARD_VISUAL_PROMPTS_V1",
      "STANDARD_NARRATIONS_V1",
      "STANDARD_TITLE_V1",
      "STANDARD_VISUAL_PROMPTS_V1",
    ]);
    expect(terminalStatuses).toEqual(["completed", "completed"]);
  } finally {
    await writeFile(join(profilePath, "named-restart-boundary-observation.json"), JSON.stringify(restartObservations, null, 2)).catch(() => undefined);
    await electronApp?.close().catch(() => undefined);
    await observeProcess?.();
    await fixture.close().catch(() => undefined);
  }
});

test("persists two same-template TTS profiles across restart and starts tasks with exact voices", async ({}, testInfo) => {
  test.setTimeout(120_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("quick-create-direct-tts");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  try {
    const launched = await launchNamedLlmApp(profilePath);
    let app = launched.app;
    electronApp = app;
    let page = launched.page;
    const profiles = await page.evaluate(async () => {
      const created = [];
      for (const [alias, secret] of [
        ["Narration Production", "production-tts-secret"],
        ["Narration Staging", "staging-tts-secret"],
      ] as const) {
        const profile = await window.onePix.providers.create({
          alias,
          template_id: "siliconflow-speech",
        });
        await window.onePix.providers.setCredential(profile.profile_id, {
          kind: "bearer",
          secret,
        });
        await window.onePix.providers.update({
          enabled: true,
          profile_id: profile.profile_id,
        });
        created.push({ alias, profile_id: profile.profile_id });
      }
      return created;
    });
    expect(profiles).toHaveLength(2);
    expect(profiles[0]?.profile_id).not.toBe(profiles[1]?.profile_id);

    await app.close();
    electronApp = undefined;
    const restarted = await launchNamedLlmApp(profilePath);
    app = restarted.app;
    electronApp = app;
    page = restarted.page;

    const modelId = "fnlp/MOSS-TTSD-v0.5";
    const selections = profiles.map(({ profile_id }) => ({
      model_id: modelId,
      profile_id,
      provider_id: "siliconflow-speech",
    }));
    await expect.poll(async () => {
      const catalog = await page.evaluate(() => window.onePix.providers.capabilityCatalog());
      return selections.every((selection) => catalog.entries.some((entry) =>
        entry.capability === "speech" &&
        entry.voice_catalog === "profile-scoped" &&
        entry.profile_id === selection.profile_id &&
        entry.provider_id === selection.provider_id &&
        entry.model_id === selection.model_id
      ));
    }).toBe(true);

    const firstRecord: MainDiagnostics["taskStarts"][number][] = [];
    for (const [index, selection] of selections.entries()) {
      const speech = page.getByRole("combobox", { name: "Speech" });
      const speechKey = JSON.stringify([
        selection.profile_id,
        selection.provider_id,
        selection.model_id,
        null,
      ]);
      await speech.selectOption(speechKey);
      await expect(speech).toHaveValue(speechKey);
      await expect.poll(async () => page.evaluate(async ({ modelId: selectedModelId, profileId }) =>
        window.onePix.providers.voices(profileId, selectedModelId)
      , { modelId: selection.model_id, profileId: selection.profile_id })).toMatchObject({
        custom_voice_id_allowed: true,
      });
      const voice = page.locator('input[aria-label="Voice"]');
      await expect(voice).toBeVisible();
      await voice.fill(
        index === 0 ? "voice-production" : "voice-staging",
      );
      await page.getByRole("spinbutton", { name: "Scenes" }).fill("1");
      await page.getByRole("textbox", { name: "Script" }).fill(
        `[onepix-fixture-delay-once] Exact TTS voice ${String(index + 1)}.`,
      );
      await page.getByRole("button", { exact: true, name: "Create" }).click();
      await waitForInitializedTask(app, profilePath, index + 1);
      await expect.poll(async () => (await diagnostics(app)).taskStarts.length)
        .toBe(index + 1);
      const start = structuredClone((await diagnostics(app)).taskStarts.at(-1)!);
      expect(start.selections.find(({ purpose }) => purpose === "speech"))
        .toEqual({ purpose: "speech", selection });
      expect(start.voiceId).toBe(index === 0 ? "voice-production" : "voice-staging");
      expect(start.providerSnapshotId).toMatch(/^provider_snapshot_[a-f0-9]{64}$/u);
      expect(JSON.stringify(start)).not.toMatch(
        /production-tts-secret|staging-tts-secret|credential_ref|authorization/iu,
      );
      if (index === 0) firstRecord.push(start);
      if (index === 0) {
        await page.evaluate(async (profileId) => {
          await window.onePix.providers.update({
            alias: "Narration Staging after restart",
            profile_id: profileId,
          });
        }, selections[1]!.profile_id);
        await page.locator(".new-task-button").click();
        await page.getByRole("switch", {
          exact: true,
          name: "Manual parameters",
        }).click();
        await waitForReady(page);
      }
    }
    const snapshot = await diagnostics(app);
    expect(snapshot.taskStarts[0]).toEqual(firstRecord[0]);
    expect(snapshot.taskStarts[1]?.providerSnapshotId)
      .not.toBe(snapshot.taskStarts[0]?.providerSnapshotId);
  } finally {
    await electronApp?.close().catch(() => undefined);
  }
});
