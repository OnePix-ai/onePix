import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { PNG } from "pngjs";
import { createServer, type ViteDevServer } from "vite";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const electronMain = join(
  desktopRoot,
  "test",
  "fixtures",
  "renderer-layout-electron-main.cjs",
);
const longProviderModelId = `model_${"x".repeat(120)}`;
const secret = "provider-e2e-secret";

let origin: string;
let server: ViteDevServer | undefined;

test.beforeAll(async () => {
  const candidate = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await candidate.listen();
  const address = candidate.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string") {
    await candidate.close();
    throw new Error("Provider settings E2E server has no TCP address");
  }
  origin = `http://127.0.0.1:${address.port}`;
  server = candidate;
});

test.afterAll(async () => {
  await server?.close();
});

async function launch(
  profilePath: string,
  width: number,
  height: number,
): Promise<{ app: ElectronApplication; page: Page }> {
  await mkdir(profilePath, { recursive: true });
  const app = await _electron.launch({
    args: [electronMain, origin, profilePath, String(width), String(height)],
    chromiumSandbox: true,
    cwd: desktopRoot,
    executablePath: electronExecutable,
    timeout: 20_000,
  });
  const page = await app.firstWindow({ timeout: 20_000 });
  await page.waitForLoadState("domcontentloaded");
  return { app, page };
}

async function assertProviderLayout(
  page: Page,
  minimumControlHeight: number,
): Promise<void> {
  expect(await page.locator("[data-provider-settings]").count()).toBe(1);
  expect(await page.locator("[role=dialog]").count()).toBe(0);
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth
    ),
  ).toBe(true);
  const geometry = await page.evaluate(() => {
    const row = document.querySelector("[data-provider-row]")?.getBoundingClientRect();
    const actions = document
      .querySelector("[data-provider-actions]")
      ?.getBoundingClientRect();
    const buttons = [
      ...document.querySelectorAll<HTMLElement>("[data-provider-actions] button"),
    ].map((button) => button.getBoundingClientRect());
    const overlap = buttons.length === 2 &&
      Math.min(buttons[0]!.right, buttons[1]!.right) -
        Math.max(buttons[0]!.left, buttons[1]!.left) > 0.5 &&
      Math.min(buttons[0]!.bottom, buttons[1]!.bottom) -
        Math.max(buttons[0]!.top, buttons[1]!.top) > 0.5;
    const modelControl = document.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >('[name="model_id"]');
    const measuredControls = [
      ...document.querySelectorAll<HTMLElement>(
        ".provider-row__trigger, .provider-actions button, " +
          ".provider-editor .field-label > input, " +
          ".provider-editor .secret-field",
      ),
    ];
    return {
      actionsInsideRow:
        row !== undefined &&
        actions !== undefined &&
        actions.left >= row.left &&
        actions.right <= row.right,
      buttonsOverlap: overlap,
      controlsOutside: [
        ...document.querySelectorAll<HTMLElement>(
          "[data-provider-editor] button, [data-provider-editor] input",
        ),
      ].filter((control) => {
        const box = control.getBoundingClientRect();
        return box.left < -0.5 ||
          box.right > document.documentElement.clientWidth + 0.5;
      }).length,
      controlHeights: measuredControls.map((control) => ({
        height: control.getBoundingClientRect().height,
        name: control.getAttribute("name") ?? control.textContent?.trim() ?? "",
      })),
      minimumControlHeight: Math.min(...measuredControls.map(
        (control) => control.getBoundingClientRect().height,
      )),
      modelControl: modelControl === null
        ? undefined
        : {
            clientHeight: modelControl.clientHeight,
            clientWidth: modelControl.clientWidth,
            scrollHeight: modelControl.scrollHeight,
            scrollWidth: modelControl.scrollWidth,
            tagName: modelControl.tagName,
            value: modelControl.value,
          },
    };
  });
  expect(geometry).toMatchObject({
    actionsInsideRow: true,
    buttonsOverlap: false,
    controlsOutside: 0,
  });
  expect(
    geometry.minimumControlHeight,
    JSON.stringify(geometry.controlHeights),
  ).toBeGreaterThanOrEqual(minimumControlHeight);
  expect(geometry.modelControl?.tagName).toBe("TEXTAREA");
  expect(geometry.modelControl?.value).toBe(longProviderModelId);
  expect(geometry.modelControl?.scrollWidth).toBeLessThanOrEqual(
    (geometry.modelControl?.clientWidth ?? 0) + 1,
  );
  expect(geometry.modelControl?.scrollHeight).toBeLessThanOrEqual(
    (geometry.modelControl?.clientHeight ?? 0) + 1,
  );
}

