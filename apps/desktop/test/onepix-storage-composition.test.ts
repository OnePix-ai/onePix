import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { afterEach, describe, expect, it } from "vitest";

import { createAtomicFileAdapter } from "../src/main/atomic-file-adapter.js";
import { prepareOnePixUserDataLayout } from "../src/main/onepix-user-data-bootstrap.js";
import { PersistentProviderSettingsService } from "../src/main/provider-settings-service.js";
import { PersistentSettingsService } from "../src/main/settings-service.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("onePix storage composition", () => {
  it("keeps durable state below home and independent from Electron userData", async () => {
    const home = await temporaryRoot("onepix-composition-home-");
    const electronUserData = await temporaryRoot("onepix-electron-profile-");
    const layout = await prepareOnePixUserDataLayout(home);
    const settings = new PersistentSettingsService(
      createAtomicFileAdapter(layout.configRoot, "settings.json", {
        previous: { fileName: "settings.json.previous", root: layout.backupsRoot },
      }),
    );
    const providers = await PersistentProviderSettingsService.create({
      createSnapshot: createProviderConfigSnapshot,
      credentials: { configured: async () => false },
      file: createAtomicFileAdapter(layout.configRoot, "providers.json", {
        previous: { fileName: "providers.json.previous", root: layout.backupsRoot },
      }),
      nextPreparedSettingsId: () => "prepared_provider_settings_unused",
      nextProfileId: () => "provider_profile_01j00000000000000000000000",
    });

    await settings.update({ locale: "zh-CN" });
    await writeFile(join(layout.tasksRoot, "task-sentinel.json"), "task", { mode: 0o600 });
    await writeFile(join(layout.batchesRoot, "batch-sentinel.json"), "batch", { mode: 0o600 });
    await writeFile(join(layout.agentRoot, "agent-sentinel.json"), "agent", { mode: 0o600 });
    await writeFile(layout.workflowMappingsFile, "{}", { mode: 0o600 });
    await writeFile(join(layout.mediaCacheRoot, "cache-sentinel.bin"), "cache", { mode: 0o600 });

    expect(providers.current()).toMatchObject({ agent_defaults: {}, schema_version: 6 });
    expect(await settings.get()).toEqual({ locale: "zh-CN" });
    expect(await readdir(electronUserData)).toEqual([]);
    await rm(electronUserData, { force: true, recursive: true });
    expect(await readFile(layout.settingsFile, "utf8")).toBe('{"locale":"zh-CN"}');
    expect(await readFile(layout.providersFile, "utf8")).toContain('"schema_version":5');
  });

  it("contains no authoritative Electron userData persistence in Main or Utility", async () => {
    const sourceRoot = join(import.meta.dirname, "..", "src");
    const main = await readFile(join(sourceRoot, "main", "index.ts"), "utf8");
    const utility = await readFile(join(sourceRoot, "utility", "index.ts"), "utf8");
    const workflow = await readFile(
      join(sourceRoot, "utility", "provider", "workflow-catalog.ts"),
      "utf8",
    );

    expect(main).not.toMatch(/app\.getPath\("userData"\)|join\(userDataRoot|createAtomicFileAdapter\(userDataRoot/);
    expect(utility).not.toMatch(/join\(userDataRoot|media-workspaces/);
    expect(workflow).not.toContain("userDataRoot");
    expect(workflow).not.toMatch(/join\(root, "onepix"/);
  });
});

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}
