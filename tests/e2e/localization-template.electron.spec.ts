import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";


import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { launchCleanupElectron } from "./support/configuration-cleanup-electron-evidence.js";


interface Runtime {
  readonly application: ElectronApplication;
  readonly page: Page;
  close(): Promise<void>;
}

async function launchRuntime(
  profilePath: string,
  errors: string[],
): Promise<Runtime> {
  const original = await launchCleanupElectron(profilePath);
  const application = original.application;
  try {
    const page = await application.firstWindow({ timeout: 60_000 });
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => errors.push(`page: ${error.message}`));
    await page.waitForLoadState("domcontentloaded");
    await page.getByTestId("configuration-nav").getByRole("button", {
      name: /^(?:Settings|设置)$/u,
    }).click();
    await expect(page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
      try {
        await window.onePix.health.get();
        return true;
      } catch {
        return false;
      }
    })).toBe(true);
    return { application, page, close: original.close };
  } catch (error) {
    await original.close();
    throw error;
  }
}

async function selectPreference(
  page: Page,
  _index: 0 | 1 | 2,
  preference: "en-US" | "system" | "zh-CN",
  locale: "en-US" | "zh-CN",
): Promise<void> {
  await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption(preference);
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
  test.setTimeout(420_000);
  const profilePath = testInfo.outputPath(`localization-template-${randomUUID()}`);
  const errors: string[] = [];

  let runtime: Runtime | undefined;
  try {
    runtime = await launchRuntime(profilePath, errors);
    await selectPreference(runtime.page, 1, "en-US", "en-US");
    await expect(runtime.page.getByRole("main", { name: "onePix workbench" }))
      .toBeVisible();
    await runtime.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    await expectPersisted(runtime.page, "en-US", "en-US");
    await selectPreference(runtime.page, 2, "zh-CN", "zh-CN");
    await runtime.page.locator(".new-task-button").click();
    await runtime.page.getByRole("switch", { exact: true, name: "手动参数" }).click();
    await runtime.page.getByTestId("configuration-nav").getByRole("button", { exact: true, name: "资产" }).click();
    await runtime.page.getByRole("tab", { exact: true, name: "样式" }).click();
    await expect(runtime.page.getByRole("tab", { exact: true, name: "样式" })).toHaveAttribute("aria-selected", "true");
    await runtime.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    const { application, page } = runtime;
    await expectPersisted(page, "zh-CN", "zh-CN");
    await page.locator(".new-task-button").click();
    await page.getByRole("switch", { exact: true, name: "手动参数" }).click();
    await page.getByTestId("configuration-nav").getByRole("button", { exact: true, name: "资产" }).click();
    await page.getByRole("tab", { exact: true, name: "样式" }).click();
    const assetType = page.getByLabel("资产类型", { exact: true });
    await expect(assetType).toHaveValue("all");
    await assetType.selectOption("preset");
    await expect(assetType).toHaveValue("preset");
    const template = await page.evaluate(async () => {
      const reply = await window.onePix.taskResources.settings({ target: { kind: "workspace" }, action: { kind: "list", resource_kind: "style", query: "", lifecycle: "live", style_type: "preset" } });
      if (reply.kind !== "settings" || reply.value.kind !== "list") throw Error("Current Style catalog unavailable");
      const selected = reply.value.page.items.find(item => item.system_protected);
      if (!selected || selected.ref.kind !== "style" || selected.style_type !== "preset") throw Error("Protected current preset unavailable");
      return { name: selected.name, ref: { ...selected.ref, kind: "style" as const }, status: selected.status, state_revision: selected.state_revision };
    });
    await page.locator(".render-style-name").filter({ hasText: template.name }).first().click();
    if (await page.getByRole("button", { name: "打开资产", exact: true }).isVisible()) await page.getByRole("button", { name: "打开资产", exact: true }).click();
    await page.locator(".typed-resource-editor").getByRole("button", { name: "本地渲染预览", exact: true }).click();
    await expect.poll(() => page.evaluate(async before => {
      const ref = before.ref;
      const reply = await window.onePix.taskResources.settings({ target: { kind: "workspace" }, action: { kind: "get", identity: { kind: "style", id: ref.id, scope: ref.scope } } });
      if (reply.kind !== "settings" || reply.value.kind !== "get" || !reply.value.descriptor) return false;
      const current = reply.value.descriptor;
      return current.ref.digest === before.ref.digest && current.state_revision === before.state_revision && JSON.stringify(current.status) === JSON.stringify(before.status);
    }, template), { timeout: 90_000 }).toBe(true);
    const preview = page.getByTestId("style-preview-media").locator("video");
    // The rendered MP4 is followed by thumbnail generation and verification of both media receipts.
    await expect(preview).toBeVisible({ timeout: 120_000 });
    const decoded = await preview.evaluate(async video => {
      if (!(video instanceof HTMLVideoElement)) throw Error("Actual Style preview is not a video element");
      video.muted = true;
      await video.play();
      if (video.readyState < 2) await new Promise<void>((done, fail) => { video.addEventListener("loadeddata", () => done(), { once: true }); video.addEventListener("error", () => fail(Error("Current Kernel preview cannot decode")), { once: true }); });
      video.pause();
      const image = new Image();
      await new Promise<void>((done, fail) => { image.onload = () => done(); image.onerror = () => fail(Error("Current Kernel thumbnail cannot decode")); image.src = video.poster; });
      return { width: video.videoWidth, height: video.videoHeight, thumbnail_width: image.naturalWidth, duration: video.duration };
    });
    expect(decoded.width).toBeGreaterThan(0);
    expect(decoded.height).toBeGreaterThan(0);
    expect(decoded.thumbnail_width).toBeGreaterThan(0);
    expect(decoded.duration).toBeGreaterThan(0);
    await writeFile(testInfo.outputPath("current-style-preview.json"), JSON.stringify({ template, decoded }, null, 2) + "\n");
    await page.screenshot({ path: testInfo.outputPath("current-style-preview.png") });
    await page.locator(".typed-resource-editor").getByRole("button", { exact: true, name: "用于任务" }).click();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe("#tasks");
    const addedContext = page.getByRole("group", { exact: true, name: "已添加的内容" });
    await expect(addedContext.getByText(template.name, { exact: true })).toBeVisible();

    await page.getByRole("switch", { exact: true, name: "手动参数" }).click();
    await page.getByRole("button", { exact: true, name: "批量" }).click();
    await expect(page.getByRole("textbox", { name: "主题列表" })).toBeVisible();
    expect(await application.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    )).toBe(1);

    const expectedSystemLocale = await systemLocale(page);
    await page.getByTestId("configuration-nav").getByRole("button", {
      name: "设置",
    }).click();
    await expect(page.getByRole("heading", { exact: true, name: "模型服务商" }))
      .toBeVisible();
    await selectPreference(page, 0, "system", expectedSystemLocale);
    await runtime.close();
    runtime = undefined;

    runtime = await launchRuntime(profilePath, errors);
    await expectPersisted(runtime.page, "system", expectedSystemLocale);
    expect(await runtime.application.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    )).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await runtime?.close();
  }
});
