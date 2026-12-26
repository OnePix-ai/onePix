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
import { dragWorkspacePanel, openWorkspaceProjects, workspaceColumns } from "../../../tests/support/workspace-frame.js";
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
if (electronPackageVersion !== "43.8.13") {
  throw new Error("Renderer layout Electron package version is not pinned to 43.8.13");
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
  { height: 900, layout: "compact", width: 767 },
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
  const compact = width < 768;
  await openWorkspaceProjects(page);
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
      if (element.closest("[inert], [hidden]")) return false;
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
          ".template-grid, .history-detail, .provider-editor__fields, " +
          ".project-task-label .project-row-label-text",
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
        // The embedded conversation reserves space for its own scrollbar.
        // Measure the writable column rather than the outer workbench.
        const content = composer.closest<HTMLElement>("[data-conversation-scroll]")!;
        const composerBox = composer.getBoundingClientRect();
        const left = content.getBoundingClientRect().left + content.clientLeft;
        return {
          documentOverflows:
            document.documentElement.scrollWidth > document.documentElement.clientWidth,
          leftInset: composerBox.left - left,
          rightInset: left + content.clientWidth - composerBox.right,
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
      else {
        await openWorkspaceProjects(page);
        await page.getByRole("button", { exact: true, name: "Conversation layout fixture" }).click();
      }
      const textarea = page.locator(".agent-composer .conversation-draft-editor");
      await textarea.scrollIntoViewIfNeeded();
      for (const [theme, color] of [["light", "rgba(0, 0, 0, 0.12)"], ["dark", "rgba(255, 255, 255, 0.16)"]] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
        const border = await textarea.evaluate(input => {
          const style = getComputedStyle(input);
          const frame = getComputedStyle(input.closest(".agent-composer")!);
          return {
            focused: document.activeElement === input,
            width: frame.borderTopWidth,
            style: frame.borderTopStyle,
            color: frame.borderTopColor,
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
        await openWorkspaceProjects(page);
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
          const inputRect = composer.querySelector(".conversation-draft-editor")!.getBoundingClientRect();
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
      await openWorkspaceProjects(page);
      await page.getByRole("button", { exact: true, name: detail.display_title }).click();
      await page.getByRole("button", { exact: true, name: "Edit and generate again" }).click();
      await page.getByRole("switch", { exact: true, name: "Manual parameters" }).click();
      const textarea = page.locator(".new-task-workspace .task-session-composer .conversation-draft-editor");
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
        await openWorkspaceProjects(page);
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
        await openWorkspaceProjects(page);
        await page.getByRole("button", { exact: true, name: "Conversation layout fixture" }).click();
        await page.setViewportSize({ width, height: 500 });
      }
      await page.getByRole("button", { exact: true, name: "Model settings" }).click();
      const lastModel = page.getByRole("combobox", { exact: true, name: "Transcription" });
      const dialog = page.getByRole("dialog", { name: "Model settings" });
      await dialog.waitFor();
      const footer = page.locator(".agent-planning-actions");
      const geometry = await dialog.evaluate(panel => {
        const box = panel.getBoundingClientRect();
        return {
          inViewport: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          scrolls: panel.scrollHeight > panel.clientHeight,
          overflows: panel.scrollWidth > panel.clientWidth + 1,
          nested: panel.closest(".agent-composer__body") !== null,
        };
      });
      expect(geometry).toMatchObject({ inViewport:true, overflows:false, nested:false });
      if(width===390)expect(geometry.scrolls).toBe(true);
      await lastModel.scrollIntoViewIfNeeded();
      expect(await lastModel.evaluate(model => {
        const box = model.getBoundingClientRect();
        return model.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
      expect(await footer.evaluate(item => item.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await lastModel.focus();
      expect(await lastModel.evaluate(model => document.activeElement === model)).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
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
      const tools = page.locator(".agent-composer-toolbar--compact");
      await tools.waitFor();
      expect(await tools.getByRole("combobox",{name:t("creation.mode")}).count()).toBe(0);
      expect(await page.getByRole("checkbox",{name:t("research.allow")}).count()).toBe(0);
      const plus = tools.getByRole("button",{name:t("agent.action.addAttachments")});
      const permission = tools.getByRole("combobox",{name:t("conversation.current")});
      const plusBox = (await plus.boundingBox())!, permissionBox = (await permission.boundingBox())!;
      expect(plusBox.x + plusBox.width).toBeLessThanOrEqual(permissionBox.x);
      expect(Math.abs(plusBox.y - permissionBox.y)).toBeLessThanOrEqual(2);
      if (process.env.ONEPIX_LAYOUT_SCREENSHOTS === "true") {
        await page.locator("main").screenshot({ path: join(tmpdir(), `onepix-creation-${locale}-${width}.png`) });
      }
      const composer = page.locator(".new-agent-task-composer");
      expect(await composer.getByRole("spinbutton").count()).toBe(0);
      expect(await composer.getByRole("checkbox").count()).toBe(0);
      expect(await overlappingRects(page, [".new-agent-task-composer .conversation-draft-editor", ".composer-add-button", ".conversation-submit"])).toEqual([]);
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
        expect(geometry.controls).toHaveLength(8);
        expect(geometry.controls.map(control => control.height)).toEqual(Array(8).fill(38));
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
        expect(await page.getByRole("dialog").count()).toBe(0);
        expect(
          await page.evaluate(() =>
            document.documentElement.scrollWidth === document.documentElement.clientWidth
          ),
        ).toBe(true);
        expect(await overlappingRects(page, [
          "[data-provider-row]",
          "[data-provider-actions]",
        ])).toEqual([]);
        const settingsText = await page.locator("body").innerText();
        await page.getByRole("button", { name: `Model settings ${longProviderModelId}` }).click();
        const modelSettings = page.getByRole("dialog", { name: "Model settings" });
        const modelGeometry = await modelSettings.getByLabel("Model ID").evaluate((element) => {
          const input = element as HTMLTextAreaElement;
          return {
            clientHeight: input.clientHeight,
            clientWidth: input.clientWidth,
            scrollHeight: input.scrollHeight,
            scrollWidth: input.scrollWidth,
            tagName: input.tagName,
            value: input.value,
          };
        });
        await modelSettings.getByRole("button", { name: "Cancel", exact: true }).click();
        await modelSettings.waitFor({ state: "hidden" });
        await navigateCentralSurface(runtime, "New task", width, height);
        const visitedSurfaces = ["tasks"];
        await page.getByRole("button", { exact: true, name: "Start" }).waitFor();
        const agentComposerGeometry = await page.evaluate(() => {
          const footer = document.querySelector<HTMLElement>(".agent-planning-actions");
          const toolbar = document.querySelector<HTMLElement>(".agent-composer-toolbar");
          // This fixture intentionally omits taskSession. The desktop session
          // toolbar and its popover are exercised in the durable cases below.
          const context = document.querySelector<HTMLElement>(
            '.agent-attachment-button[title="Add context"]',
          );
          const skill = document.querySelector<HTMLElement>(
            '.agent-attachment-button[title="Add skill"]',
          );
          const run = document.querySelector<HTMLElement>(".agent-composer .conversation-submit");
          const runRect = run?.getBoundingClientRect();
          return {
            controlsShareFooter: footer !== null && toolbar !== null &&
              context !== null && skill !== null && run !== null &&
              footer.contains(toolbar) && toolbar.contains(context) &&
              toolbar.contains(skill) && footer.closest(".agent-composer")?.contains(run) === true &&
              Math.abs(footer.getBoundingClientRect().bottom - run.getBoundingClientRect().bottom) <= 1 &&
              (footer.closest(".agent-composer")?.getBoundingClientRect().right ?? 0) - run.getBoundingClientRect().right >= 10,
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
            document.querySelector('.history-preview-panel video[aria-label="Final video"]'),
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
            .filter((element) => element?.closest("details:not([open]), [inert], [hidden]") === null)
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
            mainText: main?.innerText,
            clipped,
            columns: {
              center: box(document.querySelector(".workspace-center")),
              context: box(document.querySelector(".workspace-context")),
              layout: box(document.querySelector(".workspace-root")),
              sidebar: box(document.querySelector('[data-slot="sidebar"] > :first-child')),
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
                '.history-preview-panel video[aria-label="Final video"]',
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
          expect(geometry.main?.width).toBe(geometry.bodyWidth - 280);
        } else {
          expect(geometry.main?.width).toBe(geometry.bodyWidth - 280 - 328);
        }
        expect(geometry.main?.width).toBeLessThanOrEqual(
          geometry.viewportWidth,
        );
        expect(geometry.main?.height).toBeGreaterThan(400);
        expect(modelGeometry.tagName).toBe("TEXTAREA");
        expect(modelGeometry.value).toBe(longProviderModelId);
        expect(modelGeometry.scrollWidth).toBeLessThanOrEqual(modelGeometry.clientWidth + 1);
        expect(modelGeometry.scrollHeight).toBeLessThanOrEqual(modelGeometry.clientHeight + 1);
        expect(modelGeometry.clientHeight).toBeGreaterThanOrEqual(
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
        // The frame owns the brand. Don't duplicate its header in the editor.
        expect(geometry.bodyText.split("onePix / 一素")).toHaveLength(2);
        expect(geometry.mainText).not.toContain("onePix / 一素");
        expect(geometry.bodyText).not.toMatch(/\/canonical|provider-secret/);
        expect(taskGeometry.bodyText).toContain(longAction);
        expect(taskGeometry.documentOverflow).toBe(false);
        expect(taskGeometry.historyPresent).toBe(false);
        expect(taskGeometry.settingsPresent).toBe(false);
        expect(settingsText).toContain("Model providers");
        expect(geometry.bodyText).toContain("Current launch reel");
        expect(await localizedLayoutGeometry(page, width)).toEqual({
          clipped: [],
          documentOverflow: false,
          ellipsized: layout === "compact" ? [] : ["project-row-label-text"],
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
        await page.getByRole("heading", { exact: true, name: "模型服务商" }).waitFor();
        expect(await localizedLayoutGeometry(page, width)).toEqual({
          clipped: [],
          documentOverflow: false,
          ellipsized: layout === "compact" ? [] : ["project-row-label-text"],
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

  it("keeps project rename inside one row at the minimum sidebar width", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      const { page } = runtime;
      await page.getByRole("button", { name: "Create folder project" }).click();
      const createDialog = page.getByRole("dialog", { name: "Create folder project" });
      await createDialog.waitFor();
      await createDialog.getByRole("button", { name: "Create and open" }).click();
      await page.getByRole("button", { name: "More actions for Spring launch" }).waitFor();

      await dragWorkspacePanel(page, "sidebar", -100);
      await expect.poll(async () => (await workspaceColumns(page)).sidebar).toBe(264);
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

      expect(geometry.sidebarWidth).toBeGreaterThan(0);
      expect(geometry.sidebarWidth).toBeLessThanOrEqual(264);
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
      await openWorkspaceProjects(page);
      await page.getByRole("button", { name: "Create folder project" }).click();
      await page.getByRole("dialog", { name: "Create folder project" }).waitFor();
      await page.getByRole("textbox", { name: "Project name" }).waitFor();
      await page.screenshot({path:join(tmpdir(),"onepix-project-dialog.png")});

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
      await openWorkspaceProjects(page);
      await page.getByRole("button", { name: "Create folder project" }).click();
      await page.getByRole("dialog", { name: "Create folder project" })
        .getByRole("button", { name: "Create and open" }).click();

      await openWorkspaceProjects(page);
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

      await openWorkspaceProjects(page);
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
      await openWorkspaceProjects(page);
      await page.getByRole("button", { exact: true, name: "Assets" }).click();
      await page.getByRole("tab", { exact: true, name: "Styles" }).click();
      const workbench = page.getByTestId("render-style-workbench");
      await page.getByRole("tabpanel", { name: "Styles" }).waitFor();
      await workbench.getByRole("table", { name: "Style catalog" }).waitFor();
      await workbench.getByRole("button", { name: "Select Editorial" }).waitFor();

      const categories = page.getByRole("tablist", { name: "Asset categories" });
      const tabs = await categories.evaluate((group) =>
        [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(tab => {
          const { left, right, width, height } = tab.getBoundingClientRect();
          return { left, right, width, height, selected: tab.getAttribute("aria-selected") };
        })
      );
      expect(tabs).toHaveLength(2);
      expect(tabs.map(tab => tab.height)).toEqual([30, 30]);
      expect(tabs[0]!.width).toBe(tabs[1]!.width);
      expect(tabs[0]!.right).toBe(tabs[1]!.left);
      expect(tabs.map(tab => tab.selected)).toEqual(["false", "true"]);
      // The shared control slides one marker under the active tab.
      await expect.poll(() => categories.evaluate(group => {
        const marker = group.querySelector<HTMLElement>(':scope > [aria-hidden="true"]');
        const tab = group.querySelector('[role="tab"][aria-selected="true"]');
        if (!marker || !tab) return false;
        const rect = marker.getBoundingClientRect(), target = tab.getBoundingClientRect();
        return rect.height > 0 && getComputedStyle(marker).backgroundColor !== "rgba(0, 0, 0, 0)" &&
          Math.abs(rect.left - target.left) < 1 && Math.abs(rect.right - target.right) < 1;
      })).toBe(true);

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
          toolbarControlHeights: [...surface.querySelectorAll<HTMLElement>(".render-style-toolbar .management-search, .render-style-toolbar select, .render-style-heading button")].map(control => control.getBoundingClientRect().height),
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
      expect(workbenchGeometry.toolbarControlHeights).toHaveLength(6);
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
      await page.getByRole("button",{name:"Add attachments",exact:true}).click();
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
        await openWorkspaceProjects(page);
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

  it("fits Chinese workspace pages between both rails and inside a phone-width drawer", async () => {
    const runtime = await launchRuntime(1550, 940, true, undefined, true);
    const { page } = runtime;
    const wide = {width: 1550, height: 940};
    const capture = async (surface: string, settingsSection?: string) => {
      for (const size of [wide, {width: 1190, height: 780}, {width: 390, height: 790}]) {
        await page.setViewportSize(size);
        if (settingsSection) {
          await page.locator(`.settings-navigation [aria-controls="settings-${settingsSection}"]`).click();
          await expect.poll(async () => {
            const bounds = await page.locator("#settings-"+settingsSection).boundingBox();
            return bounds !== null && bounds.y >= 0 && bounds.y <= size.height-40;
          }).toBe(true);
        }
        await page.waitForTimeout(360);
        const main = page.locator(".workspace-main");
        await main.waitFor();
        await page.screenshot({path:join(tmpdir(),`onepix-audit-${surface}-${size.width}.png`)});
        const overrun = await main.evaluate(element => element.scrollWidth - element.clientWidth);
        expect.soft(overrun, `${surface} at ${size.width}`).toBeLessThanOrEqual(1);
        if (surface === "create" || surface === "manual") {
          const title = await main.locator("#tasks-heading").boundingBox();
          const toggle = await main.locator(".creation-mode-switch").boundingBox();
          expect.soft(Math.abs(title!.y + title!.height/2 - toggle!.y - toggle!.height/2)).toBeLessThan(3);
          expect.soft(toggle!.height).toBeGreaterThanOrEqual(34);
        }
        if (surface === "materials") {
          expect.soft(await main.getByRole("alert").count()).toBe(0);
          expect.soft(await main.locator(".material-table tbody tr").count()).toBeGreaterThan(0);
        }
        const list = surface === "skills" ? ".library-list-region"
          : surface === "styles" ? ".render-style-table-scroll"
          : surface === "materials" ? ".material-table-scroll" : null;
        if (list && size.width >= 1190) {
          const area = main.locator(list);
          expect.soft(await area.evaluate(node=>node.scrollWidth-node.clientWidth), surface).toBeLessThanOrEqual(1);
          expect.soft(await area.locator("th").evaluateAll(headers=>headers.every(node=>node.scrollWidth <= node.clientWidth + 1)), surface).toBe(true);
          if (surface === "styles") {
            expect.soft(await area.locator("td:last-child button").first().evaluate(node=>
              node.getBoundingClientRect().right <= node.parentElement!.getBoundingClientRect().right)).toBe(true);
          }
        }
      }
      await page.setViewportSize(wide);
      await page.waitForTimeout(360);
    };
    const navigate = async (name: string) => {
      await openWorkspaceProjects(page);
      await page.getByTestId("configuration-nav").getByRole("button", {name, exact:true}).click();
    };
    try {
      await page.evaluate(() => {document.documentElement.dataset.platform = "darwin";});
      await navigate("Settings");
      await page.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
      await capture("settings");
      for (const section of ["models","plugins","presets","taskLimits","search"]) {
        await capture("settings-" + section, section);
      }
      await navigate("资产");
      await page.getByRole("tab", {name:"素材",exact:true}).waitFor();
      await capture("materials");
      await page.getByRole("tab", {name:"样式",exact:true}).click();
      await capture("styles");
      await navigate("知识");
      await capture("knowledge");
      await navigate("技能");
      await capture("skills");
      await navigateCentralSurface(runtime, "New task", wide.width, wide.height, "新任务");
      await page.locator(".new-agent-task-composer").waitFor();
      await capture("create");
      await page.locator(".creation-mode-switch").click();
      await capture("manual");
      const modes = page.locator(".source-type-control button");
      const surfaces = ["script","assets","avatar","motion","transfer","batch","manifest"];
      for (let i = 1; i < await modes.count(); i++) {
        await modes.nth(i).click();
        await capture("manual-" + surfaces[i]);
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 120_000);

  it("keeps permission, dictation and file controls reachable in the Chinese composer", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1560, 940, true, undefined, true);
      const { page } = runtime;
      await page.evaluate(() => { document.documentElement.dataset.platform = "darwin"; });
      await page.setViewportSize({ width: 1550, height: 940 });
      await navigateCentralSurface(runtime, "Settings", 1550, 940);
      await page.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
      const t = createTranslate("zh-CN");
      await navigateCentralSurface(runtime, "New task", 1550, 940, t("workspace.newTask"));
      const composer = page.locator(".new-agent-task-composer");
      const permission = composer.getByRole("combobox", { name: t("conversation.current") });
      const mic = composer.getByRole("button", { name: t("conversation.voiceInput") });
      const plus = composer.getByRole("button", { name: t("agent.action.addAttachments") });
      const models = composer.getByRole("button", { name: t("agent.modelSettings.label") });
      await permission.waitFor();
      await mic.waitFor();
      await expect.poll(() => permission.isEnabled()).toBe(true);
      expect(await mic.isEnabled()).toBe(true);
      await permission.selectOption("auto");
      for (const width of [1550, 900, 390]) {
        await page.setViewportSize({ width, height: width < 900 ? 810 : 940 });
        await expect.poll(async () => (await composer.boundingBox())!.width).toBeLessThan(width);
        await page.screenshot({path:join(tmpdir(),`onepix-frame-composer-zh-${width}.png`)});
        const panel = (await composer.boundingBox())!;
        let edge=panel.x;
        const mid=(await permission.boundingBox())!;
        for (const item of [plus, permission, models, mic, composer.locator(".conversation-submit")]) {
          const box = (await item.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(edge);
          edge = box.x + box.width;
          expect(Math.abs(box.y + box.height / 2 - mid.y - mid.height / 2)).toBeLessThan(2);
          expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 1);
        }
        expect(await permission.inputValue()).toBe("auto");
        for (const [key, trigger] of [["attachments",plus],["models",models]] as const) {
          await trigger.click();
          const popup=page.locator(".composer-popover--"+key);
          await popup.waitFor();
          const rect=(await popup.boundingBox())!;
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.y).toBeGreaterThanOrEqual(0);
          expect(rect.x+rect.width).toBeLessThanOrEqual(width);
          expect(await popup.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
          if(key==="attachments")expect(await popup.getByRole("button").count()).toBe(5);
          await page.screenshot({path:join(tmpdir(), "onepix-frame-"+key+"-zh-"+width+".png")});
          await page.keyboard.press("Escape");
          await popup.waitFor({state:"hidden"});
        }
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 45_000);

  it("keeps settings groups, skill columns and native macOS controls reachable on resize", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1560, 960);
      const { page } = runtime;
      // This standalone fixture uses its own preload. Simulate hiddenInset's
      // platform marker before resizing the frame, without changing OS settings.
      await page.evaluate(() => { document.documentElement.dataset.platform = "darwin"; });
      await page.setViewportSize({ width: 1550, height: 940 });
      await expect.poll(async () =>
        (await page.locator("[data-window-drag] [data-sidebar-toggle]").first().boundingBox())?.y ?? Infinity,
      ).toBeLessThan(24);
      await page.screenshot({path:join(tmpdir(),"onepix-frame-desktop.png")});
      await page.getByTestId("configuration-nav").getByRole("button", { exact: true, name: "Skill library" }).click();
      const table = page.getByRole("table", { name: "Skill list" });
      await table.getByRole("button", {name: /brand-tone/}).waitFor();
      expect(await table.getByRole("columnheader").count()).toBe(6);
      await page.screenshot({path:join(tmpdir(),"onepix-frame-skills.png")});
      await navigateCentralSurface(runtime, "Settings", 1550, 940);
      const controls = page.locator(".settings-navigation");
      const general = page.locator('[data-preference="general"]');
      const expectVisibleGroup = async (id: string) => {
        // Scroll uses a smooth transition. Check the destination rather than
        // capturing the active nav highlight before its controls are visible.
        const group = page.locator('[data-preference="' + id + '"]');
        await expect.poll(async () => {
          const bounds = await group.boundingBox();
          return bounds !== null && bounds.y >= 46 && bounds.y < 230;
        }).toBe(true);
      };
      await general.waitFor();
      await page.screenshot({path:join(tmpdir(),"onepix-frame-settings.png")});
      const list = (await controls.boundingBox())!;
      expect(list.x + list.width).toBeLessThanOrEqual((await general.boundingBox())!.x);
      await page.getByRole("button", {name: "Collapse sidebar"}).click();
      const opener = page.locator("[data-sidebar-opener]");
      await opener.waitFor();
      await expect.poll(async () => (await workspaceColumns(page)).sidebar).toBe(0);
      const box = (await opener.boundingBox())!;
      expect(box.x).toBeGreaterThan(70);
      expect(box.x + box.width).toBeLessThanOrEqual((await page.locator(".workspace-titlebar__title").boundingBox())!.x);
      for (const width of [900, 390]) {
        await page.setViewportSize({ width, height: 780 });
        await controls.getByRole("button").first().click();
        await expectVisibleGroup("general");
        await page.screenshot({path:join(tmpdir(),`onepix-frame-settings-${width}.png`)});
        const body = (await general.boundingBox())!;
        expect(body.x).toBeGreaterThanOrEqual(0);
        expect(body.x + body.width).toBeLessThanOrEqual(width);
        expect(await page.locator(".workspace-main").evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
        await controls.getByRole("button").nth(2).click();
        await expect.poll(() => controls.getByRole("button").nth(2).getAttribute("aria-current")).toBe("location");
        await expectVisibleGroup("plugins");
        await page.screenshot({path:join(tmpdir(),`onepix-frame-plugins-${width}.png`)});
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 45_000);

  it("keeps file controls off the work surface and centers the collapsed settings menu", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      const { page } = runtime;
      await page.getByRole("button", { name: "Collapse file panel" }).click();
      const open = page.getByRole("button", { name: "Expand context panel" });
      const box = (await open.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual((await page.locator(".workspace-main").boundingBox())!.y);
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      if (await page.evaluate(() => document.documentElement.dataset.platform === "darwin")) {
        // DSH hides the rail on macOS. The reopen control must clear the traffic lights.
        const opener = (await page.locator("[data-sidebar-opener]").boundingBox())!;
        expect(opener.x).toBeGreaterThan(70);
        expect(opener.x + opener.width).toBeLessThanOrEqual((await page.locator(".workspace-titlebar__title").boundingBox())!.x);
      } else {
        const rail = page.locator('.studio-navigation[data-collapsed="true"]');
        await rail.locator(".configuration-toggle").click();
        await rail.locator(".configuration-more").click();
        const menu = rail.getByRole("menu");
        const settings = menu.getByRole("menuitem", { name: "Settings" });
        await settings.focus();
        const bounds = (await menu.boundingBox())!;
        const icon = (await settings.locator("svg").boundingBox())!;
        expect(Math.abs(icon.x + icon.width / 2 - bounds.x - bounds.width / 2)).toBeLessThan(1);
        expect((await settings.boundingBox())!.width).toBeLessThan(bounds.width);
      }
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("collapses and restores the file panel and bounds both drags to preserve the task area", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1280, 800);
      const { page } = runtime;
      await page.getByRole("button", { name: "Collapse file panel" }).click();
      await expect.poll(() => workspaceColumns(page))
        .toEqual({ sidebar: 280, center: 1000, rightbar: 0, overflow: false });
      expect(await page.locator('.workspace-context, [data-side="rightbar"]').count()).toBe(0);
      await page.getByRole("button", { name: "Expand context panel" }).click();
      await expect.poll(() => workspaceColumns(page))
        .toEqual({ sidebar: 280, center: 672, rightbar: 328, overflow: false });
      expect(await page.evaluate(() => {
        const root = document.querySelector(".workspace-root")!.getBoundingClientRect();
        return ['[data-slot="sidebar"] > :first-child', ".workspace-center", ".workspace-context"]
          .every(selector => {
            const box = document.querySelector(selector)!.getBoundingClientRect();
            return box.top === root.top && box.bottom === root.bottom;
          });
      })).toBe(true);

      await dragWorkspacePanel(page, "rightbar", 100);
      await dragWorkspacePanel(page, "sidebar", 200);
      await expect.poll(() => workspaceColumns(page))
        .toEqual({ sidebar: 420, center: 560, rightbar: 300, overflow: false });
      await dragWorkspacePanel(page, "rightbar", -400);
      await expect.poll(() => workspaceColumns(page))
        .toEqual({ sidebar: 420, center: 400, rightbar: 460, overflow: false });
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("opens the task trace in the header without leaving the current conversation position", async () => {
    const detail = {
      ...conversationLayoutDetail(),
      display_title: "城市探险记 · 五集版 · 第01集完整版 · 480p",
      output_owner_task_id: "task_0123456789abcdef01234567",
    };
    const runtime = await launchRuntime(1550, 900, true, detail, true);
    try {
      const { page } = runtime;
      page.setDefaultTimeout(5_000);
      await page.emulateMedia({ colorScheme: "dark" });
      await navigateCentralSurface(runtime, "Settings", 1550, 900);
      await page.getByRole("combobox", { name: "Interface language" }).selectOption("zh-CN");
      await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
      await openWorkspaceProjects(page);
      await page.getByRole("button", { name: detail.display_title, exact: true }).click();
      const header = page.locator(".task-session-header");
      const trace = header.getByRole("button", { name: "轨迹", exact: true });
      const log = page.getByRole("log");
      await log.getByText("Reply 39", { exact: true }).waitFor();
      await header.screenshot({ path: join(tmpdir(), "onepix-conversation-header-zh.png") });
      const position = await log.evaluate(node => {
        node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
        return node.scrollTop;
      });
      expect(position).toBeGreaterThan(0);
      await trace.click();
      const dialog = page.getByRole("dialog", { name: "调用轨迹" });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(await trace.evaluate(node => node === document.activeElement)).toBe(true);
      expect(await log.evaluate(node => node.scrollTop)).toBe(position);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it.each([
    {width:390,height:500,withOutput:true}, {width:390,height:600,withOutput:false},
    {width:900,height:800,withOutput:false}, {width:1280,height:800,withOutput:true},
  ])("keeps the real task conversation compact and anchored at $width x $height",async({width,height,withOutput})=>{
    let runtime:LayoutRuntime|undefined;
    const id=`task_session_${"c".repeat(26)}`;
    const conversation=Array.from({length:40},(_,sequence)=>({schema_version:1,task_session_id:id,event_id:`task_session_event_${String(sequence).padStart(26,"0")}`,sequence,timestamp:"2026-09-02T00:00:00Z",payload:sequence%2===0?{type:"user.message",message:`Feedback ${sequence}`}:{type:"assistant.reply",message:`Reply ${sequence}`,decision:"continue",rolling_summary:"Summary",rolling_summary_revision:sequence}}));
    const detail={schema_version:1,task_session_id:id,display_title:"Conversation layout fixture",kind:"agent",phase:"conversing",revision:1,output_policy:"global",created_at:"2026-09-02T00:00:00Z",updated_at:"2026-09-02T00:00:00Z",agent_attempt_ids:[],conversation,runs:[],agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[]}},creation:{schema_version:2,task_session_id:id,creation_id:"layout_work",aggregate_revision:1,document_revision:1,current_stage:"brief",current_mode:"interactive",phase:"working",recoverable_status:{code:"ready_to_continue",label:"Ready to continue"},artifact_previews:{items:[],offset:0,total_count:0},confirmations:{items:[],offset:0,total_count:0}}};
    try {
      const task = withOutput ? { ...detail, output_owner_task_id: "task_0123456789abcdef01234567" } : detail;
      runtime=await launchRuntime(Math.max(800,width),height,true,task,true);
      const {page}=runtime;
      await openWorkspaceProjects(page);
      await page.getByRole("button",{exact:true,name:"Conversation layout fixture"}).click();
      await page.locator(".task-session-route--agent").waitFor();
      await page.setViewportSize({width,height});
      if (width < 768) {
        // The workspace and DSH react to resize independently. Measure only
        // after the expanded project rail has given the full width to chat.
        await expect.poll(() => page.locator("main").getAttribute("data-layout")).toBe("compact");
        await expect.poll(() => workspaceColumns(page))
          .toEqual({ sidebar: 0, center: width, rightbar: 0, overflow: false });
        const opener = await page.locator("[data-sidebar-opener]").boundingBox();
        const caption = await page.locator(".system-band .section-kicker").boundingBox();
        expect(opener).not.toBeNull();
        expect(caption).not.toBeNull();
        expect(caption!.y).toBeGreaterThanOrEqual(opener!.y + opener!.height);
      }
      const geometry=()=>page.evaluate(()=>{
        const route=document.querySelector<HTMLElement>(".task-session-route--agent")!;
        const composer=route.querySelector<HTMLElement>(".task-session-composer")!;
        const timeline=route.querySelector<HTMLElement>(".task-session-timeline")!;
        const input=composer.querySelector(".conversation-draft-editor")!;
        const main=route.closest("main")!;
        const metrics=route.querySelector<HTMLElement>(".conversation-metrics")!.getBoundingClientRect();
        return {mainHeight:main.clientHeight,mainScrollHeight:main.scrollHeight,mainPadding:getComputedStyle(main).padding,routeHeight:route.getBoundingClientRect().height,routeTop:route.getBoundingClientRect().top,mainTop:main.getBoundingClientRect().top,children:[...main.children].map(child=>({class:child.className,height:child.getBoundingClientRect().height,top:child.getBoundingClientRect().top})),mainGap:main.getBoundingClientRect().bottom-metrics.bottom,bottomGap:route.getBoundingClientRect().bottom-metrics.bottom,metricsGap:metrics.top-composer.getBoundingClientRect().bottom,metricsHeight:metrics.height,composerHeight:composer.getBoundingClientRect().height,timelineHeight:timeline.clientHeight,timelineScrolls:timeline.scrollHeight>timeline.clientHeight,mainScrolls:main.scrollHeight>main.clientHeight+1,inputHeight:input.getBoundingClientRect().height,inputFont:getComputedStyle(input).fontSize,bodyFont:getComputedStyle(document.body).fontSize,titleFont:getComputedStyle(route.querySelector("h2")!).fontSize,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,bodyScrolls:composer.querySelector(".agent-composer__body")!.scrollHeight>composer.querySelector(".agent-composer__body")!.clientHeight};
      });
      const compact=await geometry();
      const lastActions = await page.locator(".conversation-turn-actions").last().boundingBox();
      const inputBox = await page.locator(".task-session-composer").boundingBox();
      expect(inputBox!.y - lastActions!.y - lastActions!.height).toBeGreaterThanOrEqual(6);
      expect(await page.locator(".conversation-metrics").evaluate(node=>getComputedStyle(node).display)).toBe("flex");
      const header = page.locator(".task-session-header");
      const trace = header.getByRole("button", { name: "Trace", exact: true });
      const phaseBox = (await header.locator(".task-session-phase").boundingBox())!;
      const traceBox = (await trace.boundingBox())!;
      expect(traceBox.height).toBeGreaterThanOrEqual(30);
      expect(traceBox.y).toBeGreaterThanOrEqual(phaseBox.y + phaseBox.height);
      expect(traceBox.x + traceBox.width).toBeCloseTo(phaseBox.x + phaseBox.width, 0);
      if (withOutput) {
        const idBox = await header.locator(".copyable-task-id").boundingBox();
        expect(idBox!.x + idBox!.width).toBeLessThan(traceBox.x);
        expect(idBox!.y + idBox!.height / 2).toBeCloseTo(traceBox.y + traceBox.height / 2, 0);
      }
      console.log("conversation geometry",width,height,compact);
      expect(compact.metricsGap).toBe(6);
      expect(compact.metricsHeight).toBeGreaterThanOrEqual(18);
      expect(compact.bottomGap).toBe(12);
      expect(compact.mainGap).toBe(12);
      expect(compact.inputHeight).toBe(64);
      expect(compact.composerHeight).toBeLessThan(320);
      expect(compact.timelineHeight).toBeGreaterThanOrEqual(120);
      expect(compact.timelineScrolls).toBe(true);
      expect(compact.mainScrolls).toBe(false);
      expect(compact.overflow).toBe(false);
      expect(compact.inputFont).toBe("15px");
      expect(compact.bodyFont).toBe("13px");
      expect(compact.titleFont).toBe("15px");
      expect(await page.locator(".task-settings-disclosure").count()).toBe(0);
      const messageLayout=await page.locator("[data-conversation-content] .task-session-turn[data-row-key]").last().evaluate(turn=>{
        const assistant=turn.querySelector<HTMLElement>(".agent-message--assistant")!;
        const bubble=assistant.querySelector<HTMLElement>(".agent-message-bubble")!;
        const user=turn.querySelector<HTMLElement>(".agent-message--user")!;
        const sent=user.querySelector("time")!,userBubble=user.querySelector(".agent-message-bubble")!;
        return {avatarCount:turn.querySelectorAll(".agent-message-avatar").length,
          replyUsesFullRow:Math.abs(assistant.getBoundingClientRect().width-turn.getBoundingClientRect().width)<1,
          replyHasNoGutter:Math.abs(bubble.getBoundingClientRect().left-assistant.getBoundingClientRect().left)<1,
          timeBelowMessage:sent.getBoundingClientRect().top>=userBubble.getBoundingClientRect().bottom,
          timerCount:assistant.querySelectorAll("[role=timer]").length};
      });
      expect(messageLayout).toEqual({avatarCount:0,replyUsesFullRow:true,replyHasNoGutter:true,timeBelowMessage:true,timerCount:1});
      await page.locator("main").screenshot({path:join(tmpdir(),`onepix-conversation-meta-${width}x${height}.png`)});
      const footer=page.locator(".agent-planning-actions");
      expect(await footer.getByRole("combobox",{name:"Creation mode"}).count()).toBe(0);
      expect(await footer.getByRole("checkbox",{name:"Explore"}).count()).toBe(0);
      expect(await footer.getByRole("button",{name:"Add attachments"}).isVisible()).toBe(true);
      expect(await footer.getByRole("button",{name:"Model settings"}).isVisible()).toBe(true);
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
      await openWorkspaceProjects(page);
      await page.getByRole("button", { exact: true, name: "Rich reply layout fixture" }).click();
      await page.locator(".task-session-route--agent").waitFor();
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      expect(await page.getByRole("heading", { name: "Creation plan" }).count()).toBe(1);
      expect(await page.locator(".assistant-markdown [data-text-interaction-source] ol > li").count()).toBe(2);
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
          conversationFont: getComputedStyle(reply).getPropertyValue("--onepix-chat-font-size").trim(),
          replyFont: getComputedStyle(reply).fontSize,
          headingFont: Number.parseFloat(getComputedStyle(reply.querySelector("h2")!).fontSize),
        };
      });
      expect(geometry.documentOverflows).toBe(false);
      expect(geometry.replyOverflows).toBe(false);
      expect(geometry.preScrolls).toBe(true);
      expect(geometry.tableScrolls).toBe(true);
      expect(geometry.tableEndReachable).toBe(true);
      expect(geometry.bodyFont).toBe("13px");
      expect(geometry.conversationFont).toBe("14px");
      expect(geometry.replyFont).toBe(geometry.conversationFont);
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

      const initialValue = (await workspaceColumns(runtime.page)).sidebar;
      const layering = await runtime.page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>(".agent-skill-picker__popup")!;
        const separator = document.querySelector<HTMLElement>(
          '[data-side="sidebar"]',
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

      const separatorBox = await runtime.page.locator('[data-side="sidebar"]').boundingBox();
      expect(separatorBox).not.toBeNull();
      await runtime.page.mouse.move(
        separatorBox!.x + (separatorBox!.width / 2),
        100,
      );
      await runtime.page.mouse.down();
      await runtime.page.mouse.move(separatorBox!.x + 80, 100);
      await runtime.page.mouse.up();
      expect((await workspaceColumns(runtime.page)).sidebar).toBe(initialValue);
    } finally {
      await closeRuntime(runtime);
    }
  }, 20_000);

  it("opens a single task result and fullscreens each individual video through its player controls", async () => {
    let runtime: LayoutRuntime | undefined;
    try {
      runtime = await launchRuntime(1512, 800, false, undefined, false, true);
      const { page } = runtime;
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await navigateCentralSurface(runtime, "History task", 1512, 800);
      await page.locator(".history-detail").waitFor();
      await page.locator(".video-player").first().waitFor();
      await page.screenshot({path:join(tmpdir(),"onepix-history-preview.png")});
      expect(await page.locator(".history-toolbar, .history-list-pane").count()).toBe(0);
      await dragWorkspacePanel(page, "rightbar", -600);
      await expect.poll(async () => (await workspaceColumns(page)).center).toBe(400);
      for (const label of ["Frame 1 preview", "Frame 2 preview"]) {
        const video = page.getByLabel(label, { exact: true });
        const player = page.locator(".video-player").filter({ has: video });
        await video.evaluate(async (element: HTMLVideoElement) => { element.muted = true; await element.play(); });
        const original = await video.elementHandle();
        await player.getByRole("button", { name: "Full screen", exact: true }).click();
        await expect.poll(() => player.evaluate(element => document.fullscreenElement === element)).toBe(true);
        const fullGeometry = await player.evaluate(element => {
          const box = element.getBoundingClientRect();
          return { height: box.height, width: box.width, viewportHeight: innerHeight, viewportWidth: innerWidth };
        });
        expect(fullGeometry.height).toBe(fullGeometry.viewportHeight);
        expect(fullGeometry.width).toBe(fullGeometry.viewportWidth);
        await player.getByRole("button", { name: "Exit full screen", exact: true }).click();
        await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
        expect(await original?.evaluate(video => video.isConnected)).toBe(true);
        expect(await video.evaluate((element, prior) => element === prior, original)).toBe(true);
        expect(await video.evaluate((element: HTMLVideoElement) => element.readyState >= 2 && !element.paused)).toBe(true);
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