async function expectScreenshot(
  path: string,
  width: number,
  minimumHeight: number,
): Promise<void> {
  const png = PNG.sync.read(await readFile(path));
  expect(png.width).toBe(width);
  expect(png.height).toBeGreaterThanOrEqual(minimumHeight);
  const colors = new Set<string>();
  for (let offset = 0; offset < png.data.length; offset += 4) {
    colors.add(
      `${String(png.data[offset])}:${String(png.data[offset + 1])}:` +
        String(png.data[offset + 2]),
    );
  }
  expect(colors.size).toBeGreaterThan(32);
}

async function rendererSecrecySnapshot(page: Page): Promise<string> {
  return page.evaluate(() => {
    const form = document.querySelector<HTMLFormElement>(
      "[data-provider-editor]",
    );
    return JSON.stringify({
      alerts: [...document.querySelectorAll("[role=alert]")]
        .map((element) => element.textContent),
      form: form === null ? [] : [...new FormData(form).entries()],
      html: document.documentElement.outerHTML,
      statuses: [...document.querySelectorAll("[role=status]")]
        .map((element) => element.textContent),
      text: document.body.innerText,
    });
  });
}

async function providerDiagnostics(
  application: ElectronApplication,
): Promise<{
  credentialWrites: number;
  profile: unknown;
  providerTests: number;
  providerUpserts: number;
}> {
  return application.evaluate(({ app: electronApp }) => {
    const hook = (
      electronApp as typeof electronApp & Record<symbol, unknown>
    )[Symbol.for("onepix.test.provider-fixture.v1")];
    if (
      hook === null ||
      typeof hook !== "object" ||
      !("snapshot" in hook) ||
      typeof hook.snapshot !== "function"
    ) {
      throw new Error("Provider fixture diagnostics are unavailable");
    }
    return hook.snapshot();
  });
}

test("saves and tests one provider without exposing its secret", async ({}, testInfo) => {
  let app: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("provider-profile");
  try {
    const runtime = await launch(profilePath, 1280, 800);
    app = runtime.app;
    const { page } = runtime;
    await expect(page.getByText("Utility ready")).toBeVisible();
    const row = page.getByRole("button", { name: "OpenAI-compatible Text" });
    await row.click();
    await assertProviderLayout(page, 38);

    await page.getByLabel("Model ID").fill(longProviderModelId);
    await page.getByLabel("API key").fill(secret);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
    await expect(page.getByLabel("API key")).toHaveValue("");
    await page.getByRole("button", { name: "Test Connection" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );

    const rendererVisible = await rendererSecrecySnapshot(page);
    expect(rendererVisible).not.toContain(secret);
    const mainDiagnostics = await providerDiagnostics(app);
    expect(JSON.stringify(mainDiagnostics)).not.toContain(secret);
    expect(mainDiagnostics).toMatchObject({
      credentialWrites: 1,
      providerTests: 1,
      providerUpserts: 1,
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "OpenAI-compatible Text" }).click();
    await expect(page.getByLabel("Model ID")).toHaveValue(longProviderModelId);
    await expect(page.getByLabel("API key")).toHaveValue("");
    await expect(page.getByRole("button", { name: "Test Connection" })).toBeEnabled();
    await page.getByRole("button", { name: "Test Connection" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );
    await expect(page.getByLabel("API key")).toHaveValue("");
    const reloadedRendererVisible = await rendererSecrecySnapshot(page);
    expect(reloadedRendererVisible).not.toContain(secret);
    const reloadedDiagnostics = await providerDiagnostics(app);
    expect(JSON.stringify(reloadedDiagnostics)).not.toContain(secret);
    expect(reloadedDiagnostics).toMatchObject({
      credentialWrites: 1,
      providerTests: 2,
      providerUpserts: 1,
    });

    const desktopScreenshot = testInfo.outputPath("provider-settings-1280x800.png");
    await page.screenshot({ fullPage: true, path: desktopScreenshot, scale: "css" });
    await expectScreenshot(desktopScreenshot, 1280, 800);
    await page.setViewportSize({ height: 844, width: 390 });
    await assertProviderLayout(page, 44);
    const mobileScreenshot = testInfo.outputPath("provider-settings-390x844.png");
    await page.screenshot({ fullPage: true, path: mobileScreenshot, scale: "css" });
    await expectScreenshot(mobileScreenshot, 390, 844);
  } finally {
    await app?.close().catch(() => undefined);
  }
});
