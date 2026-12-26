import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { listenProductEntryPipelineModel } from "./fixtures/product-entry-pipeline-model.js";
import { readJsonl } from "./fixtures/product-entry-jsonl.cjs";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { PNG } from "pngjs";
import { onePixElectronArgs, observeElectronProcess } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const AGENT_SELECTION = {
  model_id: "fixture",
  profile_id: "provider_profile_00000000000000000000000000",
  provider_id: "deterministic",
} as const;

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




interface DurableConversationGeometry {
  readonly composerVisible: boolean;
  readonly historyScrollable: boolean;
  readonly workspaceContained: boolean;
}








test("previews and plays a real video from the global file panel and opens interactive HTML and Markdown", async ({}, testInfo) => {
  // Allow for a cold profile, media decoding and the second sandboxed window.
  test.setTimeout(270_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-video-preview-profile");
  let flushObservation = async () => {};
  const workspaceRoot = join(profilePath, "home", ".onepix", "data", "workspace");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(workspaceRoot, { recursive: true });
  await copyFile(
    join(repositoryRoot, "tests", "fixtures", "media", "input.mp4"),
    join(workspaceRoot, "workspace-video.mp4"),
  );
  const assets = join(workspaceRoot, "素材 库");
  await mkdir(assets);
  await writeFile(join(assets,"image.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  await writeFile(join(assets,"page.css"),"h1{color:rgb(7,21,44);font-size:33px}");
  await writeFile(join(assets,"data.json"),'{"title":"木木的分镜"}');
  await writeFile(join(assets,"gallery.js"),`
    const data=await fetch('./素材 库/data.json').then(r=>r.json());
    document.querySelector('h1').textContent=data.title;
    document.querySelector('button').onclick=()=>document.querySelector('video').play();
  `);
  await writeFile(join(assets,"next.html"),'<meta charset="utf-8"><h1>下一页</h1>');
  await writeFile(join(workspaceRoot, "storyboard.HTML"), `
    <!doctype html><meta charset="utf-8"><link rel="stylesheet" href="素材 库/page.css">
    <h1>…</h1><img src="素材 库/image.png"><button>播放</button>
    <video src="workspace-video.mp4" muted controls></video>
    <a target="_blank" href="https://example.invalid/">外部链接</a>
    <a target="_blank" href="素材 库/next.html#scene">审阅</a>
    <script type="module" src="素材 库/gallery.js"></script>
  `);
  const markdown = "# 第一集\n\n**木木**\n\n[分镜](file:///tmp/example) ![外部图片](https://example.invalid/picture.png)\n\n<script>unsafe()</script>";
  await writeFile(join(workspaceRoot, "episode.Markdown"), markdown);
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
      timeout: 40_000,
    });
    electronApp = app;
    flushObservation = observeElectronProcess(app, profilePath);
    const page = await app.firstWindow({ timeout: 120_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);

    await page.getByRole("button", { exact: true, name: "workspace-video.mp4" }).click();
    await expect(page.locator("video")).toHaveCount(0);
    const previewButton = page.getByRole("button", { name: "File preview", exact: true });
    await expect(previewButton).toBeEnabled();
    await expect(page.getByRole("button", { name: "Reference in current task", exact: true })).toBeEnabled();
    await previewButton.click();
    const dialog = page.getByRole("dialog");
    const preview = dialog.locator('video[aria-label="workspace-video.mp4"]');
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("disablepictureinpicture", "");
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
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);

    await page.getByRole("button", { exact: true, name: "storyboard.HTML" }).click();
    await expect(dialog).toHaveCount(0);
    const browserOpened = app.waitForEvent("window");
    await previewButton.click();
    const browser = await browserOpened;
    const guest = () => app.context().pages().find(p => p.url().startsWith("onepix-page://") && p !== browser);
    await expect.poll(() => Boolean(guest()), {timeout:15000}).toBe(true);
    const frame = guest()!;
    const heading = frame.getByRole("heading", { name: "木木的分镜" });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveCSS("color", "rgb(7, 21, 44)");
    await expect(heading).toHaveCSS("font-size", "33px");
    expect(await frame.evaluate(() => ["require","process","onePix","onepix"].filter(k=>k in window))).toEqual([]);
    await expect.poll(() => frame.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
    await frame.getByRole("button",{name:"播放"}).click();
    await expect.poll(()=>frame.locator('video').evaluate((el:HTMLVideoElement)=>el.currentTime)).toBeGreaterThan(0);
    await frame.getByRole("link", { name: "外部链接" }).click();
    await expect(browser.getByRole("status")).toContainText("Offline");
    await expect(heading).toBeVisible();
    await frame.getByRole("link",{name:"审阅"}).click();
    await expect(frame.getByRole("heading",{name:"下一页"})).toBeVisible();
    await browser.getByRole("button",{name:"Back",exact:true}).click();
    await expect(heading).toBeVisible();
    await browser.getByRole("button",{name:"Zoom in"}).click();
    await expect(browser.getByText("110%",{exact:true})).toBeVisible();
    await browser.getByRole("button",{name:"Reload",exact:true}).click();
    await expect(heading).toBeVisible();
    // Exercise native key handling in the WebContentsView, not a synthetic DOM event.
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(wc => wc.getURL().startsWith("onepix-page://p-"));
      if (!contents) throw Error("Missing project browser");
      contents.focus();
      contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    });
    await expect.poll(()=>browser.isClosed()).toBe(true);
    await expect.poll(()=>Boolean(guest())).toBe(false);
    await expect(previewButton).toBeFocused();

    await page.getByRole("button", { exact: true, name: "episode.Markdown" }).click();
    await previewButton.click();
    await expect(dialog.getByRole("heading", { name: "第一集" })).toBeVisible();
    await expect(dialog.locator("strong")).toHaveText("木木");
    await dialog.screenshot({path:testInfo.outputPath("markdown-preview.png"),scale:"css"});
    await expect(dialog.locator("a,img,script,iframe")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Source", exact: true }).click();
    await expect(dialog.locator("pre")).toHaveText(markdown);
    await dialog.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "第一集" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await flushObservation();
    await electronApp?.close();
  }
});

