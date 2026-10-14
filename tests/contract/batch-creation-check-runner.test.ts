import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable check runner intentionally has no declaration file.
import { BATCH_CREATION_CHECK_PHASES, runBatchCreationCheck } from "../../scripts/quality/batch-creation/check.mjs";
// @ts-expect-error Executable production scan intentionally has no declaration file.
import { scanBatchCreationProductionSources } from "../../scripts/run-batch-creation-production-scan.mjs";

const roots: string[] = [];
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

describe("Batch Creation local completion check", () => {
  it("runs the exact seven local phases and writes atomic candidate evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-batch-creation-check-"));
    roots.push(root);
    const evidencePath = join(root, "check.json");
    const calls: string[][] = [];
    const candidate = "a".repeat(40);
    let tick = 0;

    const result = await runBatchCreationCheck({
      evidencePath,
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
      repositoryRoot: root,
      run: async (command: string, args: readonly string[]) => {
        calls.push([command, ...args]);
        return 0;
      },
    });

    expect(BATCH_CREATION_CHECK_PHASES.map(({ id }: { id: string }) => id)).toEqual([
      "formatting",
      "typecheck",
      "focused-vitest",
      "build",
      "electron-e2e",
      "responsive-layout",
      "production-scan",
    ]);
    expect(calls).toEqual(BATCH_CREATION_CHECK_PHASES.map(
      ({ command, args }: { command: string; args: readonly string[] }) => [
        command,
        ...args,
      ],
    ));
    const commands = calls.map((call) => call.join(" ")).join("\n");
    expect(commands).toContain(
      "tests/e2e/batch-create.electron.spec.ts tests/e2e/history-workbench.electron.spec.ts --workers=1",
    );
    expect(commands).not.toMatch(
      /\bgh\b|git\s+push|workflow[_ -]?dispatch|package:current|package-smoke|curl|wget|https?:\/\//iu,
    );
    expect(result.local_status).toBe("LOCAL_PASS");
    const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
    expect(evidence).toMatchObject({
      candidate,
      check: "batch-creation",
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(evidence.phases).toHaveLength(7);
    expect(evidence.phases.every(({ status }: { status: string }) => status === "PASS"))
      .toBe(true);
    expect((await readdir(dirname(evidencePath))).filter((entry) =>
      entry.endsWith(".tmp")
    )).toEqual([]);
    if (process.platform !== "win32") {
      expect((await stat(evidencePath)).mode & 0o777).toBe(0o600);
    }
  });

  it("stops at the first failure and rejects dirty or malformed candidates", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-batch-creation-check-"));
    roots.push(root);
    let calls = 0;
    const result = await runBatchCreationCheck({
      evidencePath: join(root, "check.json"),
      inspectCandidate: async () => ({ candidate: "b".repeat(40), clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => ++calls === 4 ? 7 : 0,
    });
    expect(calls).toBe(4);
    expect(result).toMatchObject({
      local_status: "LOCAL_FAIL",
      phases: [
        { status: "PASS" },
        { status: "PASS" },
        { status: "PASS" },
        { exit_code: 7, status: "FAIL" },
      ],
    });

    const run = async () => {
      calls += 1;
      return 0;
    };
    const callsBeforeInvalid = calls;
    await expect(runBatchCreationCheck({
      inspectCandidate: async () => ({ candidate: "c".repeat(40), clean: false }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("clean committed candidate");
    await expect(runBatchCreationCheck({
      inspectCandidate: async () => ({ candidate: "not-a-commit", clean: true }),
      repositoryRoot: root,
      run,
    })).rejects.toThrow("candidate is invalid");
    expect(calls).toBe(callsBeforeInvalid);
  });

  it("binds default evidence to clean HEAD and uses shell-free atomic execution", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-batch-creation-check-"));
    roots.push(root);
    const candidate = "d".repeat(40);
    await runBatchCreationCheck({
      inspectCandidate: async () => ({ candidate, clean: true }),
      now: () => new Date("2026-08-04T00:00:00.000Z"),
      repositoryRoot: root,
      run: async () => 0,
    });
    expect(JSON.parse(await readFile(join(
      root,
      "test-results",
      "batch-creation",
      candidate,
      "local",
      "check.json",
    ), "utf8"))).toMatchObject({ candidate, check: "batch-creation" });

    const source = await readFile(
      join(repositoryRoot, "scripts", "quality", "batch-creation", "check.mjs"),
      "utf8",
    );
    const entrypoint = await readFile(
      join(repositoryRoot, "scripts", "run-batch-creation-check.mjs"),
      "utf8",
    );
    expect(source).toMatch(/spawn\([\s\S]*?shell:\s*false/u);
    expect(source).toMatch(/writeFile\([\s\S]*?mode:\s*0o600/u);
    expect(source).toMatch(/rename\(temporary, path\)/u);
    expect(entrypoint).toContain("BATCH_CREATION_CHECK_LOCAL_PASS phases=7");
    expect(entrypoint).not.toContain("BATCH_CREATION_CHECK_LOCAL_FAIL");
  });
});

describe("Batch Creation production scan", () => {
  it("accepts the production Batch ownership and packaged fixture boundary", async () => {
    await expect(scanBatchCreationProductionSources(repositoryRoot, {
      scanBaseline: async () => "pass",
    })).resolves.toBe("pass");
  });

  it.each([
    {
      file: "apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx",
      label: "Renderer orchestration",
      message: "Renderer Batch orchestration",
      mutate: (source: string) => `${source}\nfor (;;) { await api.task.start(taskId, request); }\n`,
    },
    {
      file: "apps/desktop/src/main/ipc-handlers.ts",
      label: "non-Utility ownership",
      message: "non-Utility production Batch ownership",
      mutate: (source: string) => `${source}\ncreateBatchUseCase({});\n`,
    },
    {
      file: "apps/desktop/src/preload/api.ts",
      label: "Preload methods",
      message: "exactly three Batch methods",
      mutate: (source: string) => source.replace(
        "    start(\n      input:",
        "    resume(): Promise<void>;\n    start(\n      input:",
      ),
    },
    {
      file: "packages/node-engine/src/internal/utility/assembly.ts",
      label: "fixture guard",
      message: "packaged Batch fixture guard",
      mutate: (source: string) => source.replace(
        "const batchFixtureSetting = readUtilityBatchFixtureSetting(\n  executionMode,\n  process.env.ONEPIX_E2E_TEST_MODE,",
        "const batchFixtureSetting = readUtilityBatchFixtureSetting(\n  executionMode,\n  undefined,",
      ),
    },
    {
      file: "packages/contracts/src/batch.ts",
      label: "activity projection",
      message: "Batch activity exposes",
      mutate: (source: string) => source.replace(
        "  batch_id: taskIdSchema,",
        "  batch_id: taskIdSchema,\n  output: z.unknown(),",
      ),
    },
    {
      file: "apps/desktop/src/utility/batch/service.ts",
      label: "Python runtime",
      message: "Python runtime reached",
      mutate: (source: string) => `${source}\nspawn("python3", ["worker.py"]);\n`,
    },
    {
      file: "packages/node-engine/src/internal/utility/assembly.ts",
      label: "non-owner Node engine orchestration",
      message: "non-Utility production Batch ownership",
      mutate: (source: string) => source + "\ncreateBatchUseCase({});\n",
    },
    {
      file: "packages/node-engine/src/internal/utility/batch/service.ts",
      label: "canonical Python runtime",
      message: "Python runtime reached",
      mutate: (source: string) => source + '\nspawn("python3", ["worker.py"]);\n',
    },
    {
      file: "pnpm-workspace.yaml",
      label: "allowBuilds",
      message: "workspace allowBuilds changed",
      mutate: (source: string) => source.replace(
        /^allowBuilds:\n/mu,
        "allowBuilds:\n  sharp: true\n",
      ),
    },
  ])("rejects $label", async ({ file, mutate, message }) => {
    const target = join(repositoryRoot, file);
    await expect(scanBatchCreationProductionSources(repositoryRoot, {
      readText: async (path: string) => {
        const source = await readFile(path, "utf8");
        if (path !== target) return source;
        const changed = mutate(source);
        expect(changed).not.toBe(source);
        return changed;
      },
      scanBaseline: async () => "pass",
    })).rejects.toThrow(message);
  });

  it("keeps the scan and local check commands local-only", async () => {
    const packageJson = JSON.parse(await readFile(
      join(repositoryRoot, "package.json"),
      "utf8",
    )) as { scripts?: Record<string, string> };
    expect(packageJson.scripts?.["batch-creation:check"]).toBe(
      "node scripts/run-batch-creation-check.mjs",
    );
    expect(packageJson.scripts?.["batch-creation:scan"]).toBe(
      "node scripts/run-batch-creation-production-scan.mjs",
    );
    expect(relative(
      repositoryRoot,
      join(repositoryRoot, "scripts", "quality", "batch-creation"),
    )).toBe(join("scripts", "quality", "batch-creation"));
  });
});
