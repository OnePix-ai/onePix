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
const updatedProviderModelId = `${longProviderModelId.slice(0, -1)}y`;
const secret = "provider-e2e-secret";
const klingAccessKey = "kling-e2e-access";
const klingSecretKey = "kling-e2e-secret";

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
  actionCount: number,
): Promise<void> {
  expect(await page.locator("[data-provider-settings]").count()).toBe(1);
  expect(await page.locator("[data-provider-editor]").count()).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Model ID")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth
    ),
  ).toBe(true);
  const geometry = await page.evaluate(() => {
    const editor = document.querySelector("[data-provider-editor]");
    const row = editor?.closest("[data-provider-row]")?.getBoundingClientRect();
    const actions = editor?.querySelector("[data-provider-actions]")
      ?.getBoundingClientRect();
    const buttons = [
      ...editor?.querySelectorAll<HTMLElement>("[data-provider-actions] button") ?? [],
    ].map((button) => button.getBoundingClientRect());
    const overlap = buttons.some((first, index) =>
      buttons.slice(index + 1).some((second) =>
        Math.min(first.right, second.right) -
            Math.max(first.left, second.left) > 0.5 &&
          Math.min(first.bottom, second.bottom) -
            Math.max(first.top, second.top) > 0.5
      )
    );
    const measuredControls = [
      ...document.querySelectorAll<HTMLElement>(
        ".provider-row__trigger, .provider-actions button, " +
          ".provider-checkbox, " +
          ".provider-editor .field-label > input, " +
          ".provider-editor .field-label > select, " +
          ".provider-editor .field-label > textarea, " +
          ".provider-editor textarea.provider-model-control, " +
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
      actionCount: buttons.length,
      controlsOutside: [
        ...document.querySelectorAll<HTMLElement>(
          "[data-provider-editor] button, [data-provider-editor] input, " +
            "[data-provider-editor] select, [data-provider-editor] textarea",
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
    };
  });
  expect(geometry).toMatchObject({
    actionCount,
    actionsInsideRow: true,
    buttonsOverlap: false,
    controlsOutside: 0,
  });
  expect(
    geometry.minimumControlHeight,
    JSON.stringify(geometry.controlHeights),
  ).toBeGreaterThanOrEqual(minimumControlHeight);
}

async function expectScreenshot(
  path: string,
  width: number,
  height: number,
): Promise<void> {
  const png = PNG.sync.read(await readFile(path));
  expect(png.width).toBe(width);
  expect(png.height).toBe(height);
  const colors = new Set<string>();
  for (let offset = 0; offset < png.data.length; offset += 4) {
    colors.add(
      `${String(png.data[offset])}:${String(png.data[offset + 1])}:` +
        String(png.data[offset + 2]),
    );
  }
  expect(colors.size).toBeGreaterThan(32);
}

async function addProviderModel(page: Page, modelId: string): Promise<void> {
  const models = page.getByRole("group", { name: "Models" });
  await expect(models.getByText("No models configured.")).toBeVisible();
  await models.getByRole("button", { name: "Add model" }).click();
  await models.getByRole("textbox", { name: "Model ID", exact: true }).fill(modelId);
  await page.getByRole("button", { name: "Save Provider" }).click();
  await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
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
  profileIdentities: readonly {
    readonly model_id: string | null;
    readonly profile_id: string;
    readonly provider_id: string;
  }[];
  providerCreates: number;
  providerDefaultSets: number;
  providerRemoves: number;
  providerTests: number;
  providerUpdates: number;
  workflowRefreshes: number;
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

test("keeps the provider disclosure beside a wrapped long name in narrow settings", async ({}, testInfo) => {
  const { app, page } = await launch(testInfo.outputPath("provider-wrap"), 1190, 780);
  try {
    await page.getByTestId("configuration-nav").getByRole("button", { name: "Settings", exact: true }).click();
    const trigger = page.locator(".provider-row__trigger").filter({ hasText: "extended-provider-label-" });
    await expect(trigger).toBeVisible();
    for (const width of [1190, 390]) {
      await page.setViewportSize({width, height: 780});
      await expect.poll(async () => trigger.evaluate(button => {
        const title = button.querySelector("strong")!.getBoundingClientRect();
        const name = button.querySelector("small")!.getBoundingClientRect();
        const arrow = button.querySelector("svg")!.getBoundingClientRect();
        return {
          besideTitle: arrow.left >= title.right && arrow.top < title.bottom && arrow.bottom > title.top,
          nameFits: name.right <= arrow.left && button.scrollWidth <= button.clientWidth,
        };
      }), {timeout: 2000, message: `Provider disclosure at ${width}px`}).toEqual({
        besideTitle: true, nameFits: true,
      });
    }
  } finally {
    await app.close();
  }
});

test("keeps all provider kinds in one safe inline settings flow", async ({}, testInfo) => {
  let app: ElectronApplication | undefined;
  const profilePath = testInfo.outputPath("provider-profile");
  try {
    const runtime = await launch(profilePath, 1280, 800);
    app = runtime.app;
    const { page } = runtime;
    await page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    await expect(page.locator("[data-provider-settings]")).toBeVisible();
    await expect(page.getByText("Utility ready")).toBeVisible();
    const initialDiagnostics = await providerDiagnostics(app);
    expect(initialDiagnostics).toMatchObject({
      credentialWrites: 0,
      providerCreates: 0,
      providerDefaultSets: 0,
      providerRemoves: 0,
      providerTests: 0,
      providerUpdates: 0,
      workflowRefreshes: 0,
    });
    expect(initialDiagnostics.profileIdentities).toHaveLength(8);
    for (const identity of initialDiagnostics.profileIdentities) {
      expect(Object.keys(identity).sort()).toEqual([
        "model_id",
        "profile_id",
        "provider_id",
      ]);
    }
    await page.getByRole("button", { name: "OpenAI-compatible Text" }).click();
    await assertProviderLayout(page, 38, 5);
    await page.getByRole("button", { name: `Model settings ${longProviderModelId}` }).click();
    const modelSettings = page.getByRole("dialog", { name: "Model settings" });
    const modelId = modelSettings.getByLabel("Model ID");
    await expect(modelId).toHaveJSProperty("tagName", "TEXTAREA");
    await expect(modelId).toHaveValue(longProviderModelId);
    await modelId.fill(updatedProviderModelId);
    await modelSettings.getByRole("button", { name: "Apply" }).click();
    await expect(modelSettings).toHaveCount(0);
    await page.getByLabel("API key").fill(secret);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
    await expect(page.getByLabel("API key")).toHaveValue("");
    await page.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Configuration valid",
    );
    await page.getByRole("button", { name: "Enable OpenAI-compatible Text" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");

    const runningHubRow = page.getByRole("button", {
      name: /^RunningHub Workflows/u,
    });
    await runningHubRow.click();
    await assertProviderLayout(page, 38, 5);
    await expect(page.getByLabel("Base URL")).toHaveValue("https://www.runninghub.cn");
    await expect(page.getByLabel("Proxy URL (optional)")).toHaveValue("");
    await expect(page.getByLabel("API key")).toHaveValue("");
    await expect(page.getByLabel("Model ID")).toHaveCount(0);
    await expect(page.getByText("JSON response support")).toHaveCount(0);
    await expect(page.getByText("Workflow mappings need refresh.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh workflows" })).toBeDisabled();
    await expect(page.getByRole("button", {
      name: /^Test RunningHub Workflows/u,
    })).toBeDisabled();
    await page.getByLabel("API key").fill(secret);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
    await expect(page.getByLabel("API key")).toHaveValue("");
    await expect(page.getByRole("button", { name: "Refresh workflows" })).toBeEnabled();
    await expect(page.getByRole("button", {
      name: /^Test RunningHub Workflows/u,
    })).toBeEnabled();
    await page.getByRole("button", { name: "Refresh workflows" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Workflows refreshed",
    );
    await expect(page.locator("[data-provider-availability]")).toHaveText(
      "21 ready, 0 mapping required, 0 unsupported",
    );
    await page.getByRole("button", {
      name: /^Test RunningHub Workflows/u,
    }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );
    await page.getByRole("button", {
      name: /^Test RunningHub Workflows/u,
    }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection test failed.",
    );
    await page.getByRole("button", { name: /^Enable RunningHub Workflows/u }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");

    await page.getByRole("button", { name: "Local ComfyUI" }).click();
    await assertProviderLayout(page, 38, 4);
    await expect(page.getByLabel("ComfyUI URL")).toHaveValue(
      "http://127.0.0.1:8188",
    );
    await expect(page.getByLabel("Progress mode")).toHaveValue("http");
    await expect(page.getByLabel("API key")).toHaveCount(0);
    await expect(page.getByLabel("Proxy URL (optional)")).toHaveCount(0);
    await expect(page.getByLabel("Model ID")).toHaveCount(0);
    await expect(page.getByText("JSON response support")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh workflows" })).toHaveCount(0);
    await expect(page.getByText("Local workflows are ready.")).toBeVisible();
    await page.getByLabel("Progress mode").selectOption("websocket");
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
    await page.getByRole("button", { name: "Test Local ComfyUI" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );
    await page.getByRole("button", { name: "Test Local ComfyUI" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection test failed.",
    );
    await page.getByRole("button", { name: "Enable Local ComfyUI" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");

    const edgeRow = page.getByRole("button", {
      exact: true,
      name: "Edge Speech",
    });
    await edgeRow.click();
    await assertProviderLayout(page, 38, 4);
    await expect(page.getByLabel("Service", { exact: true })).toHaveValue("Microsoft Edge Speech");
    await expect(page.getByLabel("Service", { exact: true })).toHaveAttribute("readonly", "");
    await expect(page.getByRole("button", { name: "Enable Edge Speech" })).toBeEnabled();
    await expect(page.getByLabel("Base URL")).toHaveCount(0);
    await expect(page.getByLabel("Proxy URL (optional)")).toHaveCount(0);
    await expect(page.getByLabel("Result origins")).toHaveCount(0);
    await expect(page.getByLabel("API key")).toHaveCount(0);
    await expect(page.getByLabel("Access Key")).toHaveCount(0);
    await expect(page.getByLabel("Secret Key")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh workflows" })).toHaveCount(0);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Provider saved");
    await page.getByRole("button", { name: "Test Edge Speech" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );
    await page.getByRole("button", { name: "Enable Edge Speech" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");
    await edgeRow.click();
    await expect(page.locator("[data-provider-editor]")).toHaveCount(0);

    await runningHubRow.click();
    await expect(page.getByLabel("Base URL")).toHaveValue(
      "https://www.runninghub.cn",
    );
    await expect(page.getByLabel("Proxy URL (optional)")).toHaveValue("");
    await expect(page.getByLabel("API key")).toHaveValue("");
    await expect(page.locator("[data-provider-availability]")).toHaveText(
      "21 ready, 0 mapping required, 0 unsupported",
    );
    await expect(page.getByText("Workflow mappings need refresh.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh workflows" })).toBeEnabled();
    await expect(page.getByRole("button", {
      name: /^Test RunningHub Workflows/u,
    })).toBeEnabled();

    await page.getByRole("button", { name: "DashScope Direct Media" }).click();
    await assertProviderLayout(page, 38, 4);
    await expect(page.locator("[data-provider-models] li")).toHaveCount(9);
    await expect(page.locator("[data-provider-models] li").filter({
      hasText: "wan2.7-t2v-2026-06-12",
    })).toBeVisible();

    await page.getByRole("button", { name: "Volcengine Ark" }).click();
    await expect(page.locator("[data-provider-models] li")).toHaveCount(2);
    await expect(page.locator("[data-provider-models] li").filter({
      hasText: "doubao-seedance-2-0-260128",
    })).toBeVisible();

    await page.getByRole("button", { name: "OpenAI Image" }).click();
    await expect(page.locator("[data-provider-models] li").filter({
      hasText: "gpt-image-2",
    })).toBeVisible();
    await page.getByLabel("API key").fill(secret);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.getByLabel("API key")).toHaveValue("");
    await page.getByRole("button", { name: "Test OpenAI Image" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Connection successful",
    );
    await page.getByRole("button", { name: "Enable OpenAI Image" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");

    await page.getByRole("button", { name: "Kling Video" }).click();
    await expect(page.locator("[data-provider-models] li").filter({
      hasText: "kling-v3",
    })).toBeVisible();
    await page.getByLabel("Access Key").fill(klingAccessKey);
    await page.getByLabel("Secret Key").fill(klingSecretKey);
    await page.getByRole("button", { name: "Save Provider" }).click();
    await expect(page.getByLabel("Access Key")).toHaveValue("");
    await expect(page.getByLabel("Secret Key")).toHaveValue("");
    await page.getByRole("button", { name: "Validate Kling Video" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Configuration valid",
    );
    await page.getByRole("button", { name: "Enable Kling Video" }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText("Enabled");

    const rendererVisible = await rendererSecrecySnapshot(page);
    expect(rendererVisible).not.toContain(secret);
    expect(rendererVisible).not.toContain(klingAccessKey);
    expect(rendererVisible).not.toContain(klingSecretKey);
    expect(rendererVisible).not.toMatch(
      /Authorization|Bearer|private\.example|remote-workflow|raw response body/u,
    );
    const mainDiagnostics = await providerDiagnostics(app);
    expect(JSON.stringify(mainDiagnostics)).not.toContain(secret);
    expect(mainDiagnostics).toMatchObject({
      credentialWrites: 4,
      providerTests: 8,
      providerUpdates: 12,
      workflowRefreshes: 1,
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    await expect(page.locator("[data-provider-settings]")).toBeVisible();
    await page.getByRole("button", { name: "OpenAI-compatible Text" }).click();
    await page.getByRole("button", { name: `Model settings ${updatedProviderModelId}` }).click();
    await expect(modelSettings.getByLabel("Model ID")).toHaveValue(updatedProviderModelId);
    await modelSettings.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("API key")).toHaveValue("");
    await expect(page.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    })).toBeEnabled();
    await page.getByRole("button", {
      name: "Validate OpenAI-compatible Text",
    }).click();
    await expect(page.locator("[data-provider-status]")).toHaveText(
      "Configuration valid",
    );
    await expect(page.getByLabel("API key")).toHaveValue("");
    const reloadedRendererVisible = await rendererSecrecySnapshot(page);
    expect(reloadedRendererVisible).not.toContain(secret);
    expect(reloadedRendererVisible).not.toContain(klingAccessKey);
    expect(reloadedRendererVisible).not.toContain(klingSecretKey);
    expect(reloadedRendererVisible).not.toMatch(
      /Authorization|Bearer|private\.example|remote-workflow|raw response body/u,
    );
    const reloadedDiagnostics = await providerDiagnostics(app);
    expect(JSON.stringify(reloadedDiagnostics)).not.toContain(secret);
    expect(reloadedDiagnostics).toMatchObject({
      credentialWrites: 4,
      providerTests: 9,
      providerUpdates: 12,
      workflowRefreshes: 1,
    });

    await page.getByRole("button", { name: /^RunningHub Workflows/u }).click();
    await page.getByRole("button", { name: "Refresh workflows" }).click();
    await expect(page.locator("[data-provider-availability]")).toHaveText(
      "21 ready, 0 mapping required, 0 unsupported",
    );
    await page.getByRole("button", {
      exact: true,
      name: "Edge Speech",
    }).click();
    await page.locator("[data-provider-editor]").scrollIntoViewIfNeeded();
    await assertProviderLayout(page, 38, 4);
    const desktopScreenshot = testInfo.outputPath("provider-settings-1280x800.png");
    await page.screenshot({ path: desktopScreenshot, scale: "css" });
    await expectScreenshot(desktopScreenshot, 1280, 800);
    await page.setViewportSize({ height: 844, width: 390 });
    await page.locator("[data-provider-editor]").scrollIntoViewIfNeeded();
    await assertProviderLayout(page, 38, 4);
    const mobileScreenshot = testInfo.outputPath("provider-settings-390x844.png");
    await page.screenshot({ path: mobileScreenshot, scale: "css" });
    await expectScreenshot(mobileScreenshot, 390, 844);
  } finally {
    await app?.close().catch(() => undefined);
  }
});

test("persists same-template LLM and TTS aliases with stable safe identities across restart", async ({}, testInfo) => {
  const profilePath = testInfo.outputPath("aliased-provider-profile");
  let firstApp: ElectronApplication | undefined;
  let restartedApp: ElectronApplication | undefined;
  try {
    const first = await launch(profilePath, 1280, 800);
    firstApp = first.app;
    await first.page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    await expect(first.page.getByText("Utility ready")).toBeVisible();

    for (const alias of ["Production", "Staging"]) {
      await first.page.getByRole("button", { name: "Add provider" }).click();
      await first.page.getByLabel("Provider type").selectOption("openai");
      await first.page.getByLabel("Alias").fill(alias);
      await expect(first.page.getByLabel("Model ID")).toHaveCount(0);
      await first.page.getByRole("button", { name: "Create provider" }).click();
      await expect(first.page.getByRole("button", { name: new RegExp(`^${alias}`, "u") }))
        .toBeVisible();
      await expect(first.page.getByRole("form", { name: "Add provider" }))
        .toHaveCount(0);
      await addProviderModel(first.page, "openai-fixture-model");
    }

    for (const alias of ["Narration Production", "Narration Staging"]) {
      await first.page.getByRole("button", { name: "Add provider" }).click();
      await first.page.getByLabel("Provider type").selectOption("chatterbox-local");
      await first.page.getByLabel("Alias").fill(alias);
      await expect(first.page.getByLabel("Base URL")).toHaveValue(
        "http://127.0.0.1:5001",
      );
      await first.page.getByRole("button", { name: "Create provider" }).click();
      const row = first.page.getByRole("button", { name: new RegExp(`^${alias}`, "u") });
      await expect(row).toBeVisible();
      await expect(first.page.getByRole("form", { name: "Add provider" }))
        .toHaveCount(0);
      await addProviderModel(first.page, "chatterbox");
      const enable = first.page.getByRole("button", { name: `Enable ${alias}` });
      if (await enable.count() === 0) await row.click();
      await enable.click();
      await expect(first.page.locator("[data-provider-status]")).toHaveText("Enabled");
      await expect(first.page.getByText("Custom voice IDs are supported.")).toBeVisible();
      await expect(first.page.getByRole("button", { name: "Refresh voices" })).toBeEnabled();
      await row.click();
    }

    const beforeRestart = await providerDiagnostics(firstApp);
    const createdBefore = beforeRestart.profileIdentities.filter(
      ({ provider_id }) => provider_id === "openai",
    );
    expect(createdBefore).toHaveLength(2);
    expect(new Set(createdBefore.map(({ profile_id }) => profile_id)).size).toBe(2);
    expect(createdBefore.every(({ model_id, provider_id }) =>
      model_id === "openai-fixture-model" && provider_id === "openai"
    )).toBe(true);
    const speechBefore = beforeRestart.profileIdentities.filter(
      ({ provider_id }) => provider_id === "chatterbox-local",
    );
    expect(speechBefore).toHaveLength(2);
    expect(new Set(speechBefore.map(({ profile_id }) => profile_id)).size).toBe(2);
    expect(speechBefore.every(({ model_id, provider_id }) =>
      model_id === "chatterbox" && provider_id === "chatterbox-local"
    )).toBe(true);

    await firstApp.close();
    firstApp = undefined;
    const restarted = await launch(profilePath, 1280, 800);
    restartedApp = restarted.app;
    await restarted.page.getByTestId("configuration-nav").getByRole("button", {
      exact: true,
      name: "Settings",
    }).click();
    await expect(restarted.page.getByText("Utility ready")).toBeVisible();
    const afterRestart = await providerDiagnostics(restartedApp);
    const createdAfter = afterRestart.profileIdentities.filter(
      ({ provider_id }) => provider_id === "openai",
    );
    const speechAfter = afterRestart.profileIdentities.filter(
      ({ provider_id }) => provider_id === "chatterbox-local",
    );

    expect(createdAfter.map(({ model_id, profile_id, provider_id }) => ({
      model_id,
      profile_id,
      provider_id,
    })).sort((left, right) => left.profile_id.localeCompare(right.profile_id)))
      .toEqual(createdBefore.map(({ model_id, profile_id, provider_id }) => ({
        model_id,
        profile_id,
        provider_id,
      })).sort((left, right) => left.profile_id.localeCompare(right.profile_id)));
    expect(speechAfter.map(({ model_id, profile_id, provider_id }) => ({
      model_id,
      profile_id,
      provider_id,
    })).sort((left, right) => left.profile_id.localeCompare(right.profile_id)))
      .toEqual(speechBefore.map(({ model_id, profile_id, provider_id }) => ({
        model_id,
        profile_id,
        provider_id,
      })).sort((left, right) => left.profile_id.localeCompare(right.profile_id)));
    for (const diagnostics of [beforeRestart, afterRestart]) {
      expect(Object.keys(diagnostics).sort()).toEqual([
        "credentialWrites",
        "profileIdentities",
        "providerCreates",
        "providerDefaultSets",
        "providerRemoves",
        "providerTests",
        "providerUpdates",
        "workflowRefreshes",
      ]);
      expect(JSON.stringify(diagnostics.profileIdentities)).not.toMatch(
        /adapter|alias|config|credential|endpoint|limit|origin|path|snapshot|template/iu,
      );
    }
    await expect(restarted.page.getByRole("button", { name: /^Production/u }))
      .toBeVisible();
    await expect(restarted.page.getByRole("button", { name: /^Staging/u }))
      .toBeVisible();
    await expect(restarted.page.getByRole("button", { name: /^Narration Production/u }))
      .toBeVisible();
    await expect(restarted.page.getByRole("button", { name: /^Narration Staging/u }))
      .toBeVisible();
  } finally {
    await firstApp?.close();
    await restartedApp?.close();
  }
});
