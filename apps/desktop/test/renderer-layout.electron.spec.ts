import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { _electron, type ElectronApplication, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { defaultRenderStyleIntent, defaultRenderStyleSpec, defaultTaskCreationDraft, styleProfileBodySchema } from "@onepix/domain";
import { describeResource, skillResourceBodySchema } from "@onepix/library-management";
import { resourceDescriptor } from "./task-resource-fixtures.js";
import { agentCurrentSessionValueSchema, taskResourceResultSchema, taskSessionDetailViewSchema, taskSessionPageViewSchema } from "@onepix/contracts";
import { createTranslate } from "../src/renderer/src/localization/core.js";

const projectRequire = createRequire(import.meta.url);
const electronPackageManifest = projectRequire.resolve("electron/package.json");
const electronPackageRoot = dirname(electronPackageManifest);
const electronDistRoot = realpathSync(join(electronPackageRoot, "dist"));
const electronExecutable = realpathSync(projectRequire("electron") as string);
const executableWithinDist = relative(electronDistRoot, electronExecutable);
const electronPackageVersion = (
  projectRequire(electronPackageManifest) as { version?: unknown }
).version;

if (
  executableWithinDist === "" ||
  executableWithinDist === ".." ||
  executableWithinDist.startsWith(`..${sep}`) ||
  isAbsolute(executableWithinDist)
) {
  throw new Error("Renderer layout Electron executable is outside the package dist directory");
}
if (electronPackageVersion !== "43.1.0") {
  throw new Error("Renderer layout Electron package version is not pinned to 43.1.0");
}
const testDirectory = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(testDirectory, "..");
const repositoryRoot = join(desktopRoot, "..", "..");
const electronMain = join(testDirectory, "fixtures", "renderer-layout-electron-main.cjs");
const longAction = `Rendering ${"long-status-".repeat(30)}frames`;
const taskEventChannel = "onepix-test:layout-task-event";
const electronLaunchTimeout = 10_000;
const electronCloseTimeout = 2_000;
const filmStillFixturePath = "/__onepix-test/film-still.html";
const filmStillBaseCssPath = "/__onepix-test/film-still-base.css";
const filmStillVariantCssPath = "/__onepix-test/film-still-variant.css";
const filmStillLatinFontPath = "/__onepix-test/NotoSans.woff2";
const filmStillChineseFontPath = "/__onepix-test/NotoSansSC.woff2";
const filmStillImagePath = "/__onepix-test/film-still.webp";
const lineDrawingFixturePath = "/__onepix-test/line-drawing.html";
const lineDrawingVariantCssPath = "/__onepix-test/line-drawing-variant.css";
const lineDrawingImagePath = "/__onepix-test/line-drawing.webp";
const historyFrameImagePath = "/__onepix-test/history-frame.webp";
const historyFinalVideoPath = "/__onepix-test/history-final.mp4";
const longProviderModelId = `model_${"x".repeat(120)}`;
const viewports = [
  { height: 844, layout: "compact", width: 390 },
  { height: 900, layout: "compact", width: 759 },
  { height: 800, layout: "medium", width: 900 },
  { height: 800, layout: "wide", width: 1280 },
] as const;

// Exercise current resource contracts through the sandboxed preload, without
// adding Node access to the renderer or reviving the old library editor.
const styleDescriptor = resourceDescriptor("style.editorial", "style", "Editorial", 0);
const knowledgeDescriptor = resourceDescriptor("knowledge.language", "knowledge", "Language guidance", 0);
const contextDescriptor = resourceDescriptor("knowledge.context-notes", "knowledge", "Context notes", 0);
const skillDescriptor = resourceDescriptor("brand-tone", "skill", "brand-tone", 0);
const layoutResources = [
  {
    descriptor: knowledgeDescriptor,
    body: { schema_version: 1, subtype: "collection", description: "Use the task language" },
  },
  {
    descriptor: contextDescriptor,
    body: { schema_version: 1, subtype: "collection", description: "Use the attached notes" },
  },
  {
    descriptor: skillDescriptor,
    body: skillResourceBodySchema.parse({
      schema_version: 1,
      manifest: { schema_version: 2, id: "brand-tone", version: "1.0.0", description: "Keep the narration consistent", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } },
      markdown: "---\nname: brand-tone\ndescription: Keep the narration consistent\n---\nReview each narration draft.",
      files: [], resource_dependencies: [],
      examples: [{ id: "case.one", input: "Review this narration", execution: { kind: "text" }, criteria: [{ id: "result", instruction: "The narration follows the requested tone" }] }],
    }),
  },
  {
    descriptor: describeResource({
      metadata: { schema_version: 1, ref: styleDescriptor.ref, name: styleDescriptor.name, summary: styleDescriptor.summary, origin: "system", dependencies: [], applicability: styleDescriptor.applicability, created_at: "2026-09-12T00:00:00Z", updated_at: "2026-09-12T00:00:00Z" },
      state: { ref: styleDescriptor.ref, state_revision: styleDescriptor.state_revision, status: styleDescriptor.status }, defaults: [],
    }, { actor: "user", task_scope: { kind: "global" }, allow_global: true }, { system_protected: true }),
    body: styleProfileBodySchema.parse({
      schema_version: 1, description: "Readable independent scene layers",
      guidance: { intent: defaultRenderStyleIntent, reference_images: [], motion: { amount: "subtle", transition: "unspecified", rationale: "Scene-specific movement" } },
      rules: { ...defaultRenderStyleSpec, fonts: [{ kind: "packaged", id: "noto-sans-sc", digest: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547" }], caption: { safe_area: { top: 0.05, right: 0.06, bottom: 0.08, left: 0.06 }, max_lines: 3, background: "#171717", text_color: "#FFFFFF" } },
      locked_rules: ["colors"], layout_recipes: [],
    }),
  },
];

interface LayoutRuntime {
  readonly application: ElectronApplication;
  readonly page: Page;
  readonly userDataDirectory: string;
}

let origin: string;
let server: ViteDevServer | undefined;

function stressFilmStillFrame(frame: string): string {
  const replacements = [
    ["./styles/base.css", filmStillBaseCssPath],
    ["./styles/variant.css", filmStillVariantCssPath],
    ["./assets/editorial.webp", filmStillImagePath],
    [">onePix</span>", ">onePix Agent Studio</span>"],
    [">01</span>", ">Agent / 31</span>"],
    [
      ">让每一帧，都有明确的表达</h1>",
      ">把零散灵感整理成可被理解、编辑与持续延展的完整视觉叙事</h1>",
    ],
    [
      ">把素材、节奏与观点整理成一段清晰而可传递的视觉叙事。</p>",
      ">从素材语义、镜头节奏到版式层级，让 RAG、Tools 与 Skills 在同一个可追溯流程里协作，并保留创作者最终判断。</p>",
    ],
    [">@onePix</span>", ">@onepix-agent-workspace</span>"],
    [
      ">Agent-ready visual storytelling</span>",
      ">RAG · Tools · Skills</span>",
    ],
  ] as const;
  return replacements.reduce(
    (source, [search, replacement]) =>
      replaceRequired(source, search, replacement),
    frame,
  );
}

function replaceRequired(source: string, search: string, replacement: string): string {
  const first = source.indexOf(search);
  if (first < 0 || source.indexOf(search, first + search.length) >= 0) {
    throw new Error(`Film-still fixture expected exactly one match for ${search}`);
  }
  return `${source.slice(0, first)}${replacement}${source.slice(first + search.length)}`;
}

function stressFilmStillBaseCss(baseCss: string): string {
  return replaceRequired(
    replaceRequired(
      baseCss,
      "../fonts/NotoSans.woff2",
      filmStillLatinFontPath,
    ),
    "../fonts/NotoSansSC.woff2",
    filmStillChineseFontPath,
  );
}

function lineDrawingFrame(frame: string): string {
  return [
    ["./styles/base.css", filmStillBaseCssPath],
    ["./styles/variant.css", lineDrawingVariantCssPath],
    ["./assets/editorial.webp", lineDrawingImagePath],
  ].reduce(
    (source, [search, replacement]) =>
      replaceRequired(source, search!, replacement!),
    frame,
  );
}

const filmStillFixturePlugin: Plugin = {
  configureServer(viteServer) {
    viteServer.middlewares.use(async (request, response, next) => {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      try {
        if (pathname === filmStillFixturePath) {
          const frame = await readFile(
            join(repositoryRoot, "resources", "template-sources", "shared", "frame.html"),
            "utf8",
          );
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(stressFilmStillFrame(frame));
          return;
        }
        if (pathname === lineDrawingFixturePath) {
          const frame = await readFile(
            join(repositoryRoot, "resources", "template-sources", "shared", "frame.html"),
            "utf8",
          );
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(lineDrawingFrame(frame));
          return;
        }
        if (pathname === filmStillBaseCssPath) {
          const baseCss = await readFile(
            join(repositoryRoot, "resources", "template-sources", "shared", "base.css"),
            "utf8",
          );
          response.setHeader("Content-Type", "text/css; charset=utf-8");
          response.end(stressFilmStillBaseCss(baseCss));
          return;
        }
        if (pathname === filmStillVariantCssPath) {
          response.setHeader("Content-Type", "text/css; charset=utf-8");
          response.end(await readFile(
            join(repositoryRoot, "resources", "template-sources", "variants", "film-still.css"),
            "utf8",
          ));
          return;
        }
        if (pathname === lineDrawingVariantCssPath) {
          response.setHeader("Content-Type", "text/css; charset=utf-8");
          response.end(await readFile(
            join(repositoryRoot, "resources", "template-sources", "variants", "line-drawing.css"),
            "utf8",
          ));
          return;
        }
        if (pathname === filmStillLatinFontPath || pathname === filmStillChineseFontPath) {
          response.setHeader("Content-Type", "font/woff2");
          response.end(await readFile(join(
            repositoryRoot,
            "resources",
            "fonts",
            pathname === filmStillLatinFontPath
              ? "noto-sans-variable.woff2"
              : "noto-sans-sc-variable.woff2",
          )));
          return;
        }
        if (pathname === filmStillImagePath) {
          response.setHeader("Content-Type", "image/webp");
          response.end(await readFile(join(
            repositoryRoot,
            "resources",
            "template-sources",
            "images",
            "cinema-still-composition-16x9.webp",
          )));
          return;
        }
        if (pathname === lineDrawingImagePath) {
          response.setHeader("Content-Type", "image/webp");
          response.end(await readFile(join(
            repositoryRoot,
            "resources",
            "template-sources",
            "images",
            "monochrome-line-art-16x9.webp",
          )));
          return;
        }
        if (pathname === historyFrameImagePath) {
          response.setHeader("Content-Type", "image/webp");
          response.end(await readFile(join(
            repositoryRoot,
            "resources",
            "template-sources",
            "images",
            "cinema-still-composition-16x9.webp",
          )));
          return;
        }
        if (pathname === historyFinalVideoPath) {
          response.setHeader("Accept-Ranges", "bytes");
          response.setHeader("Content-Type", "video/mp4");
          response.end(await readFile(join(
            repositoryRoot,
            "tests",
            "fixtures",
            "media",
            "input.mp4",
          )));
          return;
        }
        next();
      } catch (error) {
        next(error);
      }
    });
  },
  name: "onepix-film-still-layout-fixture",
};

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildExit(child: ChildProcess, timeout: number): Promise<boolean> {
  if (childExited(child)) return true;
  const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
  if (childExited(child)) return true;
  return Promise.race([exited, delay(timeout, false)]);
}

async function closeApplication(
  application: ElectronApplication,
  userDataDirectory: string,
): Promise<void> {
  const child = application.process();
  const gracefulClose = application.close().catch(() => undefined);
  await Promise.race([gracefulClose, delay(electronCloseTimeout)]);
  if (!childExited(child)) {
    child.kill("SIGTERM");
    await waitForChildExit(child, electronCloseTimeout);
  }
  if (!childExited(child)) {
    child.kill("SIGKILL");
    await waitForChildExit(child, electronCloseTimeout);
  }
  await rm(userDataDirectory, {
    force: true,
    maxRetries: 3,
    recursive: true,
    retryDelay: 50,
  });
  if (!childExited(child)) {
    throw new Error("Renderer layout Electron process did not exit");
  }
}

async function closeRuntime(runtime: LayoutRuntime | undefined): Promise<void> {
  if (runtime !== undefined) {
    await closeApplication(runtime.application, runtime.userDataDirectory);
  }
}

async function launchRuntime(width: number, height: number, durableTasks = false, conversationDetail?: unknown, agentModels = false, historyVideoPreviews = false): Promise<LayoutRuntime> {
  if (conversationDetail) conversationDetail = taskSessionDetailViewSchema.parse(conversationDetail);
  const userDataDirectory = await mkdtemp(join(tmpdir(), "onepix-renderer-layout-"));
  let application: ElectronApplication | undefined;
  try {
    application = await _electron.launch({
      args: [electronMain, origin, userDataDirectory, String(width), String(height)],
      chromiumSandbox: true,
      cwd: desktopRoot,
      executablePath: electronExecutable,
      env: { ...process.env, ONEPIX_LAYOUT_RESOURCES: JSON.stringify(layoutResources), ONEPIX_LAYOUT_DURABLE_TASKS: String(durableTasks), ONEPIX_LAYOUT_AGENT_MODELS: String(agentModels), ONEPIX_LAYOUT_HISTORY_VIDEO: String(historyVideoPreviews), ...(conversationDetail ? {ONEPIX_LAYOUT_CONVERSATION_DETAIL: JSON.stringify(conversationDetail)} : {}) },
      timeout: electronLaunchTimeout,
    });
    const page = await application.firstWindow({ timeout: electronLaunchTimeout });
    await page.waitForLoadState("domcontentloaded");
    if (agentModels) {
      agentCurrentSessionValueSchema.parse(await page.evaluate(() => window.onePix.agent.current()));
    }
    // Validate the same responses the real preload decodes, on the trusted test
    // side. The renderer fixture cannot silently accept obsolete shapes.
    for (const record of layoutResources) {
      for (const action of [
        { kind: "list", resource_kind: record.descriptor.ref.kind, lifecycle: "live" },
        { kind: "get", identity: { kind: record.descriptor.ref.kind, scope: record.descriptor.ref.scope, id: record.descriptor.ref.id } },
        { kind: "read", page: { ref: record.descriptor.ref, offset: 0, limit: 65536 } },
        { kind: "pending" },
        { kind: "changes", after_revision: 0 },
        ...(record.descriptor.ref.kind === "skill" || record.descriptor.ref.kind === "style" ? [{ kind: "effect_for_resource", identity: { kind: record.descriptor.ref.kind, scope: record.descriptor.ref.scope, id: record.descriptor.ref.id } }] : []),
      ]) {
        taskResourceResultSchema.parse(await page.evaluate(action => window.onePix.taskResources.settings({ target: { kind: "workspace" }, action } as Parameters<typeof window.onePix.taskResources.settings>[0]), action));
      }
    }
    if (conversationDetail) {
      taskSessionPageViewSchema.parse(await page.evaluate(() => window.onePix.taskSession.list({schema_version:1,page_size:100})));
      taskSessionDetailViewSchema.parse(await page.evaluate(id => window.onePix.taskSession.get({schema_version:1,task_session_id:id}), (conversationDetail as {task_session_id:import("@onepix/domain").TaskSessionId}).task_session_id));
    }
    return { application, page, userDataDirectory };
  } catch (error) {
    if (application !== undefined) {
      await closeApplication(application, userDataDirectory);
    } else {
      await rm(userDataDirectory, { force: true, recursive: true });
    }
    throw error;
  }
}

async function navigateCentralSurface(
  runtime: LayoutRuntime,
  target: "History task" | "New task" | "Settings" | "Assets",
  width: number,
  height: number,
  newTaskLabel = "New task",
): Promise<void> {
  const { page } = runtime;
  const compact = width < 760;
  if (compact) {
    await page.setViewportSize({ height, width: 800 });
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await expect.poll(() => page.locator("main").getAttribute("data-layout"))
      .toBe("medium");
  }
  if (target === "History task") {
    await page.getByRole("button", { name: "More actions for Current launch reel" }).click();
    await page.getByRole("menuitem", { exact: true, name: "View result" }).click();
  } else if (target === "Assets") {
    await page.getByTestId("configuration-nav").getByRole("button", { exact: true, name: "Assets" }).click();
  } else {
    await page.getByRole("button", { exact: true, name: target === "New task" ? newTaskLabel : target }).click();
  }
  if (compact) {
    await page.setViewportSize({ height, width });
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await expect.poll(() => page.locator("main").getAttribute("data-layout"))
      .toBe("compact");
  }
}

function conversationLayoutDetail() {
  const id = `task_session_${"c".repeat(26)}`;
  return taskSessionDetailViewSchema.parse({
    schema_version: 1,
    task_session_id: id,
    display_title: "Conversation layout fixture",
    kind: "agent",
    phase: "conversing",
    revision: 1,
    output_policy: "global",
    created_at: "2026-09-02T00:00:00Z",
    updated_at: "2026-09-02T00:00:00Z",
    agent_attempt_ids: [],
    conversation: Array.from({ length: 40 }, (_, sequence) => ({
      schema_version: 1,
      task_session_id: id,
      event_id: `task_session_event_${String(sequence).padStart(26, "0")}`,
      sequence,
      timestamp: "2026-09-02T00:00:00Z",
      payload: sequence % 2 === 0
        ? { type: "user.message", message: `Feedback ${sequence}` }
        : { type: "assistant.reply", message: `Reply ${sequence}`, decision: "continue", rolling_summary: "Summary", rolling_summary_revision: sequence },
    })),
    runs: [],
    agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [] } },
    creation: {
      schema_version: 2,
      task_session_id: id,
      creation_id: "layout_work",
      aggregate_revision: 1,
      document_revision: 1,
      current_stage: "brief",
      current_mode: "interactive",
      phase: "working",
      recoverable_status: { code: "ready_to_continue", label: "Ready to continue" },
      artifact_previews: { items: [], offset: 0, total_count: 0 },
      confirmations: { items: [], offset: 0, total_count: 0 },
    },
  });
}

async function overlappingRects(
  page: Page,
  selectors: readonly string[],
): Promise<string[]> {
  return page.evaluate((candidateSelectors) => {
    const elements = candidateSelectors.flatMap((selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((element) => ({
        element,
        name: `${selector}:${element.textContent?.trim() ?? ""}`,
        rect: element.getBoundingClientRect(),
      }))
    );
    const overlaps: string[] = [];
    for (const [index, first] of elements.entries()) {
      for (const second of elements.slice(index + 1)) {
        if (
          first.element.contains(second.element) ||
          second.element.contains(first.element)
        ) {
          continue;
        }
        const horizontal =
          Math.min(first.rect.right, second.rect.right) -
          Math.max(first.rect.left, second.rect.left);
        const vertical =
          Math.min(first.rect.bottom, second.rect.bottom) -
          Math.max(first.rect.top, second.rect.top);
        if (horizontal > 0.5 && vertical > 0.5) {
          overlaps.push(`${first.name} / ${second.name}`);
        }
      }
    }
    return overlaps;
  }, [...selectors]);
}

async function localizedLayoutGeometry(
  page: Page,
  viewportWidth: number,
): Promise<{
  readonly clipped: readonly string[];
  readonly documentOverflow: boolean;
  readonly ellipsized: readonly string[];
  readonly lang: string;
  readonly listOverflow: readonly string[];
  readonly order: readonly string[];
  readonly outOfViewport: readonly string[];
  readonly sectionOverlaps: readonly string[];
}> {
  return page.evaluate((width) => {
    const visible = (element: HTMLElement): boolean => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" &&
        rect.width > 0 && rect.height > 0;
    };
    const named = (element: HTMLElement): string =>
      element.getAttribute("aria-label") ??
      element.getAttribute("name") ??
      element.className ??
      element.tagName;
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(
        ".band-content, button, input, select, textarea, output, " +
          ".template-grid, .history-detail, .provider-editor__fields",
      ),
    ].filter(visible);
    const lists = [
      ...document.querySelectorAll<HTMLElement>(
        ".batch-progress-list, .provider-list, .history-list, .history-frames",
      ),
    ].filter(visible);
    const sections = [
      ...document.querySelectorAll<HTMLElement>("main > .workbench-band"),
    ].filter(visible);
    const overflowed = candidates.filter(
      (element) => element.scrollWidth > element.clientWidth + 1,
    );
    return {
      clipped: overflowed
        .filter((element) => getComputedStyle(element).textOverflow !== "ellipsis")
        .map(named),
      documentOverflow:
        document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      ellipsized: overflowed
        .filter((element) => getComputedStyle(element).textOverflow === "ellipsis")
        .map(named),
      lang: document.documentElement.lang,
      listOverflow: lists
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(named),
      order: [
        ...document.querySelectorAll<HTMLElement>("main section[id]"),
      ].map(({ id }) => id),
      outOfViewport: candidates
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left < -0.5 || rect.right > width + 0.5;
        })
        .map(named),
      sectionOverlaps: sections.flatMap((section, index) => {
        const next = sections[index + 1];
        if (next === undefined) return [];
        return next.getBoundingClientRect().top <
            section.getBoundingClientRect().bottom - 0.5
          ? [`${named(section)} / ${named(next)}`]
          : [];
      }),
    };
  }, viewportWidth);
}

