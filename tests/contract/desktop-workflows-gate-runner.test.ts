import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import desktopWorkflowsCoverageConfig, {
  DESKTOP_WORKFLOWS_COVERAGE_EXCLUDE,
  DESKTOP_WORKFLOWS_COVERAGE_INCLUDE,
  DESKTOP_WORKFLOWS_COVERAGE_TESTS,
  DESKTOP_WORKFLOWS_COVERAGE_THRESHOLDS,
} from "../../vitest.desktop-workflows.coverage.config.js";

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { DESKTOP_WORKFLOWS_GATE_PHASES, runDesktopWorkflowsGate } from "../../scripts/quality/desktop-workflows/check.mjs";
// @ts-expect-error Executable production scan intentionally has no declaration file.
import { assertCatalogs, scanDesktopWorkflowsProductionSources } from "../../scripts/run-desktop-workflows-production-scan.mjs";
// @ts-expect-error Executable inherited production policy intentionally has no declaration file.
import { assertNoProviderVerificationSourceMaterial } from "../../scripts/run-provider-verification-tests.runtime.mjs";

const roots: string[] = [];
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Desktop Workflows local candidate gate", () => {
  it("keeps the complete Renderer coverage contract under the capability config", () => {
    expect(DESKTOP_WORKFLOWS_COVERAGE_INCLUDE).toEqual([
      "apps/desktop/src/renderer/src/**/*.ts",
      "apps/desktop/src/renderer/src/**/*.tsx",
    ]);
    expect(DESKTOP_WORKFLOWS_COVERAGE_EXCLUDE).toEqual(["**/*.d.ts"]);
    expect(DESKTOP_WORKFLOWS_COVERAGE_THRESHOLDS).toEqual({
      branches: 60,
      lines: 70,
    });
    expect(DESKTOP_WORKFLOWS_COVERAGE_TESTS).toEqual([
      "apps/desktop/test/action-transfer-request.test.ts",
      "apps/desktop/test/asset-create-request.test.ts",
      "apps/desktop/test/batch-create-request.test.ts",
      "apps/desktop/test/cache-settings.test.tsx",
      "apps/desktop/test/capability-profile-select.test.tsx",
      "apps/desktop/test/digital-human-request.test.ts",
      "apps/desktop/test/history-controller.test.ts",
      "apps/desktop/test/history-workbench.test.tsx",
      "apps/desktop/test/image-to-video-request.test.ts",
      "apps/desktop/test/locale-provider.test.tsx",
      "apps/desktop/test/localization.test.ts",
      "apps/desktop/test/provider-settings.test.tsx",
      "apps/desktop/test/renderer-app.test.tsx",
      "apps/desktop/test/renderer-localization.test.tsx",
      "apps/desktop/test/renderer/agent-planning-workspace.test.tsx",
      "apps/desktop/test/renderer/focus-drawer.test.tsx",
      "apps/desktop/test/renderer/knowledge-workbench.test.tsx",
      "apps/desktop/test/renderer/library-workbench.test.tsx",
      "apps/desktop/test/renderer/memory-workbench.test.tsx",
      "apps/desktop/test/renderer/new-task-workspace.test.tsx",
      "apps/desktop/test/renderer/project-action-menu.test.tsx",
      "apps/desktop/test/renderer/project-file-tree.test.tsx",
      "apps/desktop/test/renderer/project-sidebar.test.tsx",
      "apps/desktop/test/renderer/settings-provider.test.tsx",
      "apps/desktop/test/renderer/skill-workbench.test.tsx",
      "apps/desktop/test/renderer/task-resource-status.test.tsx",
      "apps/desktop/test/renderer/theme-provider.test.tsx",
      "apps/desktop/test/renderer/workspace-context-panel.test.tsx",
      "apps/desktop/test/renderer/workspace-navigation.test.tsx",
      "apps/desktop/test/renderer/workspace-shell.test.tsx",
      "apps/desktop/test/renderer/workspace-state.test.ts",
      "apps/desktop/test/template-entry.test.tsx",
      "apps/desktop/test/update-status.test.tsx",
      "apps/desktop/test/voice-select.test.tsx",
    ]);
    expect(desktopWorkflowsCoverageConfig.test?.coverage?.reporter).toEqual([
      "text",
      "json",
      "json-summary",
    ]);
    expect(desktopWorkflowsCoverageConfig.test?.coverage?.reportsDirectory).toBe(
      "coverage/desktop-workflows",
    );
    expect(desktopWorkflowsCoverageConfig.test?.testTimeout).toBe(20_000);
  });

  it("runs the exact nine local phases and writes candidate-bound evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-desktop-workflows-gate-"));
    roots.push(root);
    const evidencePath = join(root, "gate.json");
    const candidate = "a".repeat(40);
    const calls: string[][] = [];
    let tick = 0;

    const result = await runDesktopWorkflowsGate({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(DESKTOP_WORKFLOWS_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "full-vitest",
      "renderer-coverage",
      "build",
      "electron-e2e",
      "responsive-layout",
      "package-smoke",
      "production-scan",
    ]);
    expect(calls).toEqual(DESKTOP_WORKFLOWS_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [
        command,
        ...args,
      ],
    ));
    expect(calls[5]).toEqual([
      "pnpm",
      "playwright",
      "test",
      "tests/e2e/localization-template.electron.spec.ts",
      "tests/e2e/batch-create.electron.spec.ts",
      "tests/e2e/history-workbench.electron.spec.ts",
      "--workers=1",
    ]);
    expect(calls[7]).toEqual(["pnpm", "package:current"]);
    expect(calls[8]).toEqual(["pnpm", "desktop-workflows:scan"]);
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /\bgh\b|git\s+push|workflow[_ -]?dispatch|curl|wget|https?:\/\//iu,
    );
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "desktop-workflows",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(9);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
    expect((await readdir(dirname(evidencePath))).filter((entry) =>
      entry.endsWith(".tmp")
    )).toEqual([]);
    if (process.platform !== "win32") {
      expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("stops on first failure and never treats partial evidence as a pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-desktop-workflows-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runDesktopWorkflowsGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 4 ? 17 : 0,
    });

    expect(calls).toBe(4);
    expect(result).toMatchObject({
      local_status: "LOCAL_FAIL",
      phases: [
        { status: "PASS" },
        { status: "PASS" },
        { status: "PASS" },
        { exit_code: 17, status: "FAIL" },
      ],
    });
    expect(JSON.parse(await readFile(join(root, "gate.json"), "utf8")))
      .toMatchObject({ local_status: "LOCAL_FAIL" });
  });

  it("stops before production scan when current-target packaging fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-desktop-workflows-gate-"));
    roots.push(root);
    const calls: string[][] = [];

    const result = await runDesktopWorkflowsGate({
      evidencePath: join(root, "gate.json"),
      inspectCandidate: async () => ({ candidate: "e".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return args[0] === "package:current" ? 23 : 0;
      },
    });

    expect(calls.at(-1)).toEqual(["pnpm", "package:current"]);
    expect(calls.some((call) => call.join(" ") === "pnpm desktop-workflows:scan")).toBe(false);
    expect(result).toMatchObject({
      local_status: "LOCAL_FAIL",
      phases: expect.arrayContaining([{
        args: ["package:current"],
        command: "pnpm",
        duration_ms: 0,
        exit_code: 23,
        id: "package-smoke",
        status: "FAIL",
      }]),
    });
    expect(result.phases).toHaveLength(8);
  });

  it("rejects dirty and malformed candidates before running a phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-desktop-workflows-gate-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runDesktopWorkflowsGate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runDesktopWorkflowsGate({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the exact SHA path, shell-free spawn, and one literal pass marker", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-desktop-workflows-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);
    await runDesktopWorkflowsGate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    expect(JSON.parse(await readFile(join(
      root,
      "test-results",
      "desktop-workflows",
      candidate,
      "local",
      "gate.json",
    ), "utf8"))).toMatchObject({ candidate, gate: "desktop-workflows" });
    const source = await readFile(
      join(repositoryRoot, "scripts", "quality", "desktop-workflows", "check.mjs"),
      "utf8",
    );
    const entrypoint = await readFile(
      join(repositoryRoot, "scripts", "run-desktop-workflows-gate.mjs"),
      "utf8",
    );
    expect(source).toMatch(/spawn\([\s\S]*?shell:\s*false/u);
    expect(source).toMatch(/writeFile\([\s\S]*?mode:\s*0o600/u);
    expect(source).toMatch(/rename\(temporary, path\)/u);
    expect(entrypoint.match(/DESKTOP_WORKFLOWS_GATE_LOCAL_PASS phases=10/gu)).toHaveLength(1);
    expect(entrypoint).not.toContain("DESKTOP_WORKFLOWS_GATE_LOCAL_FAIL");
  });
});

