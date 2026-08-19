import { mkdir, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import {
  assertProtectedUserDataUnchanged,
  snapshotProtectedUserData,
} from "../../scripts/quality/release-hardening/protected-user-data.mjs";

const require = createRequire(import.meta.url);
const electronExecutable = require("electron") as string;
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const electronMain = join(
  repositoryRoot,
  "tests",
  "e2e",
  "fixtures",
  "onepix-home-electron-main.cjs",
);

async function launch(
  homeRoot: string,
  userDataRoot: string,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  await Promise.all([
    mkdir(homeRoot, { recursive: true }),
    mkdir(userDataRoot, { recursive: true }),
  ]);
  const app = await electron.launch({
    args: [
      "--force-color-profile=srgb",
      "--lang=en-US",
      electronMain,
      homeRoot,
      userDataRoot,
    ],
    cwd: repositoryRoot,
    executablePath: electronExecutable,
    env: {
      ...process.env,
      ONEPIX_E2E_TEST_MODE: "1",
    },
    timeout: 20_000,
  });
  const page = await app.firstWindow({ timeout: 20_000 });
  await expect(page.locator('main[data-onepix-workbench="ready"]')).toBeVisible();
  return { app, page };
}

async function relativeFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  async function visit(path: string, prefix: string): Promise<void> {
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      result.push(relativePath);
      if (entry.isDirectory()) await visit(join(path, entry.name), relativePath);
    }
  }
  await visit(root, "");
  return result.sort();
}

test("persists authoritative settings only below home across Electron profile replacement", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const homeRoot = testInfo.outputPath("home");
  const firstUserData = testInfo.outputPath("electron-profile-first");
  const secondUserData = testInfo.outputPath("electron-profile-second");
  const onePixRoot = join(homeRoot, ".onepix");
  const alias = "Persistent home profile";
  let profileId: string;

  const first = await launch(homeRoot, firstUserData);
  try {
    await first.page.getByRole("button", { name: /^(?:Settings|设置)$/u }).click();
    await first.page.getByRole("combobox", {
      name: /^(?:Interface language|界面语言)$/u,
    })
      .selectOption("zh-CN");
    await expect.poll(() =>
      first.page.evaluate(() => document.documentElement.lang)
    ).toBe("zh-CN");
    profileId = await first.page.evaluate(async (nextAlias) => {
      const created = await window.onePix.providers.create({
        alias: nextAlias,
        template_id: "openai-compatible",
      });
      return created.profile_id;
    }, alias);
  } finally {
    await first.app.close();
  }

  const beforeRestart = await snapshotProtectedUserData(onePixRoot);
  const forbiddenUserDataEntries = [
    ".onepix",
    "credentials.bin",
    "providers.json",
    "settings.json",
  ];
  const firstProfileFiles = await relativeFiles(firstUserData);
  for (const forbidden of forbiddenUserDataEntries) {
    expect(firstProfileFiles).not.toContain(forbidden);
  }
  await rm(firstUserData, { force: true, recursive: true });

  const second = await launch(homeRoot, secondUserData);
  try {
    await expect.poll(() =>
      second.page.evaluate(() => document.documentElement.lang)
    ).toBe("zh-CN");
    await expect.poll(() => second.page.evaluate(async () => {
      const profile = (await window.onePix.providers.list())[0];
      return profile === undefined
        ? undefined
        : { alias: profile.alias, profile_id: profile.profile_id };
    })).toEqual({ alias, profile_id: profileId });
  } finally {
    await second.app.close();
  }

  const afterRestart = await snapshotProtectedUserData(onePixRoot);
  expect(assertProtectedUserDataUnchanged(beforeRestart, afterRestart)).toBe(true);
  const secondProfileFiles = await relativeFiles(secondUserData);
  for (const forbidden of forbiddenUserDataEntries) {
    expect(secondProfileFiles).not.toContain(forbidden);
  }
});
