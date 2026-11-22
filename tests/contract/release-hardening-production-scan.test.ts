import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { scanReleaseHardeningProductionSources } from "../../scripts/run-release-hardening-production-scan.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");

describe("Release Hardening production scan", () => {
  it("accepts keyboard property access without treating it as a signing-key path", async () => {
    await expect(scanReleaseHardeningProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
      validateWorkflow: () => undefined,
    })).resolves.toBe("pass");
  });

  it.each([
    {
      error: /updater import/iu,
      file: "apps/desktop/src/renderer/src/App.tsx",
      mutate: (source: string) => `${source}\nimport "electron-updater";\n`,
      name: "updater import outside Main",
    },
    {
      error: /updater import/iu,
      file: "apps/desktop/src/renderer/src/App.tsx",
      mutate: (source: string) => `${source}\nrequire("electron-updater");\n`,
      name: "CommonJS updater import outside Main",
    },
    {
      error: /feed authority/iu,
      file: "apps/desktop/src/main/electron-update-adapter.ts",
      mutate: (source: string) =>
        `${source}\nexport const injectedFeed = (updater: any, url: string) => updater.setFeedURL({ url });\n`,
      name: "dynamic update feed authority",
    },
    {
      error: /release secret/iu,
      file: "apps/desktop/src/preload/api.ts",
      mutate: (source: string) => `${source}\nvoid process.env.CSC_LINK;\n`,
      name: "release secret in Preload",
    },
    {
      error: /private signing material/iu,
      file: "electron-builder.release.yml",
      mutate: (source: string) =>
        `${source}\nprivateMaterial: |\n  -----BEGIN PRIVATE KEY-----\n  secret\n  -----END PRIVATE KEY-----\n`,
      name: "private signing material",
    },
    {
      error: /update methods/iu,
      file: "apps/desktop/src/preload/update-api.ts",
      mutate: (source: string) => source.replace(
        "export interface UpdatesApi {\n",
        "export interface UpdatesApi {\n  setFeed(url: string): Promise<void>;\n",
      ),
      name: "unreviewed update method",
    },
    {
      error: /update modal|window/iu,
      file: "apps/desktop/src/main/update-coordinator.ts",
      mutate: (source: string) => `${source}\nnew BrowserWindow({ modal: true });\n`,
      name: "update modal window",
    },
    {
      error: /uninstall.*data/iu,
      file: "electron-builder.yml",
      mutate: (source: string) => source.replace(
        "deleteAppDataOnUninstall: false",
        "deleteAppDataOnUninstall: true",
      ),
      name: "user-data deletion on uninstall",
    },
    {
      error: /installation directory|fixed.*location/iu,
      file: "electron-builder.yml",
      mutate: (source: string) => source.replace(
        "allowToChangeInstallationDirectory: false",
        "allowToChangeInstallationDirectory: true",
      ),
      name: "mutable Windows installation directory",
    },
    {
      error: /\.onepix|user data/iu,
      file: "electron-builder.yml",
      mutate: (source: string) => source.replace(
        "extraResources:\n",
        "extraResources:\n  - from: ~/.onepix\n    to: copied-user-data\n",
      ),
      name: "packaged resource targeting protected user data",
    },
    {
      error: /\.onepix|installer hook/iu,
      file: "electron-builder.yml",
      mutate: (source: string) => source.replace(
        "deleteAppDataOnUninstall: false",
        "deleteAppDataOnUninstall: false\n  include: ~/.onepix/installer.nsh",
      ),
      name: "installer hook targeting protected user data",
    },
    {
      error: /installer hook/iu,
      file: "electron-builder.yml",
      mutate: (source: string) => source.replace(
        "deleteAppDataOnUninstall: false",
        "deleteAppDataOnUninstall: false\n  include: ../../build/installer.nsh",
      ),
      name: "unreviewed custom installer hook",
    },
    {
      error: /mutable binary source/iu,
      file: "electron-builder.release.yml",
      mutate: (source: string) =>
        `${source}\nbinarySource: https://example.invalid/releases/latest/download/tool.zip\n`,
      name: "mutable latest binary source",
    },
    {
      error: /Python production runtime/iu,
      file: "apps/desktop/src/utility/runtime.ts",
      mutate: (source: string) => `${source}\nspawn("python3", ["worker.py"]);\n`,
      name: "Python production runtime",
    },
    {
      error: /allowBuilds/iu,
      file: "pnpm-workspace.yaml",
      mutate: (source: string) => source.replace("allowBuilds:\n", "allowBuilds:\n  sharp: true\n"),
      name: "allowBuilds expansion",
    },
    {
      error: /protected.*sign|unsigned/iu,
      file: "electron-builder.release.yml",
      mutate: (source: string) => source.replace("hardenedRuntime: true", "hardenedRuntime: false"),
      name: "unsigned protected macOS publication",
    },
  ])("rejects $name", async ({ error, file, mutate }) => {
    const target = join(repositoryRoot, file);
    await expect(scanReleaseHardeningProductionSources(repositoryRoot, {
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        return path === target ? mutate(source) : source;
      },
      scanBaseline: async () => "pass",
      validateWorkflow: () => undefined,
    })).rejects.toThrow(error);
  });

  it("requires the consolidated workflow policy instead of duplicating it", async () => {
    let calls = 0;
    await expect(scanReleaseHardeningProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
      validateWorkflow: () => {
        calls += 1;
        throw new Error("Release Hardening workflow post-verification rebuild");
      },
    })).rejects.toThrow(/post-verification rebuild/iu);
    expect(calls).toBe(1);
  });
});