test("routes an Agent-created video into durable output controls", async ({}, testInfo) => {
  // Cold launch, planning, both review waits and publication have separate allowances.
  test.setTimeout(600_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-batch-profile");
  const deliveryRoot = testInfo.outputPath("delivery");
  await mkdir(deliveryRoot, { recursive: true });
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  let releaseDraft!: () => void;
  const holdPlanDraft = new Promise<void>(resolveDraft => { releaseDraft = resolveDraft; });
  const model = await listenProductEntryPipelineModel(testInfo.outputPath("current-model.jsonl"), {holdPlanDraft});
  let flushObservation = async () => {};
  try {
    const app = await _electron.launch({
      args: onePixElectronArgs(profilePath, [
        "--force-color-profile=srgb",
        "--lang=en-US",
      ]).map(value => value.endsWith("onepix-home-electron-main.cjs")
        ? resolve(repositoryRoot, "tests/e2e/fixtures/product-entry-electron-main.cjs") : value),
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        ONEPIX_PRODUCT_ENTRY_IPC: testInfo.outputPath("current-ipc.jsonl"),
        ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN: model.origin,
        ONEPIX_HISTORY_STORAGE_FIXTURES: "1",
        ONEPIX_HISTORY_STORAGE_EXPORT_ROOT: deliveryRoot,
        ONEPIX_HISTORY_WORKBENCH_FIXTURES: "1",
        ONEPIX_HISTORY_WORKBENCH_VIDEO_SAVE_ROOT: deliveryRoot,
      },
      timeout: 20_000,
    });
    electronApp = app;
    flushObservation = observeElectronProcess(app, profilePath);
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await configureCurrentCreationModel(page, model.origin, true);
    expect((await page.evaluate(() => window.onePix.agent.current())).availability).toMatchObject({ available: true });
    await page.locator(".new-task-button").click();
    await enterAgent(page);

    const goal = "Create a deterministic launch video.";
    await plan(page, goal);
    // Before the provider can reply, both the conversation and its trace must
    // reflect the committed model request. A final snapshot cannot satisfy this.
    try {
      await expect(page.getByRole("log").getByText("Thinking",{exact:true})).toBeVisible({timeout:45_000});
      await page.screenshot({path:testInfo.outputPath("live-conversation.png"),scale:"css"});
      await page.getByRole("button",{name:"Trace",exact:true}).click();
      const trace = page.getByRole("dialog",{name:"Call trace"});
      await expect(trace.getByText("Model request started",{exact:true}).first()).toBeVisible();
      await trace.screenshot({path:testInfo.outputPath("live-trace.png"),scale:"css"});
      await page.keyboard.press("Escape");
      await expect(trace).toBeHidden();
    } finally {
      releaseDraft();
    }
    await expect.poll(() => {
      const rows = readJsonl(testInfo.outputPath("current-ipc.jsonl")).trim().split("\n").map(line => JSON.parse(line));
      const message = rows.find(row => row.event === "request" && row.channel === "task-session:send" && row.request.message === goal);
      return !!message && rows.some(row => row.event === "response" && row.channel === message.channel && row.id === message.id && row.response?.ok === true);
    }, { timeout: 60_000 }).toBe(true);
    const sent = readJsonl(testInfo.outputPath("current-ipc.jsonl")).trim().split("\n").map(line => JSON.parse(line));
    const originalMessages = sent.filter(row => row.event === "request" && row.channel === "task-session:send" && row.request.message === goal);
    expect(originalMessages).toHaveLength(1);
    const original = originalMessages[0], reply = sent.find(row => row.event === "response" && row.channel === original.channel && row.id === original.id);
    expect(reply?.response.ok).toBe(true);
    const accepted = reply.response.value;
    expect(accepted.task_session_id).toBe(original.request.task_session_id);
    expect(accepted.conversation).toContainEqual(expect.objectContaining({ task_session_id: original.request.task_session_id,
      creation: expect.objectContaining({ event_id: original.request.idempotency_key }), payload: { type: "user.message", message: goal } }));
    await waitForReview(page, 150_000);
    const pending = await page.evaluate(id => window.onePix.taskSession.get({ schema_version: 1, task_session_id: id }), original.request.task_session_id);
    expect(pending).toMatchObject({ task_session_id: original.request.task_session_id, phase: "awaiting_approval", runs: [],
      creation_document: { id: accepted.creation_document.id, revision: accepted.creation_document.revision + 1,
        shots: [{ id: "brand_source", duration_frames: 90, candidates: [] }] }, plan: { pipeline: { id: "standard", version: "1.0.0" } } });
    expect(model.calls.filter(call => call.operation === "PLAN_DRAFT")).toHaveLength(1);
    expect(model.calls.filter(call => call.operation === "PLAN_CONVERSATION")).toHaveLength(1);
    expect(model.calls.filter(call => call.operation === "EXACT_PLAN")).toHaveLength(1);
    expect(model.calls.filter(call => call.operation === "OPENAI_IMAGE_GENERATE")).toHaveLength(0);
    await page.getByRole("button", { name: /^(?:Approve and run|Approve generation)$/u }).click();

    await expect(page.locator(".task-status")).toHaveText("Completed", { timeout: 180_000 });
    expect(await stressedTaskStatusHeight(page)).toBeLessThanOrEqual(30);
    const player = page.getByLabel("Final video");
    await expect(player).toBeVisible();
    await expect.poll(() => player.evaluate(node => {
      const video = node as HTMLVideoElement;
      return video.readyState >= 1 && video.duration > 0 && video.videoWidth > 0 && video.error === null;
    }), { timeout: 30_000 }).toBe(true);
    await expect(page.getByRole("button", { name: "Save final video" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Export archive" })).toBeEnabled();
    await expect(page.locator("[data-conversation-content] .creation-stage-card [data-disclosure-row]").first()).toBeVisible();
    // The selected run publishes its player before the durable session links
    // the same artifact. Cover the terminal refresh window in useTaskSession.
    await expect(page.getByRole("button",{name:/^View Current work/})).toHaveAccessibleName(
      /^View Current work · Revision \d+ · final$/u, { timeout: 60_000 },
    );
    const rows = readJsonl(testInfo.outputPath("current-ipc.jsonl")).trim().split("\n").map(line => JSON.parse(line));
    const approvals = rows.filter(row => row.event === "request" && row.channel === "task-session:approve");
    expect(approvals).toHaveLength(1);
    const replies = rows.filter(row => row.event === "response" && row.channel === approvals[0].channel && row.id === approvals[0].id);
    expect(replies).toHaveLength(1);
    expect(replies[0].response.ok).toBe(true);
    expect(replies[0].response.value.runs).toHaveLength(1);
    const taskId = replies[0].response.value.runs[0].task_id;
    await page.getByRole("button", { name: "Save final video" }).click();
    await expect(async () => {
      const video = await readFile(join(deliveryRoot, `${taskId}.mp4`));
      expect(video.toString("ascii", 4, 8)).toBe("ftyp");
    }).toPass({ timeout: 30_000 });
    await page.getByRole("button", { name: "Export archive" }).click();
    await expect(async () => {
      const archive = await readFile(join(deliveryRoot, `${taskId}-1.zip`));
      expect(archive.readUInt32LE(0)).toBe(0x04034b50);
      expect(archive.includes(Buffer.from("final.mp4"))).toBe(true);
    }).toPass({ timeout: 30_000 });
    const journal = await readFile(resolve(profilePath, "home", ".onepix", "cache", "standard-pipeline-fixture-utility-events.jsonl"), "utf8");
    const starts = journal.split("\n").slice(0, -1).map(line => JSON.parse(line)).filter(row =>
      row.type === "task.event" && row.event?.kind === "pipeline" && row.event.event?.type === "pipeline.started");
    expect(starts).toHaveLength(1);
    expect(starts[0].task_id).toBe(replies[0].response.value.runs[0].task_id);
    expect((await diagnostics(app)).taskStarts).toHaveLength(0);
    // Finished turns group historical model calls inside the DSH process disclosure.
    const history = page.getByRole("log");
    const steps = history.getByRole("button", { name: /^Process details · /u });
    await expect(steps.first()).toBeVisible();
    for (const step of await steps.all()) {
      if (await step.getAttribute("aria-expanded") === "false") await step.click();
      await expect(step).toHaveAttribute("aria-expanded", "true");
    }
    const responses = history.locator('.creation-stage-card[data-stage-status="completed"]').filter({ hasText: "Model response received" });
    await expect(responses).toHaveCount(2);
    for (const card of await responses.all()) await expect(card).toBeVisible();
    const paused = page.locator('.creation-stage-card[data-stage-status="yielded"]').filter({ hasText: "Creation paused" });
    await expect(paused).toHaveCount(1);
    await expect(paused).toBeVisible();
    expect(await durableConversationGeometry(page)).toEqual({
      composerVisible: true,
      historyScrollable: true,
      workspaceContained: true,
    });
    const visibleSurface = await page.evaluate(() => document.body.textContent ?? "");
    expect(visibleSurface).not.toMatch(/\/(?:Users|private|tmp)\/|provider-secret/u);
    await page.screenshot({ path: testInfo.outputPath("workspace-with-video.png"), scale: "css" });
  } finally {
    releaseDraft();
    try { await electronApp?.close(); } finally {
      await flushObservation();
      await model.close();
    }
  }
});

async function configureCurrentCreationModel(page: Page, origin: string, image: boolean): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", { name: "Settings", exact: true }).click();
  const profileId = await page.evaluate(async ({ origin, image }) => {
    const text = await window.onePix.providers.create({ alias: "Current Agent controlled text", template_id: "ollama" });
    await window.onePix.providers.update({ profile_id: text.profile_id, enabled: true, endpoint: { origin }, model_ids: ["entry-model"] });
    await window.onePix.providers.refreshModels(text.profile_id);
    await window.onePix.providers.setDefault({ capability: "text", model_id: "entry-model", profile_id: text.profile_id });
    if (image) {
      const visual = await window.onePix.providers.create({ alias: "Current Agent controlled image", template_id: "openai-image" });
      await window.onePix.providers.setCredential(visual.profile_id, { kind: "bearer", secret: "controlled-local-fixture-only" });
      await window.onePix.providers.update({ profile_id: visual.profile_id, enabled: true });
    }
    return text.profile_id;
  }, { origin, image });
  await waitForReady(page);
  await page.evaluate(async profileId => {
    const verified = await window.onePix.providers.probeModelCapabilities({
      schema_version: 1, profile_id: profileId, model_id: "entry-model", reuse_verified: true,
      probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
    }).catch(error=>{throw Error(`Controlled planning probe: ${error instanceof Error?error.message:String(error)}; code=${typeof error==="object"&&error!==null&&"code"in error?String(error.code):"unknown"}`);});
    if (verified.observation.state !== "supported") throw Error("Controlled planning model was not verified");
  }, profileId);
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

async function durableConversationGeometry(page: Page): Promise<DurableConversationGeometry> {
  return page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>(".workspace-main");
    const timeline = document.querySelector<HTMLElement>(".task-session-timeline");
    const composer = document.querySelector<HTMLElement>(".task-session-composer");
    // A timeline can end with a video work card or a recovery notice. Stress
    // the actual conversation rows without duplicating the work controls.
    const turn = timeline?.querySelector(".task-session-turn[data-row-key]:last-child");
    if (
      workspace === null ||
      timeline === null ||
      composer === null ||
      turn === null ||
      turn === undefined
    ) {
      throw new Error("Durable Agent conversation geometry is unavailable");
    }
    for (let index = 0; index < 12; index += 1) turn.after(turn.cloneNode(true));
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
  const language = page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u });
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
  await expect(page.locator(".task-session-route")).toBeVisible({ timeout: 75_000 });
}

async function waitForReview(page: Page, timeout = 20_000): Promise<void> {
  await page.getByRole("button",{name:"View Plan review",exact:true}).last().click({timeout});
  const dialog = page.getByRole("dialog", { name: "Plan review", exact: true });
  await expect(dialog.getByRole("heading", { name: "Plan review", exact: true })).toBeVisible({ timeout });
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await expect(dialog.getByRole("button", {
    name: /^(?:Approve and run|Approve generation)$/u,
  })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(?:Approve and run|Approve generation)$/u })).toBeEnabled();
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