describe("Desktop Workflows consolidated production scan", () => {
  it("accepts the schema-validated Agent envelope through the inherited ProviderVerification boundary", async () => {
    await expect(scanDesktopWorkflowsProductionSources(repositoryRoot, {
      scanBaseline: async () => {
        const path = "apps/desktop/src/preload/agent-api.ts";
        assertNoProviderVerificationSourceMaterial(
          path,
          await readFile(join(repositoryRoot, path)),
        );
        return "pass";
      },
    })).resolves.toBe("pass");
  });

  it.each([
    {
      file: "apps/desktop/src/renderer/src/localization/catalogs.ts",
      label: "missing Chinese catalog key",
      expectedError: "Desktop Workflows English and Chinese catalog parity is invalid",
      mutate: (source: string) => mutateAfter(
        source,
        "export const zhCN",
        '  "app.label": "onePix 工作台",\n',
        "",
      ),
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "hard-coded Renderer copy",
      expectedError: /Desktop Workflows hard-coded (?:accessible|visible) Renderer copy:/u,
      mutate: (source: string) => `${source}\nexport const Injected = () => <p aria-label="Injected label">Injected copy</p>;\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "unreviewed option copy",
      expectedError: "Desktop Workflows hard-coded visible Renderer copy: apps/desktop/src/renderer/src/App.tsx",
      mutate: (source: string) => `${source}\nexport const InjectedOption = () => <select><option>Injected shortcut</option></select>;\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "protocol option text outside an option",
      expectedError: "Desktop Workflows hard-coded visible Renderer copy: apps/desktop/src/renderer/src/App.tsx",
      mutate: (source: string) => `${source}\nexport const InjectedProtocol = () => <p>Enter</p>;\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/localization/core.ts",
      label: "fourth locale preference",
      expectedError: "Desktop Workflows locale preferences must remain exactly system, en-US, zh-CN",
      mutate: (source: string) => source.replace(
        '  "zh-CN",\n]);',
        '  "zh-CN",\n  "fr-FR",\n]);',
      ),
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "duplicate Assets band",
      expectedError: "Desktop Workflows route surfaces changed outside the reviewed workspace",
      mutate: duplicateMaterialWorkbench,
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "generic Renderer path authority",
      expectedError: "Desktop Workflows generic IPC or path authority reached Renderer",
      mutate: (source: string) => `${source}\nvoid window.showOpenFilePicker();\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx",
      label: "aggregate contracts in Renderer runtime",
      expectedError: "Desktop Workflows aggregate contracts reached Renderer runtime",
      mutate: (source: string) =>
        `${source}\nimport { historyListQuerySchema } from "@onepix/contracts";\nvoid historyListQuerySchema;\n`,
    },
    {
      file: "apps/desktop/src/main/index.ts",
      label: "second production Renderer window",
      expectedError: "Desktop Workflows production BrowserWindow construction changed",
      mutate: (source: string) => `${source}\nnew BrowserWindow({});\n`,
    },
    {
      file: "apps/desktop/src/utility/runtime.ts",
      label: "Python production runtime",
      expectedError: "Desktop Workflows Python production runtime detected",
      mutate: (source: string) => `${source}\nspawn("python3", ["worker.py"]);\n`,
    },
    {
      file: "pnpm-workspace.yaml",
      label: "allowBuilds expansion",
      expectedError: "Desktop Workflows workspace allowBuilds changed",
      mutate: (source: string) => source.replace("allowBuilds:\n", "allowBuilds:\n  sharp: true\n"),
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "History Preload method expansion",
      expectedError: "Desktop Workflows History Preload method count changed",
      mutate: (source: string) => source.replace(
        "  history: {\n    deleteTask(",
        "  history: {\n    openPath(): Promise<void>;\n    deleteTask(",
      ),
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "Batch Preload method expansion",
      expectedError: "Desktop Workflows Batch Preload method count changed",
      mutate: (source: string) => source.replace(
        "  batch: {\n    start(",
        "  batch: {\n    resume(): Promise<void>;\n    start(",
      ),
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "Task Resources Preload method expansion",
      expectedError: "Desktop Workflows Task Resources Preload method count changed",
      mutate: (source: string) => source.replace(
        "  taskResources: {\n    settings(",
        "  taskResources: {\n    openPath(): Promise<void>;\n    settings(",
      ),
    },
  ])("rejects $label", async ({ file, mutate, expectedError }) => {
    const target = join(repositoryRoot, file);
    const original = await readFile(target, "utf8");
    const mutation = mutate(original);
    expect(mutation).not.toBe(original);
    await expect(scanDesktopWorkflowsProductionSources(repositoryRoot, {
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        return path === target ? mutation : source;
      },
      scanBaseline: async () => "pass",
    })).rejects.toThrow(expectedError);
  });

  it("registers local-only gate and scan commands", async () => {
    const packageJson = JSON.parse(await readFile(
      join(repositoryRoot, "package.json"),
      "utf8",
    )) as { scripts?: Record<string, string> };
    expect(packageJson.scripts?.["desktop-workflows:gate"]).toBe(
      "node scripts/run-desktop-workflows-gate.mjs",
    );
    expect(packageJson.scripts?.["desktop-workflows:scan"]).toBe(
      "node scripts/run-desktop-workflows-production-scan.mjs",
    );
  });
});

