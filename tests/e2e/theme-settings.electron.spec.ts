import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import react from "@vitejs/plugin-react";
import { createServer, type ViteDevServer } from "vite";

const require = createRequire(import.meta.url);
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const fixtureMain = join(
  desktopRoot,
  "test",
  "fixtures",
  "renderer-layout-electron-main.cjs",
);
const electronExecutable = require("electron") as string;

let server: ViteDevServer | undefined;
let origin = "";

test.beforeAll(async () => {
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
    throw new Error("Theme fixture server has no TCP address");
  }
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function launchFixture(
  profile: string,
  width = 1280,
  height = 800,
): Promise<ElectronApplication> {
  return _electron.launch({
    args: [fixtureMain, origin, profile, String(width), String(height)],
    chromiumSandbox: true,
    cwd: desktopRoot,
    executablePath: electronExecutable,
    timeout: 20_000,
  });
}

async function openSettings(page: Page): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    exact: true,
    name: /^(?:Settings|设置)$/u,
  }).click();
  await expect(page.getByRole("group", { name: "界面主题" })).toBeVisible();
}

test("follows OS theme, keeps fixed themes fixed, and restores the preference after restart", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-theme-settings-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await openSettings(page);
    const themes = page.getByRole("group", { name: "界面主题" });
    await expect(themes.getByRole("button", { name: "跟随系统" }))
      .toHaveAttribute("aria-pressed", "true");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await themes.getByRole("button", { name: "浅色" }).click();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await themes.getByRole("button", { name: "深色" }).click();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await application.close();
    application = await launchFixture(profile);
    const restarted = await application.firstWindow({ timeout: 20_000 });
    await expect(restarted.locator("html")).toHaveAttribute("data-theme", "dark");
    await openSettings(restarted);
    await expect(restarted.getByRole("group", { name: "界面主题" })
      .getByRole("button", { name: "深色" })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("restores and clamps panel widths without clobbering simultaneous language and theme writes", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-theme-widths-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    const sidebar = page.getByRole("separator", { name: "Resize project sidebar" });
    const context = page.getByRole("separator", { name: "Resize context panel" });
    await sidebar.focus();
    await sidebar.press("Shift+ArrowRight");
    await context.focus();
    await context.press("Shift+ArrowLeft");
    await expect(sidebar).toHaveAttribute("aria-valuenow", "252");
    await expect(context).toHaveAttribute("aria-valuenow", "292");

    await openSettings(page);
    await page.evaluate(() => {
      const button = (label: string): HTMLButtonElement => {
        const candidate = [...document.querySelectorAll("button")].find((item) =>
          item.textContent?.trim() === label
        );
        if (!(candidate instanceof HTMLButtonElement)) throw new Error("Settings button missing");
        return candidate;
      };
      button("浅色").click();
      button("Simplified Chinese").click();
    });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");

    await application.close();
    application = await launchFixture(profile);
    const restarted = await application.firstWindow({ timeout: 20_000 });
    await expect(restarted.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(restarted.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(restarted.getByRole("separator", { name: "调整项目侧栏宽度" }))
      .toHaveAttribute("aria-valuenow", "252");
    await expect(restarted.getByRole("separator", { name: "调整上下文面板宽度" }))
      .toHaveAttribute("aria-valuenow", "292");

    await application.close();
    application = await launchFixture(profile, 1_100, 800);
    const clamped = await application.firstWindow({ timeout: 20_000 });
    const clampedSidebar = clamped.getByRole("separator", { name: "调整项目侧栏宽度" });
    const clampedContext = clamped.getByRole("separator", { name: "调整上下文面板宽度" });
    await expect(clampedSidebar).toHaveAttribute("aria-valuenow", "238");
    await expect(clampedContext).toHaveAttribute("aria-valuenow", "220");
    expect(await clamped.evaluate(async () => ({
      language: document.documentElement.lang,
      ordinary: (await window.onePix.settings.get()).fixture_ordinary,
      theme: document.documentElement.dataset.theme,
    }))).toEqual({ language: "zh-CN", ordinary: true, theme: "light" });
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

async function expectPinnedNavigation(page: Page, compact: boolean): Promise<void> {
  if (compact) {
    await page.getByRole("button", { exact: true, name: "Open projects" }).click();
    await expect(page.getByRole("dialog", { name: "Project navigation" })).toBeVisible();
  }
  const scope = compact
    ? page.getByRole("dialog", { name: "Project navigation" })
    : page.getByRole("navigation", { name: "Project navigation" });
  const scroll = scope.getByTestId("project-scroll-region");
  const configuration = scope.getByTestId("configuration-nav");
  await expect(scope.getByRole("button", { exact: true, name: "Fixture project 040" }))
    .toBeAttached();
  const before = await configuration.boundingBox();
  if (before === null) throw new Error("Configuration navigation is not measurable");
  expect(await scroll.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const after = await configuration.boundingBox();
  if (after === null) throw new Error("Configuration navigation disappeared after scrolling");
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);
  const labels = await configuration.getByRole("button").allTextContents();
  expect(labels.map((label) => label.trim())).toEqual([
    "Memory",
    "Knowledge",
    "Skill library",
    "Settings",
  ]);
  const scopeBox = await scope.boundingBox();
  if (scopeBox === null) throw new Error("Project navigation is not measurable");
  expect(after.y + after.height).toBeLessThanOrEqual(scopeBox.y + scopeBox.height + 1);
}

test("keeps configuration navigation pinned below long project lists at every layout", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-theme-long-projects-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchFixture(profile);
    let page = await application.firstWindow({ timeout: 20_000 });
    await page.evaluate(() => localStorage.setItem("onepix.fixture.long-projects", "1"));
    await application.close();
    application = await launchFixture(profile);
    page = await application.firstWindow({ timeout: 20_000 });
    await expect(page.locator("main")).toHaveAttribute("data-layout", "wide");
    await expectPinnedNavigation(page, false);

    await application.close();
    application = await launchFixture(profile, 900, 800);
    page = await application.firstWindow({ timeout: 20_000 });
    await expect(page.locator("main")).toHaveAttribute("data-layout", "medium");
    await expectPinnedNavigation(page, false);

    await application.close();
    application = await launchFixture(profile, 390, 844);
    page = await application.firstWindow({ timeout: 20_000 });
    await expect(page.locator("main")).toHaveAttribute("data-layout", "compact");
    await expectPinnedNavigation(page, true);
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth === document.documentElement.clientWidth
    )).toBe(true);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});