test("keeps a saved creation message visible when its actual model fails", async ({}, testInfo) => {
  test.setTimeout(360_000);
  let electronApp: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("agent-provider-configuration-failure-profile");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  const model = await listenProductEntryPipelineModel(testInfo.outputPath("current-model.jsonl"), { failCreation: true });
  let flushObservation = async () => {};
  try {
    const app = await _electron.launch({
      args: onePixElectronArgs(profilePath, [
        "--force-color-profile=srgb",
        "--lang=en-US",
      ]).map(value => value.endsWith("onepix-home-electron-main.cjs")
        ? resolve(repositoryRoot, "tests/e2e/fixtures/product-entry-electron-main.cjs") : value),
      chromiumSandbox: true,
      cwd: repositoryRoot,
      executablePath: electronExecutable,
      env: {
        ...process.env,
        ONEPIX_E2E_TEST_MODE: "1",
        ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES: "1",
        ONEPIX_PRODUCT_ENTRY_IPC: testInfo.outputPath("current-ipc.jsonl"),
      },
      timeout: 20_000,
    });
    electronApp = app;
    flushObservation = observeElectronProcess(app, profilePath);
    const page = await app.firstWindow({ timeout: 60_000 });
    const rendererErrors: string[] = [];
    page.on("pageerror", (error) => rendererErrors.push(error.message));
    await page.waitForLoadState("domcontentloaded");
    await page.setViewportSize({ height: 800, width: 1280 });
    await useEnglish(page);
    await waitForReady(page);
    await configureCurrentCreationModel(page, model.origin, false);
    await page.locator(".new-task-button").click();
    await enterAgent(page);

    const message = "Create a diagnostic launch video with the configured local model.";
    await plan(page, message);
    const modelEvents = () => readJsonl(testInfo.outputPath("current-model.jsonl"))
      .trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as {
        event?: string; request_id?: number; method?: string; url?: string; prompt?: string;
        response_status?: number; error?: string;
      });
    // Cold planning uses the same admission budget as the approval test.
    // The failure UI deadline begins only after the model actually rejects.
    await expect.poll(() => {
      const events = modelEvents();
      const faults = events.filter(row => row.event === "controlled-creation-model-failure");
      return faults.length === 1 && events.some(row => row.request_id === faults[0]!.request_id && row.response_status === 400);
    }, { timeout: 150_000 }).toBe(true);
    const agentReply = page.locator(".task-session-assistant-bubble").last();
    await expect(agentReply.locator(".task-session-turn-failure")).toBeVisible({ timeout: 20_000 });
    await expect(agentReply.locator(".task-session-turn-failure")).toContainText(/failed|unavailable/iu);
    const originalModelEvents = modelEvents();
    const faults = originalModelEvents.filter(row => row.event === "controlled-creation-model-failure");
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ method: "POST", url: "/v1/chat/completions",
      prompt: expect.stringContaining(message) });
    expect(originalModelEvents.filter(row => row.request_id === faults[0]!.request_id && row.response_status === 400))
      .toEqual([expect.objectContaining({ error: "Error: controlled_original_creation_model_failure" })]);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.locator(".task-session-route > .inline-error")).toHaveCount(0);
    await expect(page.getByRole("textbox", {
      name: "Message",
    })).toBeEnabled();
    await expect(page.locator("#root")).not.toBeEmpty();
    expect(rendererErrors).toEqual([]);

    const screenshot = testInfo.outputPath("agent-provider-configuration-failure.png");
    await page.screenshot({ path: screenshot, scale: "css" });
    await expectNonblankScreenshot(screenshot, 1280, 800);

    // A rejected provider call still leaves a durable user turn. Searching,
    // locating and quoting it must not send another request.
    await page.getByRole("button",{name:"Conversation history",exact:true}).click();
    const history = page.getByRole("dialog",{name:"Conversation history"});
    await history.getByText(message,{exact:true}).click();
    await history.getByRole("button",{name:"Locate in conversation"}).click();
    await expect(page.locator(".task-session-turn[data-located]")).toContainText(message);
    await page.locator(".new-task-button").click();
    await enterAgent(page);
    const draft = page.getByRole("textbox",{name:"Describe what you want to create"});
    await draft.fill("Keep the tone @diagnostic");
    await page.getByRole("button",{name:"Search project conversations"}).click();
    await history.getByText(message,{exact:true}).click();
    await history.getByRole("button",{name:"Quote message"}).click();
    await expect(page.getByRole("button",{name:/Remove quote from/u})).toBeVisible();
    await expect(draft).toHaveText("Keep the tone");
    expect(modelEvents().filter(row=>row.event==="controlled-creation-model-failure")).toHaveLength(1);
    expect(rendererErrors).toEqual([]);
  } finally {
    try { await electronApp?.close(); } finally {
      await flushObservation();
      await model.close();
    }
  }
});



