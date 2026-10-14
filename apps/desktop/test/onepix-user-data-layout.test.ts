import { describe, expect, it } from "vitest";

import {
  createOnePixUserDataLayout,
  createOnePixUserDataLayoutFromRoot,
} from "../src/shared/onepix-user-data-layout.js";

describe("onePix user data layout", () => {
  it("projects the complete POSIX layout below the lowercase home root", () => {
    const layout = createOnePixUserDataLayout("/Users/alice", "posix");

    expect(layout).toEqual({
      agentRoot: "/Users/alice/.onepix/runtime-v1/data/agent",
      backupsRoot: "/Users/alice/.onepix/runtime-v1/config/backups",
      batchesRoot: "/Users/alice/.onepix/runtime-v1/data/batches",
      cacheRoot: "/Users/alice/.onepix/runtime-v1/cache",
      configRoot: "/Users/alice/.onepix/runtime-v1/config",
      credentialsFile: "/Users/alice/.onepix/runtime-v1/config/credentials.bin",
      dataRoot: "/Users/alice/.onepix/runtime-v1/data",
      mediaCacheRoot: "/Users/alice/.onepix/runtime-v1/cache/media",
      projectLeasesRoot: "/Users/alice/.onepix/runtime-v1/data/project-leases",
      projectsRoot: "/Users/alice/.onepix/runtime-v1/data/projects",
      providersBackupFile: "/Users/alice/.onepix/runtime-v1/config/backups/providers.json.previous",
      providersFile: "/Users/alice/.onepix/runtime-v1/config/providers.json",
      renderStylesRoot: "/Users/alice/.onepix/runtime-v1/data/render-styles",
      root: "/Users/alice/.onepix",
      runtimeRoot: "/Users/alice/.onepix/runtime-v1",
      searchConnectorsBackupFile: "/Users/alice/.onepix/runtime-v1/config/backups/search-connectors.json.previous",
      searchConnectorsFile: "/Users/alice/.onepix/runtime-v1/config/search-connectors.json",
      searchCredentialsFile: "/Users/alice/.onepix/runtime-v1/config/search-credentials.bin",
      settingsBackupFile: "/Users/alice/.onepix/runtime-v1/config/backups/settings.json.previous",
      settingsFile: "/Users/alice/.onepix/runtime-v1/config/settings.json",
      tasksRoot: "/Users/alice/.onepix/runtime-v1/data/tasks",
      voiceCatalogsBackupFile: "/Users/alice/.onepix/runtime-v1/config/backups/voice-catalogs.json.previous",
      voiceCatalogsFile: "/Users/alice/.onepix/runtime-v1/config/voice-catalogs.json",
      workspaceRoot: "/Users/alice/.onepix/data/workspace",
      workflowMappingsFile: "/Users/alice/.onepix/runtime-v1/data/workflow-mappings.json",
    });
    expect(Object.isFrozen(layout)).toBe(true);
  });

  it("projects the same logical tree on Windows", () => {
    const layout = createOnePixUserDataLayout("C:\\Users\\alice", "win32");

    expect(layout.root).toBe("C:\\Users\\alice\\.onepix");
    expect(layout.providersFile).toBe(
      "C:\\Users\\alice\\.onepix\\runtime-v1\\config\\providers.json",
    );
    expect(layout.mediaCacheRoot).toBe(
      "C:\\Users\\alice\\.onepix\\runtime-v1\\cache\\media",
    );
    expect(layout.renderStylesRoot).toBe(
      "C:\\Users\\alice\\.onepix\\runtime-v1\\data\\render-styles",
    );
    expect(layout.voiceCatalogsFile).toBe(
      "C:\\Users\\alice\\.onepix\\runtime-v1\\config\\voice-catalogs.json",
    );
    expect(layout.voiceCatalogsBackupFile).toBe(
      "C:\\Users\\alice\\.onepix\\runtime-v1\\config\\backups\\voice-catalogs.json.previous",
    );
  });

  it("accepts only an exact absolute normalized home", () => {
    for (const home of ["relative", "/Users/alice/../bob", "/Users/alice\u0000tail"]) {
      expect(() => createOnePixUserDataLayout(home, "posix")).toThrow(
        "Invalid onePix home root",
      );
    }
  });

  it("accepts only the exact lowercase root on Utility handoff", () => {
    expect(createOnePixUserDataLayoutFromRoot("/Users/alice/.onepix", "posix").root)
      .toBe("/Users/alice/.onepix");

    for (const root of [
      "/Users/alice/.onePix",
      "/Users/alice/.ONEPIX",
      "/Users/alice/.onepix/../.onepix",
      "/Users/alice/onepix",
    ]) {
      expect(() => createOnePixUserDataLayoutFromRoot(root, "posix")).toThrow(
        "Invalid onePix data root",
      );
    }
  });
});
