import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { onePixElectronArgs } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Runtime {
  readonly application: ElectronApplication;
  readonly page: Page;
}

async function launchRuntime(
  profilePath: string,
  errors: string[],
): Promise<Runtime> {
  const application = await _electron.launch({
    args: onePixElectronArgs(profilePath, [
      "--force-color-profile=srgb",
    ]),
    chromiumSandbox: true,
    cwd: repositoryRoot,
    executablePath: electronExecutable,
    env: {
      ...process.env,
      ONEPIX_E2E_TEST_MODE: "1",
    },
    timeout: 20_000,
  });
  try {
    const page = await application.firstWindow({ timeout: 20_000 });
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
    await page.waitForLoadState("domcontentloaded");
    await page.getByTestId("configuration-nav").getByRole("button", {
      name: /^(?:Settings|设置)$/u,
    }).click();
    await expect(page.locator(".language-preference__control")).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
      try {
        await window.onePix.health.get();
        return true;
      } catch {
        return false;
      }
    })).toBe(true);
    return { application, page };
  } catch (error) {
    await application.close().catch(() => undefined);
    throw error;
  }
}

async function selectPreference(
  page: Page,
  _index: 0 | 1 | 2,
  preference: "en-US" | "system" | "zh-CN",
  locale: "en-US" | "zh-CN",
): Promise<void> {
  await page.locator(".language-preference__control").selectOption(preference);
  await expect.poll(() => page.evaluate(async () =>
    (await window.onePix.settings.get()).ui_language
  )).toBe(preference);
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe(locale);
}

async function expectPersisted(
  page: Page,
  preference: "en-US" | "system" | "zh-CN",
  locale: "en-US" | "zh-CN",
): Promise<void> {
  await expect.poll(() => page.evaluate(async () =>
    (await window.onePix.settings.get()).ui_language
  )).toBe(preference);
  await expect.poll(() => page.evaluate(() => document.documentElement.lang))
    .toBe(locale);
}

async function systemLocale(page: Page): Promise<"en-US" | "zh-CN"> {
  return page.evaluate(() => navigator.languages.some((language) =>
    /^zh(?:-|$)/iu.test(language.trim().replaceAll("_", "-"))
  ) ? "zh-CN" : "en-US");
}

test("persists bilingual preferences and hands an exact render style to Quick Create", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const profilePath = testInfo.outputPath("localization-template-profile");
  const errors: string[] = [];
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });

  let runtime: Runtime | undefined;
  try {
    runtime = await launchRuntime(profilePath, errors);
    await selectPreference(runtime.page, 1, "en-US", "en-US");
    await expect(runtime.page.getByRole("main", { name: "onePix workbench" }))
      .toBeVisible();
    await runtime.application.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    await expectPersisted(runtime.page, "en-US", "en-US");
    await selectPreference(runtime.page, 2, "zh-CN", "zh-CN");
    await runtime.page.locator(".new-task-button").click();
    await runtime.page.getByRole("switch", { exact: true, name: "手动参数" }).click();
    await runtime.page.getByRole("button", { exact: true, name: "渲染样式" }).click();
    await expect(runtime.page.getByRole("heading", { exact: true, name: "渲染样式" }))
      .toBeVisible();
    await runtime.application.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    const { application, page } = runtime;
    await expectPersisted(page, "zh-CN", "zh-CN");
    await page.locator(".new-task-button").click();
    await page.getByRole("switch", { exact: true, name: "手动参数" }).click();
    await page.getByRole("button", { exact: true, name: "渲染样式" }).click();
    const template = await page.evaluate(async () => {
      const selected = (await window.onePix.renderStyles.list()).builtins
        .filter((candidate) => !candidate.hidden)
        .sort((left, right) => left.displayName < right.displayName ? -1 : 1)[0];
      if (selected === undefined) throw new Error("Visible template is missing");
      return {
        digest: selected.digest,
        displayName: selected.displayName,
        id: selected.id,
        version: selected.version,
      };
    });
    await expect(page.getByRole("button", { name: `选择${template.displayName}` }))
      .toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".preview-stage img")).toBeVisible();
    await page.getByRole("button", {
      exact: true,
      name: `使用${template.displayName}`,
    }).click();
    await expect.poll(() => page.evaluate(() => window.location.hash))
      .toBe("#tasks");
    await expect(page.getByRole("button", { exact: true, name: "文案" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("combobox", { exact: true, name: "渲染样式" })).toHaveValue(
      JSON.stringify([template.id, template.version, template.digest]),
    );

    await page.getByRole("button", { exact: true, name: "批量" }).click();
    await expect(page.getByRole("textbox", { name: "主题列表" })).toBeVisible();
    expect(await application.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    )).toBe(1);

    const expectedSystemLocale = await systemLocale(page);
    await page.getByTestId("configuration-nav").getByRole("button", {
      name: "设置",
    }).click();
    await expect(page.getByRole("heading", { exact: true, name: "服务商" }))
      .toBeVisible();
    await selectPreference(page, 0, "system", expectedSystemLocale);
    await application.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    await expectPersisted(runtime.page, "system", expectedSystemLocale);
    expect(await runtime.application.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    )).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await runtime?.application.close().catch(() => undefined);
  }
});
