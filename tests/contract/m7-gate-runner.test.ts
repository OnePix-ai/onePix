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

// @ts-expect-error Executable gate runner intentionally has no declaration file.
import { M7_GATE_PHASES, runM7Gate } from "../../scripts/m7/check.mjs";
// @ts-expect-error Executable production scan intentionally has no declaration file.
import { scanM7ProductionSources } from "../../scripts/run-m7-production-scan.mjs";
// @ts-expect-error Executable inherited production policy intentionally has no declaration file.
import { assertNoProviderVerificationSourceMaterial } from "../../scripts/run-provider-verification-tests.runtime.mjs";

const roots: string[] = [];
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("M7 local candidate gate", () => {
  it("runs the exact ten local phases and writes candidate-bound evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7-gate-"));
    roots.push(root);
    const evidencePath = join(root, "gate.json");
    const candidate = "a".repeat(40);
    const calls: string[][] = [];
    let tick = 0;

    const result = await runM7Gate({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(M7_GATE_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "full-vitest",
      "renderer-coverage",
      "legacy-compatibility",
      "build",
      "electron-e2e",
      "responsive-layout",
      "package-smoke",
      "production-scan",
    ]);
    expect(calls).toEqual(M7_GATE_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [
        command,
        ...args,
      ],
    ));
    expect(calls[6]).toEqual([
      "pnpm",
      "playwright",
      "test",
      "tests/e2e/localization-template.electron.spec.ts",
      "tests/e2e/batch-create.electron.spec.ts",
      "tests/e2e/history-workbench.electron.spec.ts",
      "--workers=1",
    ]);
    expect(calls[8]).toEqual(["pnpm", "package:current"]);
    expect(calls[9]).toEqual(["pnpm", "m7:scan"]);
    expect(calls.map((call) => call.join(" ")).join("\n")).not.toMatch(
      /\bgh\b|git\s+push|workflow[_ -]?dispatch|curl|wget|https?:\/\//iu,
    );
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      gate: "m7",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(10);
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
    const root = await mkdtemp(join(tmpdir(), "onepix-m7-gate-"));
    roots.push(root);
    let calls = 0;

    const result = await runM7Gate({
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
    const root = await mkdtemp(join(tmpdir(), "onepix-m7-gate-"));
    roots.push(root);
    const calls: string[][] = [];

    const result = await runM7Gate({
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
    expect(calls.some((call) => call.join(" ") === "pnpm m7:scan")).toBe(false);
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
    expect(result.phases).toHaveLength(9);
  });

  it("rejects dirty and malformed candidates before running a phase", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7-gate-"));
    roots.push(root);
    let calls = 0;
    const run = async () => {
      calls += 1;
      return 0;
    };

    await expect(runM7Gate({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runM7Gate({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(0);
  });

  it("uses the exact SHA path, shell-free spawn, and one literal pass marker", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m7-gate-"));
    roots.push(root);
    const candidate = "d".repeat(40);
    await runM7Gate({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });

    expect(JSON.parse(await readFile(join(
      root,
      "test-results",
      "m7",
      candidate,
      "local",
      "gate.json",
    ), "utf8"))).toMatchObject({ candidate, gate: "m7" });
    const source = await readFile(
      join(repositoryRoot, "scripts", "m7", "check.mjs"),
      "utf8",
    );
    const entrypoint = await readFile(
      join(repositoryRoot, "scripts", "run-m7-gate.mjs"),
      "utf8",
    );
    expect(source).toMatch(/spawn\([\s\S]*?shell:\s*false/u);
    expect(source).toMatch(/writeFile\([\s\S]*?mode:\s*0o600/u);
    expect(source).toMatch(/rename\(temporary, path\)/u);
    expect(entrypoint.match(/M7_GATE_LOCAL_PASS phases=10/gu)).toHaveLength(1);
    expect(entrypoint).not.toContain("M7_GATE_LOCAL_FAIL");
  });
});

describe("M7 consolidated production scan", () => {
  it("accepts the schema-validated Agent envelope through the inherited ProviderVerification boundary", async () => {
    await expect(scanM7ProductionSources(repositoryRoot, {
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
      mutate: (source: string) => `${source}\nexport const Injected = () => <p aria-label="Injected label">Injected copy</p>;\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/localization/core.ts",
      label: "fourth locale preference",
      mutate: (source: string) => source.replace(
        '  "zh-CN",\n]);',
        '  "zh-CN",\n  "fr-FR",\n]);',
      ),
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "duplicate Templates band",
      mutate: duplicateTemplatePreview,
    },
    {
      file: "apps/desktop/src/renderer/src/App.tsx",
      label: "generic Renderer path authority",
      mutate: (source: string) => `${source}\nvoid window.showOpenFilePicker();\n`,
    },
    {
      file: "apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx",
      label: "aggregate contracts in Renderer runtime",
      mutate: (source: string) =>
        `${source}\nimport { historyListQuerySchema } from "@onepix/contracts";\nvoid historyListQuerySchema;\n`,
    },
    {
      file: "apps/desktop/src/main/index.ts",
      label: "second production Renderer window",
      mutate: (source: string) => `${source}\nnew BrowserWindow({});\n`,
    },
    {
      file: "apps/desktop/src/utility/runtime.ts",
      label: "Python production runtime",
      mutate: (source: string) => `${source}\nspawn("python3", ["worker.py"]);\n`,
    },
    {
      file: "pnpm-workspace.yaml",
      label: "allowBuilds expansion",
      mutate: (source: string) => `${source}  sharp: true\n`,
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "History Preload method expansion",
      mutate: (source: string) => source.replace(
        "  history: {\n    deleteTask(",
        "  history: {\n    openPath(): Promise<void>;\n    deleteTask(",
      ),
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "Batch Preload method expansion",
      mutate: (source: string) => source.replace(
        "  batch: {\n    start(",
        "  batch: {\n    resume(): Promise<void>;\n    start(",
      ),
    },
  ])("rejects $label", async ({ file, mutate }) => {
    const target = join(repositoryRoot, file);
    await expect(scanM7ProductionSources(repositoryRoot, {
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        return path === target ? mutate(source) : source;
      },
      scanBaseline: async () => "pass",
    })).rejects.toThrow(/M7/u);
  });

  it("registers local-only gate and scan commands", async () => {
    const packageJson = JSON.parse(await readFile(
      join(repositoryRoot, "package.json"),
      "utf8",
    )) as { scripts?: Record<string, string> };
    expect(packageJson.scripts?.["m7:gate"]).toBe(
      "node scripts/run-m7-gate.mjs",
    );
    expect(packageJson.scripts?.["m7:scan"]).toBe(
      "node scripts/run-m7-production-scan.mjs",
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

function duplicateTemplatePreview(source: string): string {
  const block = source.match(/\n      <TemplatePreview[\s\S]*?\n      \/>/u)?.[0];
  return block === undefined ? source : source.replace(block, `${block}${block}`);
}