beforeAll(async () => {
  const candidate = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [filmStillFixturePlugin, react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  try {
    await candidate.listen();
    const address = candidate.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") {
      throw new Error("Renderer layout server has no TCP address");
    }
    origin = `http://127.0.0.1:${address.port}`;
    server = candidate;
  } catch (error) {
    await candidate.close();
    throw error;
  }
}, 30_000);

afterAll(async () => {
  await server?.close();
}, 30_000);

describe("onePix renderer Electron layout fixture", () => {
  it("fails closed when fixture font substitutions are missing or ambiguous", () => {
    expect(() => stressFilmStillBaseCss("body {}")).toThrow(
      /NotoSans\.woff2/u,
    );
    expect(() =>
      stressFilmStillBaseCss(
        [
          'src: url("../fonts/NotoSans.woff2")',
          'src: url("../fonts/NotoSans.woff2")',
          'src: url("../fonts/NotoSansSC.woff2")',
        ].join("\n"),
      )
    ).toThrow(/NotoSans\.woff2/u);
  });

  it("fully tears down Electron and its isolated profile", async () => {
    const runtime = await launchRuntime(320, 844);
    const child = runtime.application.process();
    try {
      await closeRuntime(runtime);

      expect(childExited(child)).toBe(true);
      expect(runtime.page.isClosed()).toBe(true);
      expect(existsSync(runtime.userDataDirectory)).toBe(false);
    } finally {
      if (!childExited(child)) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.kill("SIGTERM");
        await Promise.race([
          exited,
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
      await rm(runtime.userDataDirectory, { force: true, recursive: true });
    }
  }, 20_000);

  it("centers the new Agent task composer at the task-detail content width", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1_920, 1_080);
      await navigateCentralSurface(runtime, "New task", 1_920, 1_080);
      await runtime.page.getByRole("button", { exact: true, name: "Start" }).waitFor();

      const geometry = await runtime.page.evaluate(() => {
        const composer = document.querySelector<HTMLElement>(
          ".new-task-workspace .agent-composer",
        )!;
        const content = composer.closest<HTMLElement>(".band-content")!;
        const composerBox = composer.getBoundingClientRect();
        const contentBox = content.getBoundingClientRect();
        return {
          documentOverflows:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
          leftInset: composerBox.left - contentBox.left,
          rightInset: contentBox.right - composerBox.right,
          width: composerBox.width,
        };
      });

      expect(geometry.documentOverflows).toBe(false);
      expect(geometry.width).toBeLessThanOrEqual(1_040);
      expect(geometry.leftInset).toBeGreaterThan(0);
      expect(Math.abs(geometry.leftInset - geometry.rightInset)).toBeLessThanOrEqual(1);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each(["new task", "conversation"] as const)("keeps the unfocused $0 composer outlined with room for an initial brief", async (surface) => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(900, 600, true, conversationLayoutDetail(), true);
      const { page } = runtime;
      if (surface === "new task") await navigateCentralSurface(runtime, "New task", 900, 600);
      else await page.getByRole("button", { exact: true, name: "Conversation layout fixture" }).click();
      const textarea = page.locator(".agent-composer textarea");
      await textarea.scrollIntoViewIfNeeded();
      for (const [theme, color] of [["light", "rgb(216, 223, 220)"], ["dark", "rgb(53, 64, 61)"]] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
        const border = await textarea.evaluate(input => {
          const style = getComputedStyle(input);
          return {
            focused: document.activeElement === input,
            width: style.borderTopWidth,
            style: style.borderTopStyle,
            color: style.borderTopColor,
            height: input.getBoundingClientRect().height,
            writingHeight: input.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
            lineHeight: parseFloat(style.lineHeight),
          };
        });
        expect(border).toEqual(expect.objectContaining({ focused: false, width: "1px", style: "solid", color }));
        if (surface === "new task") expect(border.writingHeight / border.lineHeight).toBeGreaterThanOrEqual(7);
        else expect(border.height).toBe(64);
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([
    { width: 390, height: 500, theme: "light" },
    { width: 900, height: 600, theme: "dark" },
  ] as const)(
    "keeps conversation controls reachable with overflowing references at $width x $height",
    async ({ width, height, theme }) => {
      const detail = conversationLayoutDetail();
      const references = Array.from({ length: 16 }, (_, index) => ({
        schema_version: 1,
        id: `agent_file_${index.toString(16).padStart(32, "0")}`,
        digest: index.toString(16).padStart(64, "0"),
        display_name: index === 0
          ? "Reference directory"
          : `Project reference ${index + 1} — source footage for the scene reconstruction.mp4`,
        kind: index === 0 ? "directory" : "video",
        scope: { kind: "global" },
      }));
      const runtime = await launchRuntime(Math.max(width, 800), height, true, {
        ...detail,
        agent_composition: {
          schema_version: 3,
          source_selections: {
            knowledge: [knowledgeDescriptor.ref, contextDescriptor.ref],
            context_attachments: [contextDescriptor.ref],
            skills: [skillDescriptor.ref],
            style: { schema_version: 1, preset: styleDescriptor.ref },
          },
          file_references: references,
        },
      }, true);
      try {
        const { page } = runtime;
        page.setDefaultTimeout(5_000);
        await page.emulateMedia({ colorScheme: theme });
        await page.getByRole("button", { exact: true, name: detail.display_title }).click();
        await page.setViewportSize({ width, height });
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
        const tray = page.getByRole("group", { name: "Added context" });
        const files = tray.locator('.agent-composer-attachment[data-kind="file"]');
        await expect.poll(() => files.count()).toBe(references.length);
        for (const label of ["Reference directory", "Language guidance", "Context notes", "brand-tone", "Editorial"]) {
          await tray.getByText(label, { exact: true }).waitFor({ state: "attached" });
        }
        await page.locator(".task-session-composer .agent-model-settings").waitFor({ state: "attached" });
        expect(await page.locator(".agent-composer-toolbar .agent-composer-attachment").count()).toBe(0);
        const input = page.getByRole("textbox", { name: "Message" });
        const send = page.getByRole("button", { exact: true, name: "Start" });
        const geometry = await tray.evaluate(element => {
          const composer = element.closest(".agent-composer")!;
          const trayRect = element.getBoundingClientRect();
          const inputRect = composer.querySelector("textarea")!.getBoundingClientRect();
          const modelRect = composer.querySelector(".agent-model-settings")!.getBoundingClientRect();
          const samples = new Map<string | undefined, HTMLElement>();
          for (const chip of element.querySelectorAll<HTMLElement>(".agent-composer-attachment")) {
            samples.set(chip.dataset.kind, chip);
          }
          const styles = [...samples.values()].map(chip => {
            const css = getComputedStyle(chip);
            return {
              color: `${css.backgroundColor} ${css.borderColor} ${css.color}`,
              fontSize: css.fontSize,
              height: chip.getBoundingClientRect().height,
            };
          });
          return {
            kinds: [...samples.keys()].sort(),
            placement: inputRect.bottom <= trayRect.top && trayRect.bottom <= modelRect.top,
            colorCount: new Set(styles.map(style => style.color)).size,
            fontSizeCount: new Set(styles.map(style => style.fontSize)).size,
            heightCount: new Set(styles.map(style => style.height)).size,
            trayHeight: trayRect.height,
            scrolls: element.scrollHeight > element.clientHeight,
            horizontalOverflow: element.scrollWidth > element.clientWidth + 1,
          };
        });
        expect(geometry).toMatchObject({
          kinds: ["context", "file", "knowledge", "skill", "style"],
          placement: true,
          colorCount: 5,
          fontSizeCount: 1,
          heightCount: 1,
          scrolls: true,
          horizontalOverflow: false,
        });
        expect(geometry.trayHeight).toBeLessThanOrEqual(53);
        const reachable = (element: HTMLElement | SVGElement) => {
          const { left, right, top, bottom } = element.getBoundingClientRect();
          return top >= 0 && bottom <= innerHeight &&
            element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
        };
        await expect.poll(async () => ({ input: await input.evaluate(reachable), send: await send.evaluate(reachable) }))
          .toEqual({ input: true, send: true });
        await input.fill("Keep the original soundtrack.");
        await send.click({ trial: true });

        await tray.scrollIntoViewIfNeeded();
        const trayBox = (await tray.boundingBox())!;
        const lastRemove = tray.getByRole("button", { name: `Remove reference ${references.at(-1)!.display_name}` });
        expect(await lastRemove.evaluate(reachable)).toBe(false);
        const scrollBefore = await tray.evaluate(element => element.scrollTop);
        await page.mouse.move(trayBox.x + trayBox.width / 2, trayBox.y + trayBox.height / 2);
        await page.mouse.wheel(0, trayBox.height);
        await expect.poll(() => tray.evaluate(element => element.scrollTop)).toBeGreaterThan(scrollBefore);
        await lastRemove.scrollIntoViewIfNeeded();
        await expect.poll(() => lastRemove.evaluate(reachable)).toBe(true);
        await lastRemove.click();
        await expect.poll(() => files.count()).toBe(references.length - 1);
        await input.scrollIntoViewIfNeeded();
        expect(await input.evaluate(reachable)).toBe(true);
        expect(await send.evaluate(reachable)).toBe(true);
      } finally {
        await closeRuntime(runtime);
      }
    },
    20_000,
  );

  it("keeps an existing manual task's conversation compact when editing", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      const detail = { ...conversationLayoutDetail(), kind: "manual", phase: "idle", manual_draft: defaultTaskCreationDraft("script") };
      runtime = await launchRuntime(900, 600, true, detail, true);
      const { page } = runtime;
      await page.getByRole("button", { exact: true, name: detail.display_title }).click();
      await page.getByRole("button", { exact: true, name: "Edit and generate again" }).click();
      await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
      const textarea = page.locator(".new-task-workspace .task-session-composer textarea");
      await textarea.waitFor();
      expect(await textarea.evaluate(input => input.getBoundingClientRect().height)).toBe(64);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([
    { surface: "new Agent", width: 1280 },
    { surface: "new manual", width: 1280 },
    { surface: "existing Agent", width: 1280 },
    { surface: "existing manual", width: 1280 },
    { surface: "new Agent", width: 390 },
    { surface: "new manual", width: 390 },
    { surface: "existing Agent", width: 390 },
    { surface: "existing manual", width: 390 },
  ] as const)("shows task metadata only during creation for $surface at $width px", async ({surface, width}) => {
    let runtime: LayoutRuntime | undefined;
    try {
      const existing = surface.startsWith("existing");
      const manual = surface.endsWith("manual");
      const detail = manual && existing
        ? { ...conversationLayoutDetail(), kind: "manual", phase: "idle", manual_draft: defaultTaskCreationDraft("script") }
        : conversationLayoutDetail();
      runtime = await launchRuntime(1280, 800, true, detail, true);
      const { page } = runtime;
      if (existing) {
        await page.getByRole("button", {exact: true, name: detail.display_title}).click();
        if (manual) await page.getByRole("button", {exact: true, name: "Edit and generate again"}).click();
      } else {
        await page.getByRole("button", {name: "Create folder project"}).click();
        await page.getByRole("dialog", {name: "Create folder project"}).getByRole("button", {name: "Create and open"}).click();
        await navigateCentralSurface(runtime, "New task", 1280, 800);
        await page.getByRole("combobox", {exact: true, name: "Project"}).selectOption(`project_${"p".repeat(26)}`);
      }
      if (manual) {
        const toggle = page.getByRole("switch", {exact: true, name: "Manual parameters"});
        if (await toggle.getAttribute("aria-checked") !== "true") await toggle.click();
        expect(await toggle.getAttribute("aria-checked")).toBe("true");
      }
      await page.setViewportSize({width, height: 800});
      const settings = page.getByRole("group", {exact: true, name: "Task settings"});
      if (existing) {
        if (!manual) await page.locator(".task-session-route--agent .task-session-composer").waitFor();
        expect(await settings.count()).toBe(0);
        return;
      }
      await settings.waitFor();
      expect(await settings.locator("[aria-expanded], details, [hidden]").count()).toBe(0);
      expect(await settings.getByRole("button", {exact: true, name: "Task settings"}).count()).toBe(0);
      expect(await settings.getByRole("textbox", {exact: true, name: "Name"}).isEditable()).toBe(true);
      expect(await settings.getByRole("combobox", {exact: true, name: "Project"}).isEnabled()).toBe(true);
      expect(await settings.getByText("Output", {exact: true}).count()).toBe(0);
      const geometry = await settings.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const fields = [...element.querySelectorAll<HTMLElement>(".task-settings-row__field")].map(field => {
          const rect = field.getBoundingClientRect();
          return {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom};
        });
        return {fields, left: bounds.left, right: bounds.right, height: bounds.height,
          overflow: element.scrollWidth > element.clientWidth,
          documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth};
      });
      expect(geometry.fields).toHaveLength(2);
      expect(new Set(geometry.fields.map(field => Math.round(field.top))).size).toBe(1);
      expect(geometry.height).toBeLessThanOrEqual(width === 390 ? 82 : 60);
      for (let i = 0; i < geometry.fields.length; i++) {
        const field = geometry.fields[i]!;
        expect(field.left).toBeGreaterThanOrEqual(geometry.left);
        expect(field.right).toBeLessThanOrEqual(geometry.right);
        if (i > 0) expect(field.left).toBeGreaterThanOrEqual(geometry.fields[i - 1]!.right);
      }
      expect(geometry.overflow).toBe(false);
      expect(geometry.documentOverflow).toBe(false);
      if (process.env.ONEPIX_LAYOUT_SCREENSHOTS === "true") {
        await page.locator("main").screenshot({path: join(tmpdir(), `onepix-task-settings-${surface.replaceAll(" ", "-")}-${width}.png`)});
        await settings.screenshot({path: join(tmpdir(), `onepix-task-settings-${surface.replaceAll(" ", "-")}-${width}-row.png`)});
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([
    { surface: "new task", width: 390 },
    { surface: "new task", width: 900 },
    { surface: "conversation", width: 390 },
    { surface: "conversation", width: 900 },
  ] as const)("scrolls to every expanded model setting in the $surface composer at $width x 500", async ({ surface, width }) => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(Math.max(width, 800), 500, true, conversationLayoutDetail(), true);
      const { page } = runtime;
      if (surface === "new task") await navigateCentralSurface(runtime, "New task", width, 500);
      else {
        await page.getByRole("button", { exact: true, name: "Conversation layout fixture" }).click();
        await page.setViewportSize({ width, height: 500 });
      }
      await page.getByRole("button", { exact: true, name: "Model settings" }).click();
      const lastModel = page.getByRole("combobox", { exact: true, name: "Transcription" });
      // Verification feedback can make the summary taller than the composer
      // viewport. Scroll an actual model field into view before targeting it.
      const pointer = await page.locator(".agent-composer__body").evaluate(body => {
        const model = body.querySelector<HTMLElement>(".agent-model-settings")!;
        const fields = model.querySelector<HTMLElement>(".agent-model-settings__fields")!;
        fields.scrollTop = 0;
        body.scrollTop += fields.getBoundingClientRect().top - body.getBoundingClientRect().top;
        const panel = fields.getBoundingClientRect();
        const viewport = body.getBoundingClientRect();
        const top = Math.max(viewport.top, panel.top), bottom = Math.min(viewport.bottom, panel.bottom);
        const x = panel.left + panel.width / 2, y = Math.min(top + 8, (top + bottom) / 2);
        return {x, y, scrollTop: body.scrollTop + fields.scrollTop,
          fieldsVisible: bottom > top, wheelHitsFields: fields.contains(document.elementFromPoint(x, y))};
      });
      expect(pointer.fieldsVisible).toBe(true);
      expect(pointer.wheelHitsFields).toBe(true);
      await page.mouse.move(pointer.x, pointer.y);
      await page.mouse.wheel(0, 10_000);
      await expect.poll(() => page.locator(".agent-composer__body").evaluate(body => {
        const fields = body.querySelector<HTMLElement>(".agent-model-settings__fields")!;
        return body.scrollTop + fields.scrollTop;
      })).toBeGreaterThan(pointer.scrollTop);
      const geometry = await page.evaluate(() => {
        const composer = document.querySelector<HTMLElement>(".agent-composer")!;
        const body = composer.querySelector<HTMLElement>(".agent-composer__body")!;
        const fields = composer.querySelector<HTMLElement>(".agent-model-settings__fields")!;
        const model = composer.querySelector<HTMLElement>(".agent-model-settings")!;
        const last = fields.querySelector<HTMLElement>("label:last-child select")!;
        const footer = composer.querySelector<HTMLElement>(".agent-planning-actions")!;
        const atCenter = (element: HTMLElement) => {
          const rect = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        };
        return {
          ancestors: [composer, body, model, fields].map(element => ({ className: element.className, height: element.clientHeight, scrollHeight: element.scrollHeight, scrollTop: element.scrollTop, top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom })),
          lastModelHeight: last.getBoundingClientRect().height,
          lastModelReachable: atCenter(last) && [composer, body, model, fields].every(element => {
            const outer = element.getBoundingClientRect();
            const inner = last.getBoundingClientRect();
            return inner.top >= outer.top && inner.bottom <= outer.bottom;
          }),
          footerReachable: atCenter(footer),
          footerInViewport: footer.getBoundingClientRect().bottom <= innerHeight,
          modelFieldsOverflow: fields.scrollWidth > fields.clientWidth,
          composerOverflow: composer.scrollWidth > composer.clientWidth,
          documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      expect(geometry.lastModelReachable, JSON.stringify(geometry)).toBe(true);
      expect(geometry.lastModelHeight).toBe(38);
      expect(geometry.footerReachable).toBe(true);
      expect(geometry.footerInViewport).toBe(true);
      expect(geometry.modelFieldsOverflow).toBe(false);
      expect(geometry.composerOverflow).toBe(false);
      expect(geometry.documentOverflow).toBe(false);
      await lastModel.focus();
      expect(await lastModel.evaluate(model => document.activeElement === model)).toBe(true);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([
    { width: 1_920, locale: "en-US" },
    { width: 1_920, locale: "zh-CN" },
    { width: 900, locale: "zh-CN" },
    { width: 390, locale: "zh-CN" },
  ] as const)("packs $locale creation options into responsive rows at $width px", async ({ width, locale }) => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(width, 900, true);
      const { page } = runtime;
      if (locale === "zh-CN") {
        await navigateCentralSurface(runtime, "Settings", width, 900);
        await page.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
        await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
      }
      const t = createTranslate(locale);
      await navigateCentralSurface(runtime, "New task", width, 900, t("workspace.newTask"));
      const research = page.getByRole("checkbox", { name: t("research.allow") });
      await expect.poll(() => research.isVisible()).toBe(true);
      expect(await research.isChecked()).toBe(true);
      const researchBox = (await research.boundingBox())!;
      expect(researchBox.width).toBeLessThanOrEqual(18);
      if (width === 1_920) {
        const mode = (await page.getByRole("combobox", { name: t("creation.mode") }).boundingBox())!;
        const toolbar=page.locator(".agent-composer-toolbar");
        expect(await toolbar.getByRole("combobox",{name:t("creation.mode")}).count()).toBe(1);
        const context=(await toolbar.getByRole("button",{name:t("agent.action.addContext")}).boundingBox())!;
        const toolbarBox=(await toolbar.boundingBox())!,researchChoice=(await research.locator("..").boundingBox())!;
        expect(mode.x).toBeGreaterThanOrEqual(toolbarBox.x);
        expect(mode.x+mode.width).toBeLessThanOrEqual(toolbarBox.x+toolbarBox.width);
        expect(mode.x+mode.width).toBeLessThanOrEqual(researchChoice.x);
        expect(researchChoice.x+researchChoice.width).toBeLessThanOrEqual(context.x);
        expect(Math.abs(mode.y-researchChoice.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(mode.y-context.y)).toBeLessThanOrEqual(1);
        expect(mode.height).toBe(38);
        expect((await research.locator("..").boundingBox())!.height).toBe(38);
        expect(researchBox.x).toBeLessThan(context.x);

      }
      if (process.env.ONEPIX_LAYOUT_SCREENSHOTS === "true") {
        await page.locator("main").screenshot({ path: join(tmpdir(), `onepix-creation-${locale}-${width}.png`) });
      }
      expect(await page.locator(".new-agent-task-composer").getByRole("spinbutton").count()).toBe(0);
      expect(await page.locator(".new-agent-task-composer").getByRole("checkbox",{name:t("creation.limitCost")}).count()).toBe(0);
      await research.uncheck();
      await research.check();
      expect(await page.locator(".new-agent-task-composer").getByRole("spinbutton").count()).toBe(0);
      expect(await overlappingRects(page, [".new-agent-task-composer .field-label", ".creation-checkbox"])).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);

      await page.getByRole("switch", { name: t("agent.mode.manualToggle") }).click();
      await page.getByRole("combobox", { name: t("tasks.template"), exact: true }).waitFor();
      await page.locator(".advanced-disclosure > summary").click();
      const controls = await page.evaluate(() => {
        const grid = document.querySelector<HTMLElement>(".quick-create-grid")!;
        const fields = [...grid.children].filter(element => !element.querySelector("textarea"));
        const rows = fields.map(element => element.getBoundingClientRect().top);
        const singleLineControls = [...document.querySelectorAll<HTMLElement>(
          '.quick-create-form .field-label select, .quick-create-form .field-label input:not([type="checkbox"]), .quick-create-form .audio-field button',
        )].map(element => element.getBoundingClientRect().height);
        const checkbox = document.querySelector<HTMLInputElement>('.quick-create-grid input[type="checkbox"]')!;
        return {
          checkboxWidth: checkbox.getBoundingClientRect().width,
          columns: Math.max(...rows.map(top => rows.filter(candidate => Math.abs(candidate - top) <= 1).length)),
          heights: singleLineControls,
          overflow: grid.scrollWidth > grid.clientWidth,
          numberWidth: grid.querySelector<HTMLInputElement>('input[type="number"]')!.getBoundingClientRect().width,
          textareaWidth: grid.querySelector("textarea")!.getBoundingClientRect().width,
          width: grid.clientWidth,
        };
      });
      expect(controls.checkboxWidth).toBeLessThanOrEqual(18);
      expect(controls.heights.length).toBeGreaterThan(6);
      for (const height of controls.heights) expect(height).toBe(38);
      expect(controls.overflow).toBe(false);
      expect(Math.abs(controls.textareaWidth - controls.width)).toBeLessThanOrEqual(1);
      if (width === 1_920) {
        expect(controls.columns).toBeGreaterThan(2);
        expect(controls.numberWidth).toBeLessThanOrEqual(200);
      }
      expect(await overlappingRects(page, [".quick-create-grid > .field-label", ".advanced-grid > .field-label"])).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
      if (process.env.ONEPIX_LAYOUT_SCREENSHOTS === "true") {
        await page.locator("main").screenshot({ path: join(tmpdir(), `onepix-manual-${locale}-${width}.png`) });
      }
      for (const [kind, selector] of [
        ["assets", ".asset-create-grid"],
        ["avatar", ".digital-human-grid"],
        ["motion", ".image-to-video-grid"],
        ["transfer", ".action-transfer-grid"],
        ["batch", ".batch-create-grid"],
      ] as const) {
        await page.getByRole("group", { name: t("tasks.sourceGroup"), exact: true })
          .getByRole("button", { name: t(`tasks.source.${kind}`), exact: true }).click();
        await page.locator(selector).waitFor();
        const geometry = await page.locator(selector).evaluate(grid => ({
          overflow: grid.scrollWidth > grid.clientWidth,
          textareaWidth: grid.querySelector("textarea")!.getBoundingClientRect().width,
          width: grid.clientWidth,
          heights: [...grid.querySelectorAll<HTMLElement>('select, input:not([type="checkbox"]), button')]
            .map(element => element.getBoundingClientRect().height),
        }));
        expect(geometry.overflow).toBe(false);
        expect(Math.abs(geometry.textareaWidth - geometry.width)).toBeLessThanOrEqual(1);
        for (const height of geometry.heights) expect(height).toBe(38);
        expect(await overlappingRects(page, [`${selector} > .field-label`])).toEqual([]);
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 30_000);

  it("keeps global model controls aligned with verification feedback above the grid", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1_280, 900);
      const { page } = runtime;
      await page.evaluate(async () => {
        const provider = (await window.onePix.providers.list())[0]!;
        await window.onePix.providers.update({
          profile_id: provider.profile_id,
          enabled: true,
          model_ids: ["layout-planning-model"],
        });
        const selection = {
          profile_id: provider.profile_id,
          provider_id: provider.provider_id,
          model_id: "layout-planning-model",
        };
        await window.onePix.providers.setGlobalModelSettings({
          agent_defaults: { planning: selection },
          defaults: { text: selection },
        });
      });
      await navigateCentralSurface(runtime, "Settings", 1_280, 900);
      await page.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
      const t = createTranslate("zh-CN");
      const heading = page.locator(".global-model-settings__description");
      await heading.getByRole("button", { name: t("providers.retryPlanningVerification") }).waitFor();
      for (const width of [1_280, 390]) {
        await page.setViewportSize({ height: 900, width });
        await page.evaluate(() => window.dispatchEvent(new Event("resize")));
        await expect.poll(() => page.locator("main").getAttribute("data-layout"))
          .toBe(width === 390 ? "compact" : "wide");
        const geometry = await page.evaluate(() => {
          const section = document.querySelector<HTMLElement>(".global-model-settings")!;
          const grid = section.querySelector<HTMLElement>(".global-model-settings__grid")!;
          const description = section.querySelector<HTMLElement>(".global-model-settings__description")!;
          const controls = [...grid.querySelectorAll("select")].map(select => {
            const rect = select.getBoundingClientRect();
            return { top: rect.top, left: rect.left, height: rect.height, value: select.value };
          });
          const feedback = description.querySelector<HTMLElement>('[role="alert"]')!;
          return {
            controls,
            columns: getComputedStyle(grid).gridTemplateColumns.split(/\s+/u).length,
            feedbackAboveGrid: feedback.getBoundingClientRect().bottom <= grid.getBoundingClientRect().top,
            retryInDescription: description.contains(section.querySelector(".planning-verification__retry")),
            documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            sectionOverflow: section.scrollWidth > section.clientWidth,
          };
        });
        expect(geometry.controls).toHaveLength(9);
        expect(geometry.controls.map(control => control.height)).toEqual(Array(9).fill(38));
        expect(await page.locator(".global-model-settings__grid").getByRole("combobox", { name: t("reasoning.label") }).inputValue()).toBe("auto");
        expect(geometry.columns).toBe(width === 390 ? 1 : 2);
        if (width === 1_280) {
          expect(geometry.controls[0]!.top).toBe(geometry.controls[1]!.top);
        } else {
          expect(geometry.controls[0]!.left).toBe(geometry.controls[1]!.left);
          expect(geometry.controls[1]!.top).toBeGreaterThan(geometry.controls[0]!.top);
        }
        expect(geometry.feedbackAboveGrid).toBe(true);
        expect(geometry.retryInDescription).toBe(true);
        expect(geometry.documentOverflow).toBe(false);
        expect(geometry.sectionOverflow).toBe(false);
        if (process.env.ONEPIX_LAYOUT_SCREENSHOTS === "true") {
          await page.locator(".global-model-settings").screenshot({
            path: join(tmpdir(), `onepix-global-model-verification-${width}.png`),
          });
          await writeFile(
            join(tmpdir(), `onepix-global-model-verification-${width}.json`),
            JSON.stringify({ width, geometry }, null, 2),
          );
        }
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 30_000);

  it.each(viewports)(
    "renders nonblank contained geometry at $width px",
    async ({ height, layout, width }) => {
      let runtime: LayoutRuntime | undefined;
      try {
        runtime = await launchRuntime(width, height);
        const { application, page } = runtime;
        await navigateCentralSurface(runtime, "Settings", width, height);
        const languageSelect = page.getByRole("combobox", {
          name: "Interface language",
        });
        await languageSelect.waitFor();
        await languageSelect.selectOption("en-US");
        await expect.poll(() => page.evaluate(() => document.documentElement.lang))
          .toBe("en-US");
        await page.getByText("Utility ready").waitFor();
        await page.getByRole("button", {
          name: "OpenAI-compatible Text",
        }).click();
        expect(await page.locator("[data-provider-settings]").count()).toBe(1);
        expect(await page.locator("[role=dialog]").count()).toBe(0);
        expect(
          await page.evaluate(() =>
            document.documentElement.scrollWidth === document.documentElement.clientWidth
          ),
        ).toBe(true);
        expect(await overlappingRects(page, [
          "[data-provider-row]",
          "[data-provider-actions]",
        ])).toEqual([]);
        const settingsGeometry = await page.evaluate(() => {
          const modelControl = document.querySelector<
            HTMLInputElement | HTMLTextAreaElement
          >('[name="model_id"]');
          return {
            bodyText: document.body.innerText,
            modelControl: modelControl === null ? undefined : {
                clientHeight: modelControl.clientHeight,
                clientWidth: modelControl.clientWidth,
                scrollHeight: modelControl.scrollHeight,
                scrollWidth: modelControl.scrollWidth,
                tagName: modelControl.tagName,
                value: modelControl.value,
            },
          };
        });
        await navigateCentralSurface(runtime, "New task", width, height);
        const visitedSurfaces = ["tasks"];
        await page.getByRole("button", { exact: true, name: "Start" }).waitFor();
        const agentComposerGeometry = await page.evaluate(() => {
          const footer = document.querySelector<HTMLElement>(".agent-planning-actions");
          const toolbar = document.querySelector<HTMLElement>(".agent-composer-toolbar");
          const context = document.querySelector<HTMLElement>(
            '.agent-attachment-button[title="Add context"]',
          );
          const skill = document.querySelector<HTMLElement>(
            '.agent-attachment-button[title="Add skill"]',
          );
          const run = document.querySelector<HTMLElement>(".agent-run-control");
          const runRect = run?.getBoundingClientRect();
          return {
            controlsShareFooter: footer !== null && toolbar !== null &&
              context !== null && skill !== null && run !== null &&
              footer.contains(toolbar) && toolbar.contains(context) &&
              toolbar.contains(skill) && footer.contains(run),
            documentOverflow:
              document.documentElement.scrollWidth >
                document.documentElement.clientWidth,
            runControlIsCompact: runRect !== undefined &&
              runRect.width <= 40 && runRect.height <= 40 &&
              run?.textContent?.trim() === "",
          };
        });
        expect(agentComposerGeometry).toEqual({
          controlsShareFooter: true,
          documentOverflow: false,
          runControlIsCompact: true,
        });
        await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
        await page.getByRole("combobox", { exact: true, name: "Rendering style" }).waitFor();
        await page.getByRole("button", { exact: true, name: "Batch" }).click();
        const layoutTopics = Array.from(
          { length: 100 },
          (_, index) =>
            `Topic ${String(index + 1).padStart(3, "0")} keeps its status readable inside the bounded Batch row`,
        );
        await page.getByRole("textbox", { name: "Topics" }).fill(
          layoutTopics.join("\n"),
        );
        await page.getByRole("combobox", { exact: true, name: "Visual" })
          .selectOption({ index: 1 });
        await expect.poll(() =>
          page.getByRole("button", { exact: true, name: "Create" }).isEnabled()
        ).toBe(true);
        await page.getByRole("button", { exact: true, name: "Create" }).click();
        await page.getByRole("list", { name: "Batch items" }).waitFor();
        await expect.poll(() =>
          page.locator(".batch-progress-row").count()
        ).toBe(100);
        await page.locator(".batch-progress-status--running").waitFor();
        const batchGeometry = await page.evaluate((viewportWidth) => {
          const source = document.querySelector<HTMLElement>(".source-type-control");
          const create = document.querySelector<HTMLElement>(
            ".batch-create-form .action-button",
          );
          const cancel = document.querySelector<HTMLElement>(
            'button[aria-label="Cancel batch"]',
          );
          const list = document.querySelector<HTMLElement>(".batch-progress-list");
          const activity = document.querySelector<HTMLElement>(".batch-activity");
          const history = document.querySelector<HTMLElement>("#history");
          const rows = [...document.querySelectorAll<HTMLElement>(
            ".batch-progress-row",
          )];
          const inside = (child: DOMRect, parent: DOMRect): boolean =>
            child.left >= parent.left - 0.5 &&
            child.right <= parent.right + 0.5 &&
            child.top >= parent.top - 0.5 &&
            child.bottom <= parent.bottom + 0.5;
          const horizontallyContained = (element: HTMLElement | null): boolean => {
            if (element === null) return false;
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.left >= -0.5 &&
              rect.right <= viewportWidth + 0.5;
          };
          return {
            historyNotStacked: activity !== null && history === null,
            cancelContained: horizontallyContained(cancel),
            createContained: horizontallyContained(create),
            documentOverflow:
              document.documentElement.scrollWidth >
                document.documentElement.clientWidth,
            listScrolls: list !== null &&
              list.scrollHeight > list.clientHeight + 1 &&
              getComputedStyle(list).overflowY === "auto",
            rowContentContained: rows.every((row) => {
              const rowRect = row.getBoundingClientRect();
              const topic = row.querySelector<HTMLElement>(".batch-progress-topic");
              const status = row.querySelector<HTMLElement>(".batch-progress-status");
              return topic !== null && status !== null &&
                inside(topic.getBoundingClientRect(), rowRect) &&
                inside(status.getBoundingClientRect(), rowRect);
            }),
            rowsDoNotOverlap: rows.every((row, index) => index === 0 ||
              row.getBoundingClientRect().top >=
                rows[index - 1]!.getBoundingClientRect().bottom - 0.5),
            sourceContained: horizontallyContained(source) &&
              source!.scrollWidth <= source!.clientWidth + 1,
          };
        }, width);
        expect(batchGeometry).toEqual({
          historyNotStacked: true,
          cancelContained: true,
          createContained: true,
          documentOverflow: false,
          listScrolls: true,
          rowContentContained: true,
          rowsDoNotOverlap: true,
          sourceContained: true,
        });
        await page.getByRole("button", { name: "Cancel batch" }).click();
        await page.locator(".batch-activity .task-status").filter({
          hasText: "cancelled",
        }).waitFor();
        await page.getByRole("button", { exact: true, name: "Script" }).click();
        await page.getByRole("combobox", { exact: true, name: "Rendering style" })
          .selectOption({ index: 1 });
        await expect.poll(() =>
          page.getByRole("button", { exact: true, name: "Create" }).isEnabled()
        ).toBe(true);
        await page.getByRole("textbox", { exact: true, name: "Script" }).fill("Renderer layout task");
        await page.getByRole("button", { exact: true, name: "Create" }).click();
        await page.getByRole("heading", { name: "Task started" }).waitFor();
        await application.evaluate(({ BrowserWindow }, { action, channel }) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
            action,
            event_type: "progress",
            progress: 0.42,
          });
        }, { action: longAction, channel: taskEventChannel });
        await page.getByText(longAction, { exact: true }).waitFor();
        const taskGeometry = await page.evaluate(() => ({
          bodyText: document.body.innerText,
          documentOverflow:
            document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          historyPresent: document.querySelector("#history") !== null,
          settingsPresent: document.querySelector("#settings") !== null,
        }));
        await application.evaluate(({ BrowserWindow }, channel) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
            action: "Pipeline completed",
            event_type: "completed",
            output: { warnings: [] },
            progress: 1,
          });
        }, taskEventChannel);
        await expect.poll(() =>
          page.getByRole("button", { exact: true, name: "Create" }).isEnabled()
        ).toBe(true);
        await navigateCentralSurface(runtime, "Assets", width, height);
        await page.getByRole("tab", { name: "Styles", exact: true }).click();
        await page.getByTestId("render-style-workbench").waitFor();
        await page.getByRole("button", { name: "Select Editorial", exact: true }).click();
        visitedSurfaces.push("styles");
        expect(await page.locator(".workspace-main .typed-resource-editor").count()).toBe(0);
        if (layout === "wide") {
          await page.locator(".workspace-context .typed-resource-editor").waitFor();
          expect(await page.locator(".workspace-context [data-testid=style-preview-media]").count()).toBe(1);
          expect(await page.locator(".workspace-context .system-band").count()).toBe(0);
          expect(await page.locator(".workspace-context .typed-resource-editor button[type=submit]").count()).toBe(0);
        } else {
          expect(await page.locator(".typed-resource-editor").count()).toBe(0);
          const styleTrigger = page.getByRole("button", { name: "Open Assets" });
          await styleTrigger.click();
          const styleDrawer = page.getByRole("dialog", { name: "Assets" });
          await styleDrawer.locator(".typed-resource-editor").waitFor();
          expect(await styleDrawer.getByTestId("style-preview-media").count()).toBe(1);
          expect(await styleDrawer.locator(".typed-resource-editor button[type=submit]").count()).toBe(0);
          await styleDrawer.getByRole("button", { name: "Collapse detail panel" }).click();
          await expect.poll(() => styleDrawer.count()).toBe(0);
          await expect.poll(() => styleTrigger.evaluate((element) =>
            element === document.activeElement
          )).toBe(true);
        }
        await navigateCentralSurface(runtime, "History task", width, height);
        visitedSurfaces.push("history");
        expect(await page.locator(".history-toolbar").count()).toBe(0);
        expect(await page.locator(".history-list-pane").count()).toBe(0);
        await page.locator(".history-detail").waitFor();
        await page.locator(".task-resource-status").waitFor();
        expect(await page.locator(".history-final-media").count()).toBe(0);
        expect(await page.locator(".history-frame").count()).toBe(0);
        if (layout === "wide") {
          await page.locator('.history-preview-panel video[aria-label="Final video"]')
            .waitFor();
          await page.locator(".history-preview-frames img").first()
            .scrollIntoViewIfNeeded();
          await expect.poll(async () => page.evaluate(() => ({
            imageReady: (() => {
              const image = document.querySelector<HTMLImageElement>(
                ".history-preview-frames img",
              );
              return image?.complete === true && image.naturalWidth > 0;
            })(),
            videoReady: (
              document.querySelector<HTMLVideoElement>(
                '.history-preview-panel video[aria-label="Final video"]',
              )?.readyState ?? 0
            ) >= 1,
          }))).toEqual({ imageReady: true, videoReady: true });
        } else {
          expect(await page.locator(".history-preview-panel").count()).toBe(0);
        }
        expect(await overlappingRects(page, [
          ".history-detail-actions > *",
          ".history-detail-timestamps > *",
          ".task-resource-metrics > *",
          ".history-preview-frames > *",
        ])).toEqual([]);

        const security = await application.evaluate(() => {
          const preferences = Reflect.get(globalThis, "__onePixLayoutWebPreferences") as {
            contextIsolation: boolean;
            nodeIntegration: boolean;
            sandbox: boolean;
          };
          return {
            contextIsolation: preferences.contextIsolation,
            nodeIntegration: preferences.nodeIntegration,
            sandbox: preferences.sandbox,
          };
        });
        const runtimeIdentity = await application.evaluate(() => ({
          electronVersion: process.versions.electron,
          executablePath: process.execPath,
        }));
        const windowContentWidth = await application.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]?.getContentSize()[0],
        );
        const geometry = await page.evaluate(({ expectedLayout, viewportWidth }) => {
          type Box = { bottom: number; height: number; left: number; right: number; top: number; width: number };
          const box = (element: Element | null): Box | undefined => {
            if (element === null) return undefined;
            const rect = element.getBoundingClientRect();
            return {
              bottom: rect.bottom,
              height: rect.height,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              width: rect.width,
            };
          };
          const main = document.querySelector("main");
          const bandContents = [...document.querySelectorAll<HTMLElement>(".band-content")];
          const historyFrames = [
            ...document.querySelectorAll(".history-preview-frames > *"),
          ];
          const historyRequired = [
            document.querySelector(".history-detail"),
            document.querySelector(".history-detail-actions"),
            document.querySelector(".task-resource-status"),
            document.querySelector(".history-preview-panel > video"),
            ...document.querySelectorAll(".history-detail-actions button"),
            ...historyFrames,
            ...(viewportWidth <= 859
              ? [document.querySelector(".history-back-button")]
              : []),
          ];
          const required = [
            main,
            ...historyRequired,
            ...document.querySelectorAll("button, input, select, textarea"),
          ];
          const zeroGeometry = required
            .filter((element) => element?.closest("details:not([open])") === null)
            .map((element) => ({ box: box(element), name: element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? "missing" }))
            .filter(({ box: value }) => value === undefined || value.width <= 0 || value.height <= 0)
            .map(({ name }) => name);
          const clipped = [
            main,
            ...bandContents,
            ...historyRequired,
          ]
            .filter((element): element is HTMLElement => element instanceof HTMLElement)
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map((element) => element.className || element.tagName);
          const outOfViewport = bandContents
            .map((element) => ({ box: box(element), name: element.className }))
            .filter(({ box: value }) => value === undefined || value.left < -0.5 || value.right > viewportWidth + 0.5)
            .map(({ name }) => name);
          const overlapNames: string[] = [];
          const mainBox = box(main);
          const expectedContentWidth = mainBox?.width ?? 0;
          const contentBox = box(document.querySelector(
            ".workspace-main .workbench-band .band-content",
          ));
          return {
            apiKeys: Object.keys(window.onePix).sort(),
            bodyWidth: document.body.clientWidth,
            bodyText: document.body.innerText,
            clipped,
            columns: {
              center: box(document.querySelector(".workspace-center")),
              context: box(document.querySelector(".workspace-context")),
              layout: box(document.querySelector(".workspace-layout")),
              sidebar: box(document.querySelector(".workspace-sidebar")),
              taskStatus: box(document.querySelector(".workspace-task-status")),
            },
            contentWidth: contentBox?.width ?? 0,
            documentWidth: document.documentElement.clientWidth,
            expectedContentWidth,
            hasProcess: Reflect.has(window, "process"),
            hasRequire: Reflect.has(window, "require"),
            history: {
              actions: document.querySelectorAll(".history-detail-actions button").length,
              back: box(document.querySelector(".history-back-button")),
              detail: box(document.querySelector(".history-detail")),
              finalMedia: box(document.querySelector(
                ".history-preview-panel > video",
              )),
              frameItems: historyFrames.map((frame) => box(frame)),
              frames: historyFrames.length,
              toolbar: box(document.querySelector(".history-toolbar")),
            },
            layout: main?.getAttribute("data-layout"),
            main: mainBox,
            outOfViewport,
            overlapNames,
            zeroGeometry,
            viewportWidth: window.innerWidth,
            widthMatchesViewport:
              document.documentElement.scrollWidth === document.documentElement.clientWidth,
            expectedLayout,
          };
        }, { expectedLayout: layout, viewportWidth: width });

        expect(security).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });
        expect(runtimeIdentity.electronVersion).toBe(electronPackageVersion);
        expect(realpathSync(runtimeIdentity.executablePath)).toBe(electronExecutable);
        expect(geometry.apiKeys).toEqual([
          "agent",
          "app",
          "batch",
          "health",
          "history",
          "project",
          "providers",
          "renderStyles",
          "resource",
          "settings",
          "task",
          "taskResources",
          "taskSession",
          "templates",
          "updates",
        ]);
        expect(geometry.hasProcess).toBe(false);
        expect(geometry.hasRequire).toBe(false);
        expect(geometry.layout).toBe(layout);
        expect(geometry.expectedLayout).toBe(layout);
        expect(windowContentWidth).toBe(width);
        expect(geometry.viewportWidth).toBeGreaterThan(0);
        expect(geometry.viewportWidth).toBeLessThanOrEqual(width);
        expect(geometry.documentWidth).toBeGreaterThan(0);
        expect(geometry.documentWidth).toBeLessThanOrEqual(
          geometry.bodyWidth,
        );
        expect(geometry.documentWidth).toBeLessThanOrEqual(
          geometry.viewportWidth,
        );
        expect(geometry.bodyWidth).toBeGreaterThan(0);
        expect(geometry.bodyWidth).toBeLessThanOrEqual(
          geometry.viewportWidth,
        );
        if (layout === "compact") {
          expect(geometry.main?.width).toBe(geometry.bodyWidth);
        } else if (layout === "medium") {
          expect(geometry.main?.width).toBe(geometry.bodyWidth - 220);
        } else {
          expect(geometry.main?.width).toBe(geometry.bodyWidth - 480);
        }
        expect(geometry.main?.width).toBeLessThanOrEqual(
          geometry.viewportWidth,
        );
        expect(geometry.main?.height).toBeGreaterThan(400);
        expect(settingsGeometry.modelControl?.tagName).toBe("TEXTAREA");
        expect(settingsGeometry.modelControl?.value).toBe(longProviderModelId);
        expect(settingsGeometry.modelControl?.scrollWidth).toBeLessThanOrEqual(
          (settingsGeometry.modelControl?.clientWidth ?? 0) + 1,
        );
        expect(settingsGeometry.modelControl?.scrollHeight).toBeLessThanOrEqual(
          (settingsGeometry.modelControl?.clientHeight ?? 0) + 1,
        );
        expect(settingsGeometry.modelControl?.clientHeight).toBeGreaterThanOrEqual(
          width <= 720 ? 44 : 38,
        );
        expect(geometry.contentWidth).toBeCloseTo(geometry.expectedContentWidth, 0);
        expect(geometry.widthMatchesViewport).toBe(true);
        expect(geometry.history.detail?.width).toBeGreaterThan(0);
        expect(geometry.history.detail?.height).toBeGreaterThan(0);
        expect(geometry.history.actions).toBe(4);
        if (layout === "wide") {
          expect(geometry.columns.sidebar?.top).toBe(geometry.columns.layout?.top);
          expect(geometry.columns.sidebar?.bottom).toBe(geometry.columns.layout?.bottom);
          expect(geometry.columns.center?.top).toBe(geometry.columns.layout?.top);
          expect(geometry.columns.center?.bottom).toBe(geometry.columns.layout?.bottom);
          expect(geometry.columns.context?.top).toBe(geometry.columns.layout?.top);
          expect(geometry.columns.context?.bottom).toBe(geometry.columns.layout?.bottom);
          expect(geometry.columns.taskStatus?.left).toBeGreaterThanOrEqual(
            geometry.columns.center?.left ?? Number.POSITIVE_INFINITY,
          );
          expect(geometry.columns.taskStatus?.right).toBeLessThanOrEqual(
            geometry.columns.center?.right ?? Number.NEGATIVE_INFINITY,
          );
          expect(geometry.history.finalMedia?.width).toBeGreaterThan(0);
          expect(geometry.history.finalMedia?.height).toBeGreaterThan(0);
          expect(geometry.history.frames).toBe(24);
          expect(geometry.history.frameItems).toHaveLength(24);
          for (const frame of geometry.history.frameItems) {
            expect(frame?.width).toBeGreaterThan(0);
            expect(frame?.height).toBeGreaterThan(0);
          }
        } else {
          expect(geometry.history.finalMedia).toBeUndefined();
          expect(geometry.history.frames).toBe(0);
          expect(geometry.history.frameItems).toEqual([]);
        }
        if (width <= 859) {
          expect(geometry.history.back?.width).toBeGreaterThan(0);
          expect(geometry.history.toolbar).toBeUndefined();
        } else {
          expect(geometry.history.back).toBeUndefined();
          expect(geometry.history.toolbar).toBeUndefined();
        }
        expect(geometry.zeroGeometry).toEqual([]);
        expect(geometry.clipped).toEqual([]);
        expect(geometry.outOfViewport).toEqual([]);
        expect(geometry.overlapNames).toEqual([]);
        expect(geometry.bodyText).not.toContain("onePix / 一素");
        expect(geometry.bodyText).not.toMatch(/\/canonical|provider-secret/);
        expect(taskGeometry.bodyText).toContain(longAction);
        expect(taskGeometry.documentOverflow).toBe(false);
        expect(taskGeometry.historyPresent).toBe(false);
        expect(taskGeometry.settingsPresent).toBe(false);
        expect(settingsGeometry.bodyText).toContain("Providers");
        expect(geometry.bodyText).toContain("Current launch reel");
        expect(await localizedLayoutGeometry(page, width)).toEqual({
          clipped: [],
          documentOverflow: false,
          ellipsized: layout === "compact" ? [] : ["project-task-label"],
          lang: "en-US",
          listOverflow: [],
          order: ["history"],
          outOfViewport: [],
          sectionOverlaps: [],
        });
        await navigateCentralSurface(runtime, "Settings", width, height);
        visitedSurfaces.push("settings");
        expect(visitedSurfaces).toEqual(["tasks", "styles", "history", "settings"]);
        const chineseLanguageSelect = page.getByRole("combobox", {
          name: "Interface language",
        });
        await chineseLanguageSelect.waitFor();
        await chineseLanguageSelect.selectOption("zh-CN");
        await expect.poll(() => page.evaluate(() => document.documentElement.lang))
          .toBe("zh-CN");
        await page.getByText("执行服务已就绪").waitFor();
        await page.getByRole("heading", { exact: true, name: "服务商" }).waitFor();
        expect(await localizedLayoutGeometry(page, width)).toEqual({
          clipped: [],
          documentOverflow: false,
          ellipsized: layout === "compact" ? [] : ["project-task-label"],
          lang: "zh-CN",
          listOverflow: [],
          order: ["settings"],
          outOfViewport: [],
          sectionOverlaps: [],
        });
        expect(await overlappingRects(page, [
          ".provider-editor__fields > *",
        ])).toEqual([]);
        expect(await application.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
        )).toBe(1);
        const screenshot = await page.locator("main").screenshot();
        expect(screenshot.byteLength).toBeGreaterThan(5_000);
      } finally {
        await closeRuntime(runtime);
      }
    },
    45_000,
  );

  it("keeps project rename inside one 184px sidebar row", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      const { page } = runtime;
      await page.getByRole("button", { name: "Create folder project" }).click();
      const createDialog = page.getByRole("dialog", { name: "Create folder project" });
      await createDialog.waitFor();
      await createDialog.getByRole("button", { name: "Create and open" }).click();
      await page.getByRole("button", { name: "More actions for Spring launch" }).waitFor();

      const sidebarResize = page.getByRole("separator", {
        name: "Resize project sidebar",
      });
      await sidebarResize.focus();
      await sidebarResize.press("Home");
      expect(await sidebarResize.getAttribute("aria-valuenow")).toBe("184");
      const baseRowHeight = await page.locator("[data-project-id] > .project-row")
        .evaluate((row) =>
        row.getBoundingClientRect().height
      );

      await page.getByRole("button", { name: "More actions for Spring launch" }).click();
      await page.getByRole("menuitem", { name: "Rename project" }).click();
      await page.getByRole("textbox", { name: "Rename Spring launch" }).waitFor();

      const geometry = await page.evaluate(() => {
        const sidebar = document.querySelector<HTMLElement>(".workspace-sidebar")!
          .getBoundingClientRect();
        const row = document.querySelector<HTMLElement>("[data-project-id] > .project-row")!
          .getBoundingClientRect();
        const input = document.querySelector<HTMLInputElement>(".inline-rename input")!
          .getBoundingClientRect();
        return {
          documentOverflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
          inputInsideSidebar: input.left >= sidebar.left - 0.5 &&
            input.right <= sidebar.right + 0.5,
          inputWidth: input.width,
          rowHeight: row.height,
          sidebarWidth: sidebar.width,
        };
      });

      expect(geometry.sidebarWidth).toBeCloseTo(184, 0);
      expect(baseRowHeight).toBeLessThanOrEqual(34);
      expect(geometry.rowHeight).toBeLessThanOrEqual(34);
      expect(geometry.inputWidth).toBeGreaterThan(0);
      expect(geometry.inputInsideSidebar).toBe(true);
      expect(geometry.documentOverflow).toBe(false);
    } finally {
      await closeRuntime(runtime);
    }
  }, 45_000);

  it("centers and bounds the compact create-project dialog at 390px", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(390, 844);
      const { page } = runtime;
      await page.getByRole("button", { name: "Open projects" }).click();
      await page.getByRole("button", { name: "Create folder project" }).click();
      await page.getByRole("dialog", { name: "Create folder project" }).waitFor();
      await page.getByRole("textbox", { name: "Project name" }).waitFor();

      const geometry = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLDialogElement>(".compact-dialog")!;
        const control = dialog.querySelector<HTMLInputElement>("input")!;
        const dialogRect = dialog.getBoundingClientRect();
        const controlRect = control.getBoundingClientRect();
        return {
          centerDelta: Math.abs(
            (dialogRect.top + dialogRect.bottom) / 2 - window.innerHeight / 2,
          ),
          controlContained: controlRect.left >= dialogRect.left - 0.5 &&
            controlRect.right <= dialogRect.right + 0.5,
          controlHeight: controlRect.height,
          dialogContained: dialogRect.left >= 15.5 && dialogRect.right <= 374.5 &&
            dialogRect.top >= 15.5 && dialogRect.bottom <= 828.5,
          documentOverflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });

      expect(geometry.centerDelta).toBeLessThanOrEqual(1);
      expect(geometry.controlContained).toBe(true);
      expect(geometry.controlHeight).toBeGreaterThanOrEqual(32);
      expect(geometry.controlHeight).toBeLessThanOrEqual(36);
      expect(geometry.dialogContained).toBe(true);
      expect(geometry.documentOverflow).toBe(false);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("splits knowledge collections and documents while stacking them in a narrow workspace", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1440, 900);
      const { page } = runtime;
      await page.getByTestId("configuration-nav").getByRole("button", { exact: true, name: "Knowledge" }).click();
      await page.getByRole("region", { exact: true, name: "Knowledge collections" }).waitFor();
      const geometry = () => page.locator(".knowledge-master-detail").evaluate((layout) => {
        const collections = layout.querySelector<HTMLElement>(".knowledge-collections-pane")!;
        const documents = layout.querySelector<HTMLElement>(".knowledge-documents-pane")!;
        const left = collections.getBoundingClientRect(), right = documents.getBoundingClientRect();
        const owner = layout.getBoundingClientRect();
        return {
          sideBySide: left.right <= right.left + 1 && Math.abs(left.top - right.top) <= 1,
          stacked: left.bottom <= right.top + 1 && Math.abs(left.left - right.left) <= 1,
          contained: [left, right].every(box => box.left >= owner.left - 1 && box.right <= owner.right + 1),
          documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      expect(await geometry()).toMatchObject({ sideBySide: true, contained: true, documentOverflow: false });
      await page.evaluate(() => document.documentElement.style.setProperty("--font-size-ui", "18px"));
      expect(await page.locator(".knowledge-all-documents").evaluate(element => getComputedStyle(element).fontSize)).toBe("18px");
      await page.setViewportSize({ height: 844, width: 390 });
      await page.evaluate(() => window.dispatchEvent(new Event("resize")));
      await expect.poll(async () => (await geometry()).stacked).toBe(true);
      expect(await geometry()).toMatchObject({ stacked: true, contained: true, documentOverflow: false });
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("bounds library controls at 390px", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(390, 844);
      const { page } = runtime;
      await page.getByRole("button", { name: "Open projects" }).click();
      await page.getByRole("button", { name: "Create folder project" }).click();
      await page.getByRole("dialog", { name: "Create folder project" })
        .getByRole("button", { name: "Create and open" }).click();

      await page.getByRole("button", { name: "Open projects" }).click();
      await page.getByRole("button", { exact: true, name: "Knowledge" }).click();
      await page.locator("[data-testid=library-workbench]").waitFor();
      const libraryGeometry = await page.locator("[data-testid=library-workbench]")
        .evaluate((workbench) => {
          const owner = workbench.getBoundingClientRect();
          const controls = [...workbench.querySelectorAll<HTMLElement>(
            "input, select, textarea, button",
          )].filter((control) => {
            const style = getComputedStyle(control);
            const rect = control.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" &&
              rect.width > 0 && rect.height > 0;
          });
          return {
            ordinaryControlHeights: controls.filter(control => control.matches(".library-control")).map(control => control.getBoundingClientRect().height),
            paginationButtonsCompact: [...workbench.querySelectorAll<HTMLElement>(".library-pagination button")].every(control => control.getBoundingClientRect().width < owner.width / 2),
            outside: controls.flatMap((control) => {
              const rect = control.getBoundingClientRect();
              return rect.left >= owner.left - 0.5 && rect.right <= owner.right + 0.5
                ? []
                : [{
                    label: control.getAttribute("aria-label") ??
                      control.textContent?.trim() ?? control.tagName,
                    left: rect.left,
                    ownerLeft: owner.left,
                    ownerRight: owner.right,
                    right: rect.right,
                  }];
            }),
            documentOverflow:
              document.documentElement.scrollWidth > document.documentElement.clientWidth,
          };
        });
      expect(libraryGeometry.documentOverflow).toBe(false);
      expect(libraryGeometry.outside).toEqual([]);
      expect(libraryGeometry.ordinaryControlHeights.length).toBeGreaterThan(5);
      expect(libraryGeometry.ordinaryControlHeights.every(height => Math.abs(height - 38) < 0.5)).toBe(true);
      expect(libraryGeometry.paginationButtonsCompact).toBe(true);

      await page.getByRole("button", { name: "Open projects" }).click();
      await page.getByRole("button", { exact: true, name: "Skill library" }).click();
      await page.getByRole("heading", { exact: true, name: "Skill library" }).waitFor();
      await page.getByRole("button", { name: "Select brand-tone" }).click();
      await page.getByRole("button", { name: "Open Skill library" }).click();
      const skillDetails = page.getByRole("form", { name: "Skill details" });
      await skillDetails.waitFor();
      await skillDetails.getByRole("button", { name: "Advanced protocol JSON" }).click();
      const protocol = skillDetails.getByRole("textbox", { name: "Advanced protocol JSON" });
      const body = skillResourceBodySchema.parse(JSON.parse(await protocol.inputValue()));
      expect(body.manifest.execution).toEqual({ completion_artifact_kinds: ["text"], max_retries: 0, max_turns: 1, worker_role: "editor" });
      // An obsolete unrestricted-command field must fail current V2 validation
      // before any save reaches the resource owner.
      await protocol.fill(JSON.stringify({ ...body, manifest: { ...body.manifest, execution: { ...body.manifest.execution, allowed_commands: [{ id: "shell.exec", version: "1.0.0" }] } } }));
      await skillDetails.getByRole("button", { exact: true, name: "Save" }).click();
      await skillDetails.getByRole("alert").filter({ hasText: "Invalid Skill Bundle" }).waitFor();
      expect(await runtime.application.evaluate(() =>
        (globalThis as Record<symbol, string[]>)[Symbol.for("onepix.test.resource-fixture.v1")]!.filter(kind => kind === "save_skill")
      )).toEqual([]);
    } finally {
      await closeRuntime(runtime);
    }
  }, 30_000);

  it("bounds unified render-style management controls at 390px", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(390, 844);
      const { page } = runtime;
      await page.getByRole("button", { name: "Open projects" }).click();
      await page.getByRole("button", { exact: true, name: "Assets" }).click();
      await page.getByRole("tab", { exact: true, name: "Styles" }).click();
      const workbench = page.getByTestId("render-style-workbench");
      await page.getByRole("tabpanel", { name: "Styles" }).waitFor();
      await workbench.getByRole("table", { name: "Style catalog" }).waitFor();
      await workbench.getByRole("button", { name: "Select Editorial" }).waitFor();

      const tabs = await page.getByRole("tablist", { name: "Asset categories" }).evaluate((group) =>
        [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(tab => {
          const { left, right, width, height } = tab.getBoundingClientRect();
          return { left, right, width, height, selectedOutline: getComputedStyle(tab).boxShadow !== "none" };
        })
      );
      expect(tabs).toHaveLength(2);
      expect(tabs.map(tab => tab.height)).toEqual([32, 32]);
      expect(tabs[0]!.width).toBe(tabs[1]!.width);
      expect(tabs[0]!.right).toBe(tabs[1]!.left);
      expect(tabs.map(tab => tab.selectedOutline)).toEqual([false, true]);

      const workbenchGeometry = await workbench.evaluate((surface) => {
        const owner = surface.getBoundingClientRect();
        const controls = [...surface.querySelectorAll<HTMLElement>("button")]
          .filter((control) => {
            const rect = control.getBoundingClientRect();
            const style = getComputedStyle(control);
            return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && !control.closest(".render-style-table-scroll");
          });
        const scroll=surface.querySelector<HTMLElement>(".render-style-table-scroll")!,table=scroll.querySelector("table")!;
        const viewport=scroll.getBoundingClientRect(),previous=scroll.scrollLeft;
        scroll.scrollLeft=scroll.scrollWidth;
        const action=table.querySelector<HTMLElement>("tbody tr td:last-child button")!.getBoundingClientRect();
        const lastActionReachable=action.left>=viewport.left-0.5&&action.right<=viewport.right+0.5;
        scroll.scrollLeft=previous;
        return {
          controlsContained: controls.every((control) => {
            const rect = control.getBoundingClientRect();
            return rect.left >= owner.left - 0.5 && rect.right <= owner.right + 0.5;
          }),
          documentOverflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
          tableHeaders: table.querySelectorAll("th").length,
          tableContained: viewport.left>=owner.left-0.5&&viewport.right<=owner.right+0.5,
          tableCanScroll: scroll.scrollWidth>scroll.clientWidth,
          lastActionReachable,
          centerDetails: surface.querySelectorAll(".typed-resource-editor").length,
          toolbarControlHeights: [...surface.querySelectorAll<HTMLElement>(".render-style-toolbar input, .render-style-toolbar select, .render-style-toolbar button")].map(control => control.getBoundingClientRect().height),
          paginationButtonsCompact: [...surface.querySelectorAll<HTMLElement>(".library-pagination button")].every(control => control.getBoundingClientRect().width < owner.width / 2),
        };
      });
      expect(workbenchGeometry.controlsContained).toBe(true);
      expect(workbenchGeometry.documentOverflow).toBe(false);
      expect(workbenchGeometry.tableHeaders).toBe(7);
      expect(workbenchGeometry.tableContained).toBe(true);
      expect(workbenchGeometry.tableCanScroll).toBe(true);
      expect(workbenchGeometry.lastActionReachable).toBe(true);
      expect(workbenchGeometry.centerDetails).toBe(0);
      expect(await workbench.getByRole("combobox", {name:"Asset type"}).inputValue()).toBe("all");
      expect(workbenchGeometry.toolbarControlHeights).toHaveLength(5);
      expect(workbenchGeometry.toolbarControlHeights.every(height => Math.abs(height - 38) < 0.5)).toBe(true);
      expect(await page.locator(".material-scope-filter select").evaluate(control => control.getBoundingClientRect().height)).toBe(38);
      expect(await page.getByRole("combobox", { name: "Scope", exact: true }).inputValue()).toBe("all");
      expect(workbenchGeometry.paginationButtonsCompact).toBe(true);

      await workbench.getByRole("button", { name: "Select Editorial" }).click();
      await expect.poll(() => workbench.getByRole("button", { name: "Create style" }).isEnabled()).toBe(true);
      await workbench.getByRole("button", { name: "Create style" }).click();
      await page.getByRole("button", { name: "Open Assets" }).click();
      const editor = page.getByRole("dialog", { name: "Assets" });
      await editor.waitFor();
      await editor.getByRole("textbox", { name: "New custom ID" }).waitFor();
      const editorGeometry = await editor.evaluate((dialog) => {
        const owner = dialog.getBoundingClientRect();
        const controls = [...dialog.querySelectorAll<HTMLElement>(
          "input, select, textarea, button",
        )].filter((control) => control.getBoundingClientRect().width > 0);
        return {
          contained: owner.left >= -0.5 && owner.right <= 390.5 &&
            owner.top >= -0.5 && owner.bottom <= 844.5,
          controlsContained: controls.every((control) => {
            const rect = control.getBoundingClientRect();
            return rect.left >= owner.left - 0.5 && rect.right <= owner.right + 0.5;
          }),
          documentOverflow:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
          ordinaryControlHeights: controls
            .filter((control) => control.tagName !== "TEXTAREA" &&
              control.closest(".library-detail-form") !== null &&
              !(control instanceof HTMLInputElement && control.type === "checkbox"))
            .map((control) => control.getBoundingClientRect().height),
        };
      });
      expect(editorGeometry.contained).toBe(true);
      expect(editorGeometry.controlsContained).toBe(true);
      expect(editorGeometry.documentOverflow).toBe(false);
      expect(await editor.getByRole("combobox", {name:"Create from"}).inputValue()).toBe("clone");
      expect(editorGeometry.ordinaryControlHeights.length).toBe(4);
      expect(
        editorGeometry.ordinaryControlHeights.every((height) =>
          Math.abs(height - 38) < 0.5
        ),
        JSON.stringify(editorGeometry.ordinaryControlHeights),
      ).toBe(true);
      await editor.getByRole("button", { name: "Cancel" }).click();
      await editor.locator(".typed-resource-editor").waitFor();
      const typedGeometry = await editor.locator(".typed-resource-editor").evaluate(form => {
        const owner = form.getBoundingClientRect();
        const controls = [...form.querySelectorAll<HTMLElement>("input, select, textarea, button")];
        return {
          count: controls.length,
          contained: controls.every(control => { const box = control.getBoundingClientRect(); return box.width > 0 && box.height > 0 && box.left >= owner.left - 0.5 && box.right <= owner.right + 0.5; }),
          stageControlHeights: [...form.querySelectorAll<HTMLElement>(".typed-resource-stages-options label")].map(control => control.getBoundingClientRect().height),
          stageCheckboxHeights: [...form.querySelectorAll<HTMLElement>(".typed-resource-stages-options input")].map(control => control.getBoundingClientRect().height),
          ordinaryControlHeights: controls.filter(control => control.matches("button, select, input:not([type=checkbox])")).map(control => control.getBoundingClientRect().height),
          ordinaryControls: controls.filter(control => control.matches("button, select, input:not([type=checkbox])")).map(control => ({ label: control.closest("label")?.textContent ?? control.textContent, height: control.getBoundingClientRect().height })),
          actionButtonsCompact: [...form.querySelectorAll<HTMLElement>(".library-dialog-actions button")].every(control => control.getBoundingClientRect().width < owner.width - 8),
          documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      expect(typedGeometry.count).toBeGreaterThan(10);
      expect(typedGeometry.contained).toBe(true);
      expect(typedGeometry.documentOverflow).toBe(false);
      expect(typedGeometry.stageControlHeights.length).toBeGreaterThan(0);
      expect(typedGeometry.stageControlHeights.every(height => height >= 14 && height <= 40)).toBe(true);
      expect(typedGeometry.stageCheckboxHeights).toEqual(Array(typedGeometry.stageControlHeights.length).fill(14));
      expect(typedGeometry.ordinaryControlHeights.every(height => Math.abs(height - 38) < 0.5), JSON.stringify(typedGeometry.ordinaryControls)).toBe(true);
      expect(typedGeometry.actionButtonsCompact).toBe(true);
      expect(await editor.locator(".typed-resource-editor button[type=submit]").count()).toBe(0);
      expect(await workbench.getByRole("button", { name: "Agent manage" }).count()).toBe(0);
    } finally {
      await closeRuntime(runtime);
    }
  }, 30_000);

  it("keeps film-still Agent-length copy clear of the footer", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1920, 1080);
      await runtime.page.goto(`${origin}${filmStillFixturePath}`, { waitUntil: "load" });
      const geometry = await runtime.page.evaluate(async () => {
        await globalThis.document.fonts.ready;
        const canvas = globalThis.document.querySelector(".onepix-canvas");
        const copy = globalThis.document.querySelector(".onepix-copy")?.getBoundingClientRect();
        const text = globalThis.document.querySelector(".onepix-text")?.getBoundingClientRect();
        const footer = globalThis.document.querySelector(".onepix-footer")?.getBoundingClientRect();
        return {
          copyBottom: copy?.bottom,
          copyHeight: copy?.height,
          copyTop: copy?.top,
          footerTop: footer?.top,
          fontReady: globalThis.document.fonts.check('400 24px "onePix Sans SC"', "智能 Agent"),
          gridRows: canvas === null ? undefined : getComputedStyle(canvas).gridTemplateRows,
          imageReady: [...globalThis.document.images].every(
            (image) => image.complete && image.naturalWidth > 0,
          ),
          textContent: globalThis.document.querySelector(".onepix-text")?.textContent,
          textBottom: text?.bottom,
          titleContent: globalThis.document.querySelector("h1")?.textContent,
        };
      });

      expect(geometry.fontReady).toBe(true);
      expect(geometry.imageReady).toBe(true);
      expect(geometry.titleContent).toBe(
        "把零散灵感整理成可被理解、编辑与持续延展的完整视觉叙事",
      );
      expect(geometry.textContent).toContain("RAG、Tools 与 Skills");
      expect(geometry.textBottom).toBeDefined();
      expect(geometry.footerTop).toBeDefined();
      expect(
        geometry.footerTop! - geometry.textBottom!,
        JSON.stringify(geometry),
      ).toBeGreaterThanOrEqual(32);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("keeps line-drawing text and footer inside the 94px horizontal safe area", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1080, 1920);
      await runtime.page.goto(`${origin}${lineDrawingFixturePath}`, {
        waitUntil: "load",
      });
      const geometry = await runtime.page.evaluate(async () => {
        await globalThis.document.fonts.ready;
        const selectors = [
          ".onepix-kicker",
          ".onepix-copy h1",
          ".onepix-text",
          ".onepix-footer",
        ] as const;
        return Object.fromEntries(
          selectors.map((selector) => {
            const rect = globalThis.document
              .querySelector(selector)
              ?.getBoundingClientRect();
            return [
              selector,
              rect === undefined
                ? undefined
                : { left: rect.left, right: rect.right },
            ];
          }),
        );
      });

      for (const [selector, box] of Object.entries(geometry)) {
        expect(box, selector).toBeDefined();
        expect(box!.left, `${selector} left`).toBeGreaterThanOrEqual(94);
        expect(box!.right, `${selector} right`).toBeLessThanOrEqual(986);
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([390, 1280])("keeps context file search and compact footer visible at %ipx",async width=>{
    let runtime:LayoutRuntime|undefined;
    try {
      runtime=await launchRuntime(width,800,true,undefined,true);
      const {page}=runtime;
      page.setDefaultTimeout(5_000);
      await navigateCentralSurface(runtime,"New task",width,800);
      if(width===1280)await page.getByRole("searchbox",{name:"Search files and folders"}).waitFor();
      await page.getByRole("button",{name:"Add context",exact:true}).click();
      const popup=page.getByRole("dialog",{name:"Files and directories"});
      await popup.getByRole("searchbox",{name:"Search files and folders"}).waitFor();
      const geometry=await popup.evaluate(async popup=>{
        const tree=popup.querySelector<HTMLElement>(".project-file-tree")!,footer=popup.querySelector<HTMLElement>(".agent-context-picker__actions")!;
        for(let index=0;index<80;index++){const row=document.createElement("button");row.className="project-file-row";row.textContent=`Context file ${index}`;tree.append(row);}
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        const buttons=[...footer.querySelectorAll("button")].map(button=>({label:button.textContent,top:button.getBoundingClientRect().top,height:button.getBoundingClientRect().height}));
        const box=popup.getBoundingClientRect(),treeBox=tree.getBoundingClientRect(),footerBox=footer.getBoundingClientRect(),searchBox=popup.querySelector(".project-file-search")!.getBoundingClientRect();
        tree.scrollTop=tree.scrollHeight;
        return {buttons,scrolls:tree.scrollTop>0,footerBelowTree:footerBox.top>=treeBox.bottom,searchAboveTree:searchBox.bottom<=treeBox.top,popupOverflows:popup.scrollHeight>popup.clientHeight+1,inViewport:box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight};
      });
      expect(geometry.buttons.map(button=>button.label)).toEqual(["Import external file","Reference in current task"]);
      expect(geometry.buttons[0]!.top).toBeCloseTo(geometry.buttons[1]!.top,0);
      expect(geometry.buttons.every(button=>button.height<=30)).toBe(true);
      expect(geometry).toMatchObject({scrolls:true,footerBelowTree:true,searchAboveTree:true,popupOverflows:false,inViewport:true});
      await page.screenshot({path:join(tmpdir(),`onepix-context-picker-layout-${width}.png`)});
    } finally {await closeRuntime(runtime);}
  },20_000);

  it.each([false, true])("fills the available file pane with one scrolling tree (task output: %s)", async (withOutput) => {
    let runtime: LayoutRuntime | undefined;
    try {
      const detail = withOutput ? {
        ...conversationLayoutDetail(),
        runs: [{
          artifact_available: true,
          ordinal: 1,
          selected: true,
          status: "completed",
          task_id: "task_history_layout_long",
          updated_at: "2026-09-02T00:00:00Z",
        }],
      } : undefined;
      runtime = await launchRuntime(1280, 1100, withOutput, detail);
      const { page } = runtime;
      if (withOutput) {
        await page.getByRole("button", { exact: true, name: "Conversation layout fixture" }).click();
        await page.getByRole("separator", { name: "Resize files and generated output" }).waitFor();
      }
      await page.locator(".workspace-context .project-file-tree[aria-busy=false]").waitFor();

      const checkGeometry = async (): Promise<void> => {
        const geometry = await page.locator(".project-file-tree").evaluate(tree => {
          // Stress the actual rendered tree and stylesheet independently of file paging.
          for (let index = 0; index < 80; index += 1) {
            const row = document.createElement("button");
            row.className = "project-file-row";
            row.textContent = `Layout file ${index}`;
            tree.append(row);
          }
          const panel = tree.closest<HTMLElement>(".workspace-file-panel")!;
          const pane = panel.parentElement!;
          const treeBox = tree.getBoundingClientRect();
          const paneBox = pane.getBoundingClientRect();
          const panelStyle = getComputedStyle(panel);
          tree.scrollTop = tree.scrollHeight;
          return {
            bottomGap: paneBox.bottom - treeBox.bottom,
            expectedBottomGap: Number.parseFloat(panelStyle.paddingBottom),
            paneOverflows: pane.scrollHeight > pane.clientHeight + 1,
            panelOverflows: panel.scrollHeight > panel.clientHeight + 1,
            scrolls: tree.scrollHeight > tree.clientHeight && tree.scrollTop > 0,
            border: getComputedStyle(tree).borderBottomWidth,
          };
        });
        expect(geometry.bottomGap).toBeCloseTo(geometry.expectedBottomGap, 0);
        expect(geometry.paneOverflows).toBe(false);
        expect(geometry.panelOverflows).toBe(false);
        expect(geometry.scrolls).toBe(true);
        expect(geometry.border).toBe("0px");
      };
      await checkGeometry();
      if (withOutput) {
        const separator = page.getByRole("separator", { name: "Resize files and generated output" });
        await separator.press("End");
        expect(await separator.getAttribute("aria-valuenow")).toBe("75");
        await checkGeometry();
      }
      await page.setViewportSize({ width: 900, height: 480 });
      await page.getByRole("button", { exact: true, name: "Open files" }).click();
      await page.locator(".workspace-drawer-panel--right .project-file-tree[aria-busy=false]").waitFor();
      await checkGeometry();
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("keeps both wide workspace separators keyboard-operable without consuming the 640px center", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      await runtime.page.getByRole("button", { name: "Collapse file panel" }).click();
      expect(await runtime.page.evaluate(() => ({
        contextPresent: document.querySelector(".workspace-context") !== null,
        contextWidth: document.querySelector(".workspace-context-rail")
          ?.getBoundingClientRect().width,
        layoutWidth: getComputedStyle(
          document.querySelector<HTMLElement>(".workspace-layout")!,
        ).getPropertyValue("--workspace-context-column-width").trim(),
        separatorCount: document.querySelectorAll('[role="separator"]').length,
      }))).toEqual({
        contextPresent: false,
        contextWidth: 40,
        layoutWidth: "40px",
        separatorCount: 1,
      });
      await runtime.page.getByRole("button", { name: "Expand context panel" }).click();
      expect(await runtime.page.evaluate(() => {
        const layout = document.querySelector<HTMLElement>(".workspace-layout")!;
        const sidebarBox = document.querySelector(".workspace-sidebar")!.getBoundingClientRect();
        const centerBox = document.querySelector(".workspace-center")!.getBoundingClientRect();
        const contextBox = document.querySelector(".workspace-context")!.getBoundingClientRect();
        const layoutBox = layout.getBoundingClientRect();
        return {
          contextWidth: contextBox.width,
          fullHeight: [sidebarBox, centerBox, contextBox].every((box) =>
            box.top === layoutBox.top && box.bottom === layoutBox.bottom
          ),
          layoutWidth: getComputedStyle(layout)
            .getPropertyValue("--workspace-context-column-width").trim(),
          separatorCount: document.querySelectorAll('[role="separator"]').length,
        };
      })).toEqual({
        contextWidth: 260,
        fullHeight: true,
        layoutWidth: "260px",
        separatorCount: 2,
      });
      const sidebar = runtime.page.getByRole("separator", {
        name: "Resize project sidebar",
      });
      const context = runtime.page.getByRole("separator", {
        name: "Resize context panel",
      });
      await sidebar.focus();
      await sidebar.press("Shift+ArrowRight");
      await context.focus();
      await context.press("Shift+ArrowLeft");
      expect(await sidebar.getAttribute("aria-valuenow")).toBe("252");
      expect(await context.getAttribute("aria-valuenow")).toBe("292");
      expect(await runtime.page.evaluate(() => ({
        center: document.querySelector("main")?.getBoundingClientRect().width ?? 0,
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }))).toEqual({ center: 736, overflows: false });
      await context.focus();
      await context.press("End");
      await sidebar.focus();
      await sidebar.press("End");
      await context.focus();
      await context.press("Home");
      expect(await sidebar.getAttribute("aria-valuenow")).toBe("360");
      expect(await context.getAttribute("aria-valuenow")).toBe("278");
      expect(await runtime.page.evaluate(() => {
        const sidebarWidth = Number(document.querySelector(
          "[aria-label='Resize project sidebar']",
        )?.getAttribute("aria-valuenow"));
        const contextWidth = Number(document.querySelector(
          "[aria-label='Resize context panel']",
        )?.getAttribute("aria-valuenow"));
        return {
          centralBudget: innerWidth - sidebarWidth - contextWidth - 2,
          centerAtLeastMinimum:
            (document.querySelector("main")?.getBoundingClientRect().width ?? 0) >= 640,
          overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      })).toEqual({ centralBudget: 640, centerAtLeastMinimum: true, overflows: false });
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([{width:390,height:500},{width:390,height:600},{width:900,height:800},{width:1280,height:800}])("keeps the real task conversation compact and anchored at $width x $height",async({width,height})=>{
    let runtime:LayoutRuntime|undefined;
    const id=`task_session_${"c".repeat(26)}`;
    const conversation=Array.from({length:40},(_,sequence)=>({schema_version:1,task_session_id:id,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,sequence,timestamp:"2026-09-02T00:00:00Z",payload:sequence%2===0?{type:"user.message",message:`Feedback ${sequence}`}:{type:"assistant.reply",message:`Reply ${sequence}`,decision:"continue",rolling_summary:"Summary",rolling_summary_revision:sequence}}));
    const detail={schema_version:1,task_session_id:id,display_title:"Conversation layout fixture",kind:"agent",phase:"conversing",revision:1,output_policy:"global",created_at:"2026-09-02T00:00:00Z",updated_at:"2026-09-02T00:00:00Z",agent_attempt_ids:[],conversation,runs:[],agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation:{schema_version:2,task_session_id:id,creation_id:"layout_work",aggregate_revision:1,document_revision:1,current_stage:"brief",current_mode:"interactive",phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}};
    try {
      runtime=await launchRuntime(Math.max(800,width),height,true,detail);
      const {page}=runtime;
      await page.getByRole("button",{exact:true,name:"Conversation layout fixture"}).click();
      await page.locator(".task-session-route--agent").waitFor();
      await page.setViewportSize({width,height});
      const geometry=()=>page.evaluate(()=>{
        const route=document.querySelector<HTMLElement>(".task-session-route--agent")!;
        const composer=route.querySelector<HTMLElement>(".task-session-composer")!;
        const timeline=route.querySelector<HTMLElement>(".task-session-timeline")!;
        const input=composer.querySelector("textarea")!;
        const main=route.closest("main")!;
        return {mainHeight:main.clientHeight,mainScrollHeight:main.scrollHeight,mainPadding:getComputedStyle(main).padding,routeHeight:route.getBoundingClientRect().height,routeTop:route.getBoundingClientRect().top,mainTop:main.getBoundingClientRect().top,children:[...main.children].map(child=>({class:child.className,height:child.getBoundingClientRect().height,top:child.getBoundingClientRect().top})),mainGap:main.getBoundingClientRect().bottom-composer.getBoundingClientRect().bottom,bottomGap:route.getBoundingClientRect().bottom-composer.getBoundingClientRect().bottom,composerHeight:composer.getBoundingClientRect().height,timelineHeight:timeline.clientHeight,timelineScrolls:timeline.scrollHeight>timeline.clientHeight,mainScrolls:main.scrollHeight>main.clientHeight+1,inputHeight:input.getBoundingClientRect().height,inputFont:getComputedStyle(input).fontSize,bodyFont:getComputedStyle(document.body).fontSize,titleFont:getComputedStyle(route.querySelector("h2")!).fontSize,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,bodyScrolls:composer.querySelector(".agent-composer__body")!.scrollHeight>composer.querySelector(".agent-composer__body")!.clientHeight};
      });
      const compact=await geometry();
      console.log("conversation geometry",width,height,compact);
      expect(compact.bottomGap).toBe(12);expect(compact.mainGap).toBe(12);expect(compact.inputHeight).toBe(64);expect(compact.composerHeight).toBeLessThan(320);expect(compact.timelineHeight).toBeGreaterThanOrEqual(120);expect(compact.timelineScrolls).toBe(true);expect(compact.mainScrolls).toBe(false);expect(compact.overflow).toBe(false);expect(compact.inputFont).toBe("13px");expect(compact.bodyFont).toBe("13px");expect(compact.titleFont).toBe("15px");
      expect(await page.locator(".task-settings-disclosure").count()).toBe(0);
      const messageLayout=await page.locator(".task-session-turn").last().evaluate(turn=>{
        const assistant=turn.querySelector<HTMLElement>(".agent-message--assistant")!;
        const bubble=assistant.querySelector<HTMLElement>(".agent-message-bubble")!;
        const user=turn.querySelector<HTMLElement>(".agent-message--user")!;
        const sent=user.querySelector("time")!,userBubble=user.querySelector(".agent-message-bubble")!;
        return {avatarCount:turn.querySelectorAll(".agent-message-avatar").length,
          replyUsesFullRow:Math.abs(assistant.getBoundingClientRect().width-turn.getBoundingClientRect().width)<1,
          replyHasNoGutter:Math.abs(bubble.getBoundingClientRect().left-assistant.getBoundingClientRect().left)<1,
          timeAboveMessage:sent.getBoundingClientRect().bottom<=userBubble.getBoundingClientRect().top,
          timerCount:assistant.querySelectorAll("[role=timer]").length};
      });
      expect(messageLayout).toEqual({avatarCount:0,replyUsesFullRow:true,replyHasNoGutter:true,timeAboveMessage:true,timerCount:1});
      await page.locator("main").screenshot({path:join(tmpdir(),`onepix-conversation-meta-${width}x${height}.png`)});
      const footer=page.locator(".agent-planning-actions");
      expect(await footer.getByRole("combobox",{name:"Creation mode"}).isVisible()).toBe(true);
      expect(await footer.getByRole("checkbox",{name:"Explore"}).isVisible()).toBe(true);
      expect(await footer.getByRole("button",{name:"Start",exact:true}).isVisible()).toBe(true);
    } finally {await closeRuntime(runtime);}
  },20000);

  it.each([
    { width: 390, theme: "light" }, { width: 390, theme: "dark" },
    { width: 900, theme: "light" }, { width: 900, theme: "dark" },
  ])("contains rich assistant replies at $width px in $theme mode", async ({ width, theme }) => {
    let runtime: LayoutRuntime | undefined;
    const id = `task_session_${"d".repeat(26)}`;
    const timestamp = "2026-09-02T00:00:00Z";
    const markdown = [
      "## Creation plan", "", "1. **Canvas**: portrait", "2. *Duration*: five seconds", "",
      "> Keep the existing task and media.", "", "```text", "frame_".repeat(100), "```", "",
      `| ${Array.from({ length: 32 }, (_, index) => `Field ${index + 1}`).join(" | ")} |`,
      `| ${Array.from({ length: 32 }, () => "---").join(" | ")} |`,
      `| ${Array.from({ length: 31 }, () => "Value").concat("Final frame").join(" | ")} |`,
    ].join("\n");
    const conversation = [
      { schema_version: 1, task_session_id: id, event_id: `task_session_event_${"1".repeat(26)}`, sequence: 0, timestamp, payload: { type: "user.message", message: "Show the creation plan" } },
      { schema_version: 1, task_session_id: id, event_id: `task_session_event_${"2".repeat(26)}`, sequence: 1, timestamp, payload: { type: "assistant.reply", message: markdown, decision: "continue", rolling_summary: "Summary", rolling_summary_revision: 1 } },
    ];
    const detail = { schema_version: 1, task_session_id: id, display_title: "Rich reply layout fixture", kind: "agent", phase: "conversing", revision: 1, output_policy: "global", created_at: timestamp, updated_at: timestamp, agent_attempt_ids: [], conversation, runs: [], agent_composition: { schema_version: 2, source_selections: { knowledge: [], skills: [] } }, creation: { schema_version: 2, task_session_id: id, creation_id: "layout_work", aggregate_revision: 1, document_revision: 1, current_stage: "brief", current_mode: "interactive", phase: "working", recoverable_status: { code: "ready_to_continue", label: "Ready to continue" }, artifact_previews: { items: [], offset: 0, total_count: 0 }, confirmations: { items: [], offset: 0, total_count: 0 } } };
    try {
      runtime = await launchRuntime(Math.max(800, width), 800, true, detail);
      const { page } = runtime;
      await page.getByRole("button", { exact: true, name: "Rich reply layout fixture" }).click();
      await page.locator(".task-session-route--agent").waitFor();
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      expect(await page.getByRole("heading", { name: "Creation plan" }).count()).toBe(1);
      expect(await page.locator(".assistant-markdown ol > li").count()).toBe(2);
      const geometry = await page.locator(".assistant-markdown").evaluate(element => {
        const reply = element as HTMLElement;
        const pre = reply.querySelector("pre")!;
        const table = reply.querySelector("table")!;
        const tableViewport = table.parentElement!;
        pre.scrollLeft = pre.scrollWidth;
        tableViewport.scrollLeft = tableViewport.scrollWidth;
        return {
          documentOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          replyOverflows: reply.scrollWidth > reply.clientWidth + 1,
          preScrolls: pre.scrollWidth > pre.clientWidth && pre.scrollLeft > 0,
          tableScrolls: tableViewport.scrollWidth > tableViewport.clientWidth && tableViewport.scrollLeft > 0,
          tableEndReachable: table.querySelector("td:last-child")!.getBoundingClientRect().right <= tableViewport.getBoundingClientRect().right + 1,
          bodyFont: getComputedStyle(document.body).fontSize,
          replyFont: getComputedStyle(reply).fontSize,
          headingFont: Number.parseFloat(getComputedStyle(reply.querySelector("h2")!).fontSize),
        };
      });
      expect(geometry.documentOverflows).toBe(false);
      expect(geometry.replyOverflows).toBe(false);
      expect(geometry.preScrolls).toBe(true);
      expect(geometry.tableScrolls).toBe(true);
      expect(geometry.tableEndReachable).toBe(true);
      expect(geometry.replyFont).toBe(geometry.bodyFont);
      expect(geometry.headingFont).toBeLessThanOrEqual(16);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("keeps the project sidebar separator behind the opaque Skill picker shield", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      await navigateCentralSurface(runtime, "New task", 1280, 800);
      await runtime.page.locator(".agent-planning-workspace").evaluate((workspace) => {
        workspace.classList.add("agent-planning-workspace--conversation");
      });
      await runtime.page.getByRole("button", { exact: true, name: "Add skill" }).click();
      await runtime.page.getByRole("dialog", { exact: true, name: "Skill picker" }).waitFor();

      const initialValue = await runtime.page.getByRole("separator", {
        name: "Resize project sidebar",
      }).getAttribute("aria-valuenow");
      const layering = await runtime.page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>(".agent-skill-picker__popup")!;
        const separator = document.querySelector<HTMLElement>(
          ".workspace-resize-handle--sidebar",
        )!;
        const dialogBox = dialog.getBoundingClientRect();
        const separatorBox = separator.getBoundingClientRect();
        const intersectionTop = Math.max(dialogBox.top, separatorBox.top);
        const intersectionBottom = Math.min(dialogBox.bottom, separatorBox.bottom);
        const topmost = document.elementFromPoint(
          separatorBox.left + (separatorBox.width / 2),
          intersectionTop + ((intersectionBottom - intersectionTop) / 2),
        );
        return {
          background: getComputedStyle(dialog).backgroundColor,
          dialogCoversSeparator: topmost !== null && dialog.contains(topmost),
          intersects: intersectionBottom > intersectionTop,
        };
      });
      expect(layering.intersects).toBe(true);
      expect(layering.dialogCoversSeparator).toBe(true);
      expect(layering.background).not.toMatch(/rgba\([^)]*,\s*(?:0|0?\.\d+)\s*\)$/u);
      expect(layering.background).not.toBe("transparent");

      const separatorBox = await runtime.page.getByRole("separator", {
        name: "Resize project sidebar",
      }).boundingBox();
      expect(separatorBox).not.toBeNull();
      await runtime.page.mouse.move(
        separatorBox!.x + (separatorBox!.width / 2),
        100,
      );
      await runtime.page.mouse.down();
      await runtime.page.mouse.move(separatorBox!.x + 80, 100);
      await runtime.page.mouse.up();
      expect(await runtime.page.getByRole("separator", {
        name: "Resize project sidebar",
      }).getAttribute("aria-valuenow")).toBe(initialValue);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("opens a single task result and fullscreens each individual video through its native control", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1512, 800, false, undefined, false, true);
      const { page } = runtime;
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await navigateCentralSurface(runtime, "History task", 1512, 800);
      await page.locator(".history-detail").waitFor();
      expect(await page.locator(".history-toolbar, .history-list-pane").count()).toBe(0);
      await page.getByRole("separator", { name: "Resize context panel" }).press("Home");
      const session = await page.context().newCDPSession(page);

      const nativeFullscreen = async (label: string): Promise<void> => {
        const player = page.getByLabel(label, { exact: true });
        await player.hover();
        const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
        interface ControlNode {
          readonly nodeId: number;
          readonly nodeName: string;
          readonly attributes?: string[];
          readonly children?: ControlNode[];
          readonly shadowRoots?: ControlNode[];
        }
        const find = (node: ControlNode, owner = ""): number | undefined => {
          if (node.nodeName === "VIDEO") {
            const index = node.attributes?.indexOf("aria-label") ?? -1;
            owner = index < 0 ? "" : node.attributes?.[index + 1] ?? "";
          }
          if (owner === label && node.attributes?.includes("-webkit-media-controls-fullscreen-button") &&
              !node.attributes.includes("display: none;") && !node.attributes.includes("true")) return node.nodeId;
          for (const child of [...node.children ?? [], ...node.shadowRoots ?? []]) {
            const found = find(child, owner);
            if (found !== undefined) return found;
          }
          return undefined;
        };
        const nodeId = find(root);
        expect(nodeId, label).toBeDefined();
        const { model } = await session.send("DOM.getBoxModel", { nodeId: nodeId! });
        const x = (model.border[0]! + model.border[4]!) / 2;
        const y = (model.border[1]! + model.border[5]!) / 2;
        await page.mouse.click(x, y);
      };

      for (const label of ["Frame 1 preview", "Frame 2 preview"]) {
        const player = page.getByLabel(label, { exact: true });
        await player.evaluate(async (video: HTMLVideoElement) => { video.muted = true; await video.play(); });
        const original = await player.elementHandle();
        await nativeFullscreen(label);
        await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("aria-label"))).toBe(label);
        const fullGeometry = await player.evaluate(video => {
          const box = video.getBoundingClientRect();
          return { connected: video.isConnected, height: box.height, width: box.width, viewportHeight: innerHeight, viewportWidth: innerWidth };
        });
        expect(fullGeometry.connected).toBe(true);
        expect(fullGeometry.height).toBe(fullGeometry.viewportHeight);
        expect(fullGeometry.width).toBe(fullGeometry.viewportWidth);
        await nativeFullscreen(label);
        await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
        expect(await original?.evaluate(video => video.isConnected)).toBe(true);
        expect(await player.evaluate((video, prior) => video === prior, original)).toBe(true);
        expect(await player.evaluate((video: HTMLVideoElement) => video.readyState >= 2 && !video.paused)).toBe(true);
      }
      await page.setViewportSize({ height: 800, width: 800 });
      await page.getByRole("button", { name: "Back to history" }).click();
      await page.setViewportSize({ height: 800, width: 1512 });
      await page.getByRole("searchbox", { name: "Search history" }).waitFor();
      expect(await page.locator(".history-list-pane").count()).toBe(1);
      expect(await page.locator(".history-toolbar").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.getByRole("button", { name: /Open Current launch reel/u }).click();
      await page.locator(".history-detail").waitFor();
      expect(await page.locator(".history-toolbar, .history-list-pane").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await closeRuntime(runtime);
    }
  }, 30_000);
});
