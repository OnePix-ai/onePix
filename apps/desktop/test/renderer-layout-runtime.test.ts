import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";
import { taskSessionPageViewSchema } from "@onepix/contracts";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(testDirectory, "..", "..", "..");

describe("renderer layout runtime", () => {
  it("executes the live preload without an obsolete library bridge", async () => {
    const source = await readFile(
      join(testDirectory, "fixtures", "renderer-layout-electron-preload.cjs"),
      "utf8",
    );
    let exposed: unknown;
    const calls: unknown[] = [];
    runInNewContext(source, {
      TextEncoder,
      process: { argv: [] },
      localStorage: { getItem: () => null, setItem: () => undefined },
      queueMicrotask,
      require(specifier: string) {
        if (specifier !== "electron") throw new Error("Unexpected fixture import");
        return {
          contextBridge: {
            exposeInMainWorld(_name: string, api: unknown) { exposed = api; },
          },
          ipcRenderer: {
            invoke: async (channel: string, request: unknown) => { calls.push({ channel, request }); return { schema_version: 1, items: [] }; },
            on: () => undefined,
            removeListener: () => undefined,
            send: () => undefined,
          },
        };
      },
    });
    expect(exposed).toBeDefined();
    expect(Object.hasOwn(exposed as object, "library")).toBe(false);
    const current = exposed as { taskSession: { list: (request: unknown) => Promise<unknown> } };
    const page = taskSessionPageViewSchema.parse(await current.taskSession.list({ schema_version: 1, project_id: null, page_size: 100 }));
    expect(page.items).toHaveLength(0);
    expect(calls).toContainEqual({ channel: "onepix-test:project-workspace-fixture", request: {
      operation: "listTaskSessions", request: { schema_version: 1, project_id: null, page_size: 100 },
    } });
  });

  it("uses a separately provisioned project Electron layout gate", async () => {
    const source = await readFile(
      join(testDirectory, "renderer-layout.electron.spec.ts"),
      "utf8",
    );
    const rootPackage = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    const layoutConfig = await readFile(
      join(repositoryRoot, "vitest.renderer-layout.config.ts"),
      "utf8",
    );
    const quickCreateE2e = await readFile(
      join(repositoryRoot, "tests", "e2e", "quick-create.electron.spec.ts"),
      "utf8",
    );
    const actionTransferForm = await readFile(
      join(testDirectory, "../src/renderer/src/features/tasks/ActionTransferForm.tsx"),
      "utf8",
    );
    const appCss = await readFile(
      join(testDirectory, "../src/renderer/src/app.css"),
      "utf8",
    );
    const historyE2e = await readFile(
      join(repositoryRoot, "tests", "e2e", "history-workbench.electron.spec.ts"),
      "utf8",
    );
    const layoutPreload = await readFile(
      join(testDirectory, "fixtures", "renderer-layout-electron-preload.cjs"),
      "utf8",
    );
    const taskWorkspace = await readFile(
      join(testDirectory, "../src/renderer/src/features/tasks/TaskWorkspace.tsx"),
      "utf8",
    );
    const batchActivity = await readFile(
      join(testDirectory, "../src/renderer/src/features/tasks/BatchActivity.tsx"),
      "utf8",
    );

    expect(source).toContain("_electron.launch");
    expect(source).toContain('projectRequire("electron")');
    expect(source).toContain('projectRequire.resolve("electron/package.json")');
    expect(source).toContain("process.versions.electron");
    expect(source).toContain("electronPackageVersion");
    expect(source).toContain("const electronLaunchTimeout = 10_000");
    expect(source).toContain("timeout: electronLaunchTimeout");
    expect(source).toContain('document.querySelector(".history-toolbar")');
    expect(source).toContain('document.querySelector(".history-detail")');
    expect(source).toContain(`document.querySelector('.history-preview-panel video[aria-label="Final video"]')`);
    expect(source).toContain('document.querySelectorAll(".history-preview-frames > *")');
    expect(source).not.toContain("await page.close()");
    expect(source).not.toContain("chromium.executablePath");
    expect(source).not.toContain("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH");
    expect(source).not.toContain("/Applications/Google Chrome");
    expect(source).not.toContain("/Applications/Microsoft Edge");
    expect(source).not.toContain("/usr/bin/chromium");
    expect(rootPackage.scripts?.["test:renderer-layout"]).toBe(
      "vitest run --config vitest.renderer-layout.config.ts",
    );
    expect(rootPackage.scripts?.test).toBe("vitest run");
    expect(layoutConfig).toContain('"apps/desktop/test/renderer-layout.electron.spec.ts"');
    expect(layoutConfig).toContain('host: "127.0.0.1"');
    expect(quickCreateE2e).toContain("1280");
    expect(quickCreateE2e).toContain("800");
    expect(quickCreateE2e).toContain("390");
    expect(quickCreateE2e).toContain("844");
    expect(quickCreateE2e).toContain("scrollWidth");
    expect(historyE2e).not.toContain('name: "Import legacy history"');
    expect(historyE2e).toContain('name: "Save final video"');
    expect(historyE2e).toContain('name: "Export archive"');
    expect(historyE2e).toContain('name: "Delete task"');
    for (const method of [
      "deleteTask",
      "exportTask",
      "get",
      "list",
      "saveVideo",
    ]) {
      expect(layoutPreload).toContain(`${method}:`);
    }
    expect(layoutPreload).toContain("batch: {");
    for (const method of ["cancel", "start", "subscribe"]) {
      expect(layoutPreload).toContain(`${method}:`);
    }
    expect(source).toContain('name: "Batch items"');
    expect(source).toContain("length: 100");
    expect(source).toContain("listScrolls");
    expect(source).toContain("rowContentContained");
    expect(actionTransferForm).not.toMatch(/TaskActivity|<dialog|<ul/);
    expect(taskWorkspace).toContain('aria-label={t("tasks.source.transfer")}');
    expect(taskWorkspace).toContain('title={t("tasks.source.transfer")}');
    expect(taskWorkspace).toContain('aria-label={t("tasks.source.batch")}');
    expect(taskWorkspace).toContain('title={t("tasks.source.batch")}');
    expect(batchActivity).not.toMatch(/TaskActivity|<dialog|<form/);
    // Responsive task field geometry is exercised by the Electron layout gate.
    expect(appCss).toMatch(/\.batch-progress-list\s*\{[^}]*max-height:\s*20rem[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\) auto/s);
    expect(appCss).toMatch(/\.workspace-main:has\(\.task-session-route--agent\)\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.task-session-route--agent\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/s);
    expect(appCss).toMatch(/\.task-session-route--agent \.task-session-conversation\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
    expect(appCss).toMatch(/\.task-session-route--agent \.task-session-timeline\s*\{[^}]*flex:\s*1 0 min\(24dvh, 180px\)/s);
    expect(appCss).toMatch(/\.task-run-panel > \.history-status\s*\{[^}]*align-self:\s*start/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\)/s);
  });
});
