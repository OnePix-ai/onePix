import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
} from "@playwright/test";
import { onePixElectronArgs } from "./support/onepix-electron-launch.js";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function launch(profilePath: string): Promise<ElectronApplication> {
  return _electron.launch({
    args: onePixElectronArgs(profilePath, [
      "--force-color-profile=srgb",
      "--lang=zh-CN",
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
}

async function waitForApi(app: ElectronApplication) {
  const page = await app.firstWindow({ timeout: 20_000 });
  await page.waitForLoadState("domcontentloaded");
  await expect.poll(() => page.evaluate(async () => {
    try {
      await window.onePix.health.get();
      return true;
    } catch {
      return false;
    }
  })).toBe(true);
  return page;
}

test("creates Alibaba Qwen through the production main process", async ({}, testInfo) => {
  const profilePath = testInfo.outputPath("alibaba-qwen-provider-create");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  const app = await launch(profilePath);

  try {
    const page = await waitForApi(app);
    const created = await page.evaluate(() => window.onePix.providers.create({
      alias: "Alibaba Qwen E2E",
      endpoint: { origin: "https://dashscope.aliyuncs.com" },
      model_ids: ["deepseek-v4-pro-0813"],
      template_id: "alibaba-qwen",
    }));
    const profiles = await page.evaluate(() => window.onePix.providers.list());

    expect(profiles).toContainEqual(expect.objectContaining({
      alias: "Alibaba Qwen E2E",
      enabled: false,
      models: [expect.objectContaining({ model_id: "deepseek-v4-pro-0813" })],
      profile_id: created.profile_id,
      template_id: "alibaba-qwen",
    }));
  } finally {
    await app.close().catch(() => undefined);
  }
});

test("creates and reloads the Token Plan Personal provider through the production main process", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const profilePath = testInfo.outputPath("token-plan-provider-create");
  await rm(profilePath, { force: true, recursive: true });
  await mkdir(profilePath, { recursive: true });
  let app: ElectronApplication | undefined;

  try {
    app = await launch(profilePath);
    let page = await waitForApi(app);

    const created = await page.evaluate(async () => {
      try {
        return await window.onePix.providers.create({
          alias: "Token Plan E2E",
          template_id: "aliyun-token-plan-personal",
        });
      } catch (error) {
        const detail = error instanceof Error
          ? `${error.name}:${"code" in error ? String(error.code) : "unknown"}:${error.message}`
          : String(error);
        throw new Error(detail);
      }
    });
    expect(created).toMatchObject({
      alias: "Token Plan E2E",
      enabled: false,
    });
    expect((await page.evaluate(() => window.onePix.providers.list()))
      .find(({ profile_id }) => profile_id === created.profile_id)?.models).toHaveLength(17);
    await page.evaluate((profileId) =>
      window.onePix.providers.setCredential(profileId, {
        kind: "bearer",
        secret: "token-plan-e2e-secret",
      }), created.profile_id);
    await page.evaluate((profileId) =>
      window.onePix.providers.update({
        enabled: true,
        profile_id: profileId,
      }), created.profile_id);

    await app.close();
    app = await launch(profilePath);
    page = await waitForApi(app);

    await expect.poll(async () => {
      const profiles = await page.evaluate(() => window.onePix.providers.list());
      return profiles.find(({ profile_id }) => profile_id === created.profile_id);
    }).toMatchObject({
      alias: "Token Plan E2E",
      credential_configured: true,
      enabled: true,
      models: expect.arrayContaining([
        expect.objectContaining({ model_id: "qwen-audio-3.0-realtime-plus" }),
      ]),
      template_id: "aliyun-token-plan-personal",
    });
  } finally {
    await app?.close().catch(() => undefined);
  }
});
