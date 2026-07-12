import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Browser } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(testDirectory, "..");
const longPath = `/canonical/${"unbroken-path-segment-".repeat(24)}clip.mov`;
const longUrl = `https://${"long-host-segment".repeat(20)}.onepix.invalid`;
const longAction = `Rendering ${"long-status-".repeat(30)}frames`;
const viewports = [
  { height: 844, layout: "compact", width: 320 },
  { height: 844, layout: "compact", width: 390 },
  { height: 900, layout: "wide", width: 1280 },
  { height: 1200, layout: "wide", width: 3840 },
] as const;

let browser: Browser;
let origin: string;
let server: ViteDevServer;

function chromiumExecutable(): string {
  const configured = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const candidates = [
    configured,
    chromium.executablePath(),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const executable = candidates.find((candidate): candidate is string =>
    candidate !== undefined && existsSync(candidate));
  if (executable === undefined) {
    throw new Error(
      "A Playwright Chromium, Chrome, Edge, or PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH is required",
    );
  }
  return executable;
}

beforeAll(async () => {
  server = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string") {
    throw new Error("Renderer layout server has no TCP address");
  }
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ executablePath: chromiumExecutable(), headless: true });
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
}, 30_000);

describe("onePix renderer browser layout", () => {
  it.each(viewports)(
    "renders nonblank contained geometry at $width px",
    async ({ height, layout, width }) => {
      const page = await browser.newPage({ viewport: { height, width } });
      try {
        await page.addInitScript(
          ({ filePath, providerUrl }) => {
            let listener: ((event: { action: string; event_type: string; progress: number }) => void) | undefined;
            Object.defineProperty(window, "onePix", {
              configurable: true,
              value: {
                dialog: { selectFiles: async () => [filePath] },
                health: { get: async () => ({}) },
                settings: {
                  get: async () => ({ provider_url: providerUrl }),
                  update: async (settings: Record<string, unknown>) => settings,
                },
                task: {
                  cancel: async (taskId: string) => ({ task_id: taskId }),
                  resume: async (taskId: string) => ({ task_id: taskId }),
                  start: async () => ({ task_id: "layout_task" }),
                  subscribe: (
                    _taskId: string,
                    next: (event: { action: string; event_type: string; progress: number }) => void,
                  ) => {
                    listener = next;
                    return () => {
                      listener = undefined;
                    };
                  },
                },
              },
            });
            Object.defineProperty(window, "emitLayoutTask", {
              configurable: true,
              value: (event: { action: string; event_type: string; progress: number }) => listener?.(event),
            });
          },
          { filePath: longPath, providerUrl: longUrl },
        );
        await page.goto(`${origin}/test/fixtures/renderer-layout.html`, {
          waitUntil: "domcontentloaded",
        });
        await page.getByText("Utility ready").waitFor();
        await page.getByRole("button", { name: "Select files" }).click();
        await page.getByText(longPath).waitFor();
        await page.getByRole("button", { name: "Start task" }).click();
        await page.getByRole("heading", { name: "Task started" }).waitFor();
        await page.evaluate((action) => {
          const emit = Reflect.get(window, "emitLayoutTask") as
            | ((event: { action: string; event_type: string; progress: number }) => void)
            | undefined;
          emit?.({ action, event_type: "progress", progress: 0.42 });
        }, longAction);
        await page.getByText(longAction, { exact: true }).waitFor();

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
          const overlaps = (first: Box | undefined, second: Box | undefined): boolean =>
            first !== undefined &&
            second !== undefined &&
            Math.min(first.right, second.right) - Math.max(first.left, second.left) > 0.5 &&
            Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 0.5;
          const main = document.querySelector("main");
          const headerContent = document.querySelector(".header-content");
          const bandContents = [...document.querySelectorAll<HTMLElement>(".band-content")];
          const required = [
            main,
            headerContent,
            document.querySelector(".file-control"),
            document.querySelector(".task-card"),
            document.querySelector(".settings-grid"),
            document.querySelector(".task-progress"),
            ...document.querySelectorAll("button, input"),
          ];
          const zeroGeometry = required
            .map((element) => ({ box: box(element), name: element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? "missing" }))
            .filter(({ box: value }) => value === undefined || value.width <= 0 || value.height <= 0)
            .map(({ name }) => name);
          const clipped = [main, headerContent, ...bandContents]
            .filter((element): element is HTMLElement => element instanceof HTMLElement)
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map((element) => element.className || element.tagName);
          const outOfViewport = bandContents
            .map((element) => ({ box: box(element), name: element.className }))
            .filter(({ box: value }) => value === undefined || value.left < -0.5 || value.right > viewportWidth + 0.5)
            .map(({ name }) => name);
          const taskItems = [...document.querySelectorAll(".task-grid > *")];
          const settingItems = [...document.querySelectorAll(".settings-grid > *")];
          const taskHeaderItems = [...document.querySelectorAll(".task-card-header > *")];
          const overlapNames = [
            [document.querySelector(".brand"), document.querySelector(".app-nav"), "brand/navigation"],
            [taskItems[0] ?? null, taskItems[1] ?? null, "task columns"],
            [settingItems[0] ?? null, settingItems[1] ?? null, "setting fields"],
            [taskHeaderItems[0] ?? null, taskHeaderItems[1] ?? null, "task status/control"],
          ]
            .filter(([first, second]) => overlaps(box(first as Element | null), box(second as Element | null)))
            .map(([, , name]) => name as string);
          const mainBox = box(main);
          const expectedContentWidth = Math.min(
            (mainBox?.width ?? 0) - (viewportWidth < 640 ? 32 : 40),
            1160,
          );
          const headerBox = box(headerContent);
          return {
            bodyWidth: document.body.clientWidth,
            bodyText: document.body.innerText,
            clipped,
            contentWidth: headerBox?.width ?? 0,
            documentWidth: document.documentElement.clientWidth,
            expectedContentWidth,
            layout: main?.getAttribute("data-layout"),
            main: mainBox,
            outOfViewport,
            overlapNames,
            zeroGeometry,
            widthMatchesViewport: document.documentElement.scrollWidth <= viewportWidth,
            expectedLayout,
          };
        }, { expectedLayout: layout, viewportWidth: width });

        expect(geometry.layout).toBe(layout);
        expect(geometry.expectedLayout).toBe(layout);
        expect(geometry.documentWidth).toBe(width);
        expect(geometry.bodyWidth).toBeGreaterThan(0);
        expect(geometry.main?.width).toBe(geometry.bodyWidth);
        expect(geometry.main?.width).toBeLessThanOrEqual(width);
        expect(geometry.main?.height).toBeGreaterThan(400);
        expect(geometry.contentWidth).toBeCloseTo(geometry.expectedContentWidth, 0);
        expect(geometry.widthMatchesViewport).toBe(true);
        expect(geometry.zeroGeometry).toEqual([]);
        expect(geometry.clipped).toEqual([]);
        expect(geometry.outOfViewport).toEqual([]);
        expect(geometry.overlapNames).toEqual([]);
        expect(geometry.bodyText).toContain("onePix / 一素");
        expect(geometry.bodyText).toContain("Utility ready");
        expect(geometry.bodyText).toContain(longPath);
        expect(geometry.bodyText).toContain(longAction);
        expect(geometry.bodyText).toContain("Connection");
        const screenshot = await page.locator("main").screenshot();
        expect(screenshot.byteLength).toBeGreaterThan(5_000);
      } finally {
        await page.close();
      }
    },
    30_000,
  );
});