test("keeps Direct creation available when Agent planning has no provider", async ({}, testInfo) => {
  test.setTimeout(120_000);
  test.setTimeout(180_000);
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
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState("domcontentloaded");
    await useEnglish(page);
    await waitForReady(page);
    await enterAgent(page);
    const start = page.getByRole("button", { exact: true, name: "Start" });
    await expect(start).toBeDisabled();
    await expect(page.getByText("Agent planning unavailable")).toBeVisible();
    const editor = page.locator("[data-composer-input][data-lexical-editor]");
    await editor.click();
    await page.keyboard.insertText("一个镜头");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.insertText("第二行");
    await expect.poll(() => editor.innerText()).toMatch(/一个镜头\n+第二行/u);
    await page.setViewportSize({ width: 900, height: 710 });
    await expect(page.locator(".workspace-root")).toHaveAttribute("data-viewport", "medium");
    const toggle = page.locator("[data-sidebar-toggle]");
    const sidebar = page.locator(".workspace-sidebar");
    await expect(sidebar).toBeHidden();
    // DSH keeps the internal toggle mounted even when its column is zero-width.
    const opener = page.locator("[data-sidebar-opener]");
    await (await opener.count() ? opener : toggle).click();
    await expect(sidebar).toBeVisible();
    await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeGreaterThan(190);
    await toggle.click();
    await expect(sidebar).toBeHidden();
    await expect(editor).toContainText("第二行");
    await expect(page.locator("#root")).not.toBeEmpty();
    await page.getByRole("switch", { name: "Manual parameters" }).click();
    await expect(page.getByRole("group", { name: "Source type" })).toBeVisible();
  } finally {
    await electronApp?.close();
  }
});
