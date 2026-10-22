import { describe, expect, it } from "vitest";

import {
  createOnePixUserDataLayout,
  createOnePixUserDataLayoutFromRoot,
} from "../src/shared/onepix-user-data-layout.js";

describe("onePix user data layout", () => {
  it("uses one flat storage layout without a separate runtime namespace", () => {
    const layout = createOnePixUserDataLayout("/Users/alice", "posix");

    expect(layout.configRoot).toBe("/Users/alice/.onepix/config");
    expect(layout.dataRoot).toBe("/Users/alice/.onepix/data");
    expect(layout.cacheRoot).toBe("/Users/alice/.onepix/cache");
    expect(layout.agentRoot).toBe("/Users/alice/.onepix/data/agent");
    expect(layout.workspaceRoot).toBe("/Users/alice/.onepix/data/workspace");
    expect(layout).not.toHaveProperty("runtimeRoot");
  });

  it("projects the complete POSIX layout below the lowercase home root", () => {
    const layout = createOnePixUserDataLayout("/Users/alice", "posix");

    expect(layout).toEqual({
      agentRoot: "/Users/alice/.onepix/data/agent",
      backupsRoot: "/Users/alice/.onepix/config/backups",
      batchesRoot: "/Users/alice/.onepix/data/batches",
      cacheRoot: "/Users/alice/.onepix/cache",
      configRoot: "/Users/alice/.onepix/config",
      credentialsFile: "/Users/alice/.onepix/config/credentials.bin",
      dataRoot: "/Users/alice/.onepix/data",
      mediaCacheRoot: "/Users/alice/.onepix/cache/media",
      projectLeasesRoot: "/Users/alice/.onepix/data/project-leases",
      projectsRoot: "/Users/alice/.onepix/data/projects",
      providersBackupFile: "/Users/alice/.onepix/config/backups/providers.json.previous",
      providersFile: "/Users/alice/.onepix/config/providers.json",
      renderStylesRoot: "/Users/alice/.onepix/data/render-styles",
      root: "/Users/alice/.onepix",
      searchConnectorsBackupFile: "/Users/alice/.onepix/config/backups/search-connectors.json.previous",
      searchConnectorsFile: "/Users/alice/.onepix/config/search-connectors.json",
      searchCredentialsFile: "/Users/alice/.onepix/config/search-credentials.bin",
      settingsBackupFile: "/Users/alice/.onepix/config/backups/settings.json.previous",
      settingsFile: "/Users/alice/.onepix/config/settings.json",
      tasksRoot: "/Users/alice/.onepix/data/tasks",
      voiceCatalogsBackupFile: "/Users/alice/.onepix/config/backups/voice-catalogs.json.previous",
      voiceCatalogsFile: "/Users/alice/.onepix/config/voice-catalogs.json",
      workspaceRoot: "/Users/alice/.onepix/data/workspace",
      workflowMappingsFile: "/Users/alice/.onepix/data/workflow-mappings.json",
    });
    expect(Object.isFrozen(layout)).toBe(true);
  });

  it("projects the same logical tree on Windows", () => {
    const layout = createOnePixUserDataLayout("C:\\Users\\alice", "win32");

    expect(layout.root).toBe("C:\\Users\\alice\\.onepix");
    expect(layout.providersFile).toBe(
      "C:\\Users\\alice\\.onepix\\config\\providers.json",
    );
    expect(layout.mediaCacheRoot).toBe(
      "C:\\Users\\alice\\.onepix\\cache\\media",
    );
    expect(layout.renderStylesRoot).toBe(
      "C:\\Users\\alice\\.onepix\\data\\render-styles",
    );
    expect(layout.voiceCatalogsFile).toBe(
      "C:\\Users\\alice\\.onepix\\config\\voice-catalogs.json",
    );
    expect(layout.voiceCatalogsBackupFile).toBe(
      "C:\\Users\\alice\\.onepix\\config\\backups\\voice-catalogs.json.previous",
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