function mutateAfter(
  source: string,
  marker: string,
  search: string,
  replacement: string,
): string {
  const index = source.indexOf(marker);
  if (index < 0) return source;
  return source.slice(0, index) +
    source.slice(index).replace(search, replacement);
}

function duplicateMaterialWorkbench(source: string): string {
  const block = source.match(/\n      <MaterialWorkbench[\s\S]*?\n      \/>/u)?.[0];
  return block === undefined ? source : source.replace(block, `<>${block}${block}</>`);
}

describe("Desktop Workflows catalog parity", () => {
  it("accepts identical catalog key sets in a different declaration order", () => {
    expect(() => assertCatalogs(
      catalogParityFixture(["alpha", "beta"], ["beta", "alpha"]),
      "catalog-parity-control.ts",
    )).not.toThrow();
  });

  it("accepts the exact current immutable catalog key sets", async () => {
    const path = join(repositoryRoot, "apps/desktop/src/renderer/src/localization/catalogs.ts");
    const source = await readFile(path, "utf8");
    expect(() => assertCatalogs(source, path)).not.toThrow();
  });

  it.each([
    { label: "duplicate English key", english: ["alpha", "alpha", "beta"], chinese: ["alpha", "beta"], locales: ["en-US", "zh-CN"] },
    { label: "duplicate Chinese key", english: ["alpha", "beta"], chinese: ["alpha", "beta", "beta"], locales: ["en-US", "zh-CN"] },
    { label: "missing English key", english: ["alpha"], chinese: ["alpha", "beta"], locales: ["en-US", "zh-CN"] },
    { label: "missing Chinese key", english: ["alpha", "beta"], chinese: ["alpha"], locales: ["en-US", "zh-CN"] },
    { label: "extra English key", english: ["alpha", "beta", "gamma"], chinese: ["alpha", "beta"], locales: ["en-US", "zh-CN"] },
    { label: "extra Chinese key", english: ["alpha", "beta"], chinese: ["alpha", "beta", "gamma"], locales: ["en-US", "zh-CN"] },
    { label: "extra locale key", english: ["alpha", "beta"], chinese: ["alpha", "beta"], locales: ["en-US", "zh-CN", "fr-FR"] },
    { label: "missing locale key", english: ["alpha", "beta"], chinese: ["alpha", "beta"], locales: ["en-US"] },
    { label: "duplicate locale key", english: ["alpha", "beta"], chinese: ["alpha", "beta"], locales: ["en-US", "zh-CN", "zh-CN"] },
    { label: "unsupported locale key", english: ["alpha", "beta"], chinese: ["alpha", "beta"], locales: ["en-US", "fr-FR"] },
    { label: "changed locale key order", english: ["alpha", "beta"], chinese: ["alpha", "beta"], locales: ["zh-CN", "en-US"] },
  ])("rejects $label", ({ english, chinese, locales }) => {
    expect(() => assertCatalogs(
      catalogParityFixture(english, chinese, locales),
      "catalog-parity-control.ts",
    )).toThrow("Desktop Workflows English and Chinese catalog parity is invalid");
  });
});

function catalogParityFixture(
  english: readonly string[],
  chinese: readonly string[],
  locales: readonly string[] = ["en-US", "zh-CN"],
): string {
  const properties = (keys: readonly string[]) => keys
    .map((key) => `${JSON.stringify(key)}: "fixture"`).join(",");
  return `export const enUS = Object.freeze({${properties(english)}});
` +
    `export const zhCN = Object.freeze({${properties(chinese)}});
` +
    `export const messageCatalogs = Object.freeze({${properties(locales)}});
`;
}
