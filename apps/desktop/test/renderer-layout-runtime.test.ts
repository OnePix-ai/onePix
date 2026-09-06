import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(testDirectory, "..", "..", "..");

describe("renderer layout runtime", () => {
  it("executes the live preload with a closed declarative Skill command policy", async () => {
    const source = await readFile(
      join(testDirectory, "fixtures", "renderer-layout-electron-preload.cjs"),
      "utf8",
    );
    let exposed: unknown;
    runInNewContext(source, {
      TextEncoder,
      localStorage: { getItem: () => null, setItem: () => undefined },
      queueMicrotask,
      require(specifier: string) {
        if (specifier !== "electron") throw new Error("Unexpected fixture import");
        return {
          contextBridge: {
            exposeInMainWorld(_name: string, api: unknown) { exposed = api; },
          },
          ipcRenderer: {
            invoke: async () => undefined,
            on: () => undefined,
            removeListener: () => undefined,
            send: () => undefined,
          },
        };
      },
    });
    const api = exposed as {
      readonly app: {
        openRepository(): Promise<void>;
      };
      readonly library: {
        get(recordId: string): Promise<{
          readonly record: {
            readonly definition: {
              readonly kind: "manifest-v1";
              readonly manifest: Record<string, unknown>;
            };
          };
        }>;
        mutate(request: unknown): Promise<unknown>;
      };
    };
    await expect(api.app.openRepository()).resolves.toBeUndefined();
    const packaged = await api.library.get("skill.library-management");
    expect(packaged.record.definition.kind).toBe("manifest-v1");
    const packagedManifest = packaged.record.definition.manifest;
    expect(JSON.parse(JSON.stringify(packagedManifest.execution))).toEqual({
      allowed_commands: [
        { id: "library.read", version: "1.0.0" },
        { id: "library.draft-upsert", version: "1.0.0" },
        { id: "library.change-request", version: "1.0.0" },
      ],
      completion_artifact_kinds: ["configuration-receipt"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "library-management-worker",
    });

    const validExecution = packagedManifest.execution as Record<string, unknown>;
    const invalidExecutions = [
      undefined,
      { ...validExecution, shell: true },
      {
        ...validExecution,
        allowed_commands: [{ id: "shell.exec", version: "1.0.0" }],
      },
      {
        ...validExecution,
        allowed_commands: [
          { id: "library.read", version: "1.0.0" },
          { id: "library.read", version: "1.0.0" },
        ],
      },
      { ...validExecution, completion_artifact_kinds: [] },
      { ...validExecution, max_retries: 9 },
      { ...validExecution, max_turns: 0 },
      { ...validExecution, worker_role: "arbitrary shell worker" },
    ];
    for (const [index, execution] of invalidExecutions.entries()) {
      const manifest: Record<string, unknown> = {
        ...packagedManifest,
        allowed_tools: [],
        id: `invalid-${index}`,
      };
      if (execution === undefined) delete manifest.execution;
      else manifest.execution = execution;
      await expect(api.library.mutate({
        expected_revision: null,
        operation: "upsert",
        record: { kind: "skill", manifest, scope: { kind: "global" } },
        record_id: `skill.invalid-${index}`,
        schema_version: 1,
      })).rejects.toThrow(/Invalid fixture (?:library )?request/u);
    }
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
    expect(source).toContain('document.querySelector(".history-preview-panel > video")');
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
    expect(appCss).toMatch(/\.action-transfer-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/s);
    expect(appCss).toMatch(/\.batch-progress-list\s*\{[^}]*max-height:\s*20rem[^}]*overflow:\s*auto/s);
    expect(appCss).toMatch(/\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\) auto/s);
    expect(appCss).toMatch(/\.workspace-main:has\(\.task-session-route--agent\)\s*\{[^}]*overflow:\s*hidden/s);
    expect(appCss).toMatch(/\.task-session-route--agent\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/s);
    expect(appCss).toMatch(/\.task-session-route--agent \.task-session-conversation\s*\{[^}]*grid-template-rows:\s*minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/\.task-run-panel > \.history-status\s*\{[^}]*align-self:\s*start/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.action-transfer-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*639px\)[\s\S]*\.batch-progress-row\s*\{[^}]*grid-template-columns:\s*2\.25rem minmax\(0, 1fr\)/s);
  });
});
