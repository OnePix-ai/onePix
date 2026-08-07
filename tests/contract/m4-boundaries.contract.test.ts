import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import {
  batchCreateInputSchema,
  createStandardInput,
  standardDraftInputSchema,
} from "@onepix/application";
import {
  pipelineCheckpointSchema,
  pipelineStages,
  templateBundleRefSchema,
} from "@onepix/domain";
import {
  imageGenerationRequestSchema,
  workflowSubmissionSchema,
} from "@onepix/model-ports";
import { createStandardDefinition } from "@onepix/pipelines";
import {
  ipcChannels,
  ipcContract,
  projectTaskActivity,
} from "@onepix/contracts";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M4_TESTS, runM4Tests } from "../../scripts/run-m4-tests.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M4_COVERAGE_ARGS, runM4Coverage } from "../../scripts/run-m4-coverage.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M4_CANONICAL_COMMANDS, parseCanonicalArgs, runM4Canonical, writeJsonAtomic } from "../../scripts/run-m4-canonical.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { runM4Repeat, validateM4AttemptEvidence } from "../../scripts/run-m4-repeat.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { resolvePnpmInvocation } from "../../scripts/m4-process.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { preparePythonReferenceSnapshot, verifyPythonSnapshot } from "../../scripts/run-m4-canonical.mjs";

const candidate = "a".repeat(40);
const roots: string[] = [];
const template = templateBundleRefSchema.parse({
  digest: "b".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const taskId = "task_01j00000000000000000000000";

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

async function temporaryRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-m4-boundary-"));
  roots.push(root);
  return root;
}

function git(options: {
  readonly candidateAfter?: string;
  readonly candidateChangeAt?: number;
  readonly dirty?: string;
  readonly dirtyAfter?: string;
} = {}) {
  let candidateReads = 0;
  let statusReads = 0;
  return async (args: readonly string[]): Promise<string> => {
    const command = args.join(" ");
    if (command === "rev-parse HEAD") {
      candidateReads += 1;
      return options.candidateAfter !== undefined &&
          candidateReads >= (options.candidateChangeAt ?? 2)
        ? options.candidateAfter
        : candidate;
    }
    if (command === "status --porcelain --untracked-files=no") {
      statusReads += 1;
      return statusReads === 1
        ? options.dirty ?? ""
        : options.dirtyAfter ?? options.dirty ?? "";
    }
    throw new Error(`Unexpected git command: ${command}`);
  };
}

function canonicalDependencies(repositoryRoot: string, overrides: {
  readonly candidateAfter?: string;
  readonly candidateChangeAt?: number;
  readonly dirty?: string;
  readonly dirtyAfter?: string;
  readonly exitCode?: number;
} = {}) {
  let tick = 0;
  return {
    arch: "arm64",
    clock: {
      now: () => new Date(`2026-07-28T00:00:${String(tick++).padStart(2, "0")}.000Z`),
    },
    execute: async (
      executable: string,
      args: readonly string[],
      options: { readonly env: NodeJS.ProcessEnv; readonly shell: false },
    ) => {
      expect(options.shell).toBe(false);
      return {
        exitCode: overrides.exitCode ?? 0,
        output: `$ ${executable} ${args.join(" ")}\nPASS\n`,
      };
    },
    git: git(overrides),
    goldenIdentity: async () => ({
      fixtureCatalogSha256: "c".repeat(64),
      goldenIndexSha256: "d".repeat(64),
    }),
    platform: "darwin",
    pythonIdentity: async () => ({
      commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
      implementation: "python-0.3.0",
      snapshot: "fixture-snapshot",
      sourceTreeSha256: "e".repeat(64),
      verifiedFiles: 1,
    }),
    readAudit: async () => [{ kind: "ready", pid: 1 }],
    repositoryRoot,
    runId: () => "run-fixture-0001",
    versions: async () => ({ node: "v24.4.1", pnpm: "11.7.0" }),
  };
}

describe("M4 version, ownership, and architecture boundaries", () => {
  it("locks Standard, Batch, Model, and IPC schemas to version 1", () => {
    expect(
      standardDraftInputSchema.parse({
        mode: "fixed",
        schema_version: 1,
        text: "Versioned.",
      }).schema_version,
    ).toBe(1);
    expect(() =>
      standardDraftInputSchema.parse({
        mode: "fixed",
        schema_version: 2,
        text: "Versioned.",
      }),
    ).toThrow();
    expect(
      batchCreateInputSchema.parse({
        configuration: {
          visual: { model_id: "fixture", provider_id: "deterministic" },
        },
        schema_version: 1,
        topics: ["One"],
      }).schema_version,
    ).toBe(1);
    expect(
      imageGenerationRequestSchema.parse({
        correlation_id: "correlation_01j00000000000000000000000",
        height: 1920,
        inputs: [],
        parameters: {},
        prompt: "Prompt",
        selection: { model_id: "fixture", provider_id: "deterministic" },
        task_id: taskId,
        width: 1080,
      }).task_id,
    ).toBe(taskId);
    expect(
      ipcContract[ipcChannels.taskStart].request.parse({
        input: {
          input: {},
          pipeline_id: "standard",
          pipeline_version: "1.0.0",
          schema_version: 1,
        },
        task_id: taskId,
      }).input.schema_version,
    ).toBe(1);
  });

  it("enforces task ownership and opaque external references", () => {
    expect(() =>
      workflowSubmissionSchema.parse({
        adapter: { id: "deterministic", version: "1.0.0" },
        external_task_ref: "https://provider.invalid/jobs/secret",
        schema_version: 1,
        submitted_at: "2026-07-28T00:00:00.000Z",
      }),
    ).toThrow();
    expect(() =>
      pipelineCheckpointSchema.parse({
        completed_stage: "produce_assets",
        context: {},
        external_task_refs: {
          "frame.0.image": "job_fixture_01",
        },
        next_stage: "post_production",
        pipeline_id: "standard",
        pipeline_version: "1.0.0",
        request_sha256: "a".repeat(64),
        schema_version: 1,
        task_id: "task_01j00000000000000000000001",
        updated_at: "2026-07-28T00:00:00.000Z",
      }),
    ).not.toThrow();

    const input = createStandardInput(
      {
        execution: { runninghub_concurrency: 8 },
        mode: "fixed",
        schema_version: 1,
        text: "Owned.",
      },
      { defaultTemplate: template },
    );
    expect(input.execution.runninghub_concurrency).toBe(8);
    expect(() =>
      createStandardInput(
        {
          execution: { runninghub_concurrency: 9 },
          mode: "fixed",
          schema_version: 1,
          text: "Owned.",
        },
        { defaultTemplate: template },
      ),
    ).toThrow();
  });

  it("locks standard@1.0.0, all eight stages, and the pre-terminal 0.99 ceiling", () => {
    const definition = createStandardDefinition();
    expect({ id: definition.id, version: definition.version }).toEqual({
      id: "standard",
      version: "1.0.0",
    });
    expect(definition.steps.map(({ id }) => id)).toEqual(pipelineStages);
    expect(pipelineStages).toHaveLength(8);

    const projected = projectTaskActivity({
      detail: "still running",
      progress: 1,
      schema_version: 1,
      sequence: 1,
      stage: "finalize",
      timestamp: "2026-07-28T00:00:00.000Z",
      type: "stage.progress",
    });
    expect(projected).toMatchObject({
      event_type: "progress",
      progress: 0.99,
      stage: "finalize",
    });
  });

  it("keeps deterministic pipeline ownership free of Electron, React, Agent, and provider SDK imports", async () => {
    const rootsToScan = [
      "packages/application/src/standard",
      "packages/application/src/batch",
      "packages/model-ports/src/generation",
      "packages/pipelines/src/standard",
    ];
    const sources: string[] = [];
    for (const root of rootsToScan) {
      for (const path of await sourceFiles(root)) {
        sources.push(await readFile(path, "utf8"));
      }
    }
    expect(sources.join("\n")).not.toMatch(
      /from\s+["'](?:electron|react|@onepix\/agent-contracts|@onepix\/tools|replicate|openai|runninghub-sdk)["']/u,
    );
  });

  it("keeps workflow provider identity in Utility composition and packages only approved workflow assets", async () => {
    const runtime = await readFile("apps/desktop/src/utility/runtime.ts", "utf8");
    const visual = await readFile(
      "apps/desktop/src/utility/standard/visual-service.ts",
      "utf8",
    );
    const services = await readFile(
      "apps/desktop/src/utility/standard/services.ts",
      "utf8",
    );
    expect(`${runtime}\n${visual}`).not.toMatch(/comfyui|runninghub/iu);
    expect(services).toContain(
      "lease.resolveWorkflow(selection, workflow.workflow_id)",
    );

    const packaging = await readFile("electron-builder.yml", "utf8");
    expect(packaging).toContain("- from: ../../resources/workflows");
    expect(packaging).toContain("- manifest.json");
    expect(packaging).toContain("- compiled/catalog.json");
    expect(packaging).toContain("- compiled/comfyui/*.json");
    expect(packaging).toContain("- compiled/runninghub/*.json");
    expect(packaging).not.toContain("source/runninghub");
    expect(packaging).not.toContain("source/selfhost");

    const rendererSources: string[] = [];
    for (const path of await sourceFiles("apps/desktop/src/renderer")) {
      rendererSources.push(await readFile(path, "utf8"));
    }
    expect(rendererSources.join("\n")).not.toMatch(
      /remote_workflow_ref|"class_type"|"kind"\s*:\s*"comfyui"/u,
    );
  });
});

describe("M4 focused runner", () => {
  it("uses Node plus the resolved pnpm CLI on Windows without a shell", () => {
    expect(resolvePnpmInvocation(["exec", "vitest"], {
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      npmExecPath: "C:\\pnpm\\bin\\pnpm.cjs",
      platform: "win32",
    })).toEqual({
      args: ["C:\\pnpm\\bin\\pnpm.cjs", "exec", "vitest"],
      executable: "C:\\Program Files\\nodejs\\node.exe",
    });
  });

  it("keeps every M4 runner free of Windows command shims", async () => {
    for (const path of [
      "scripts/run-m4-tests.mjs",
      "scripts/run-m4-coverage.mjs",
      "scripts/run-m4-canonical.mjs",
      "scripts/run-m4-repeat.mjs",
    ]) {
      expect(await readFile(path, "utf8")).not.toContain("pnpm.cmd");
    }
  });

  it("freezes the exact reviewed test path list and spawns pnpm without a shell", async () => {
    expect(M4_TESTS).toEqual([
      "packages/application/test/capability.test.ts",
      "packages/application/test/standard-contracts.test.ts",
      "packages/application/test/batch-create.test.ts",
      "packages/model-ports/test/generation.test.ts",
      "packages/pipelines/test/pipeline-recovery.test.ts",
      "packages/pipelines/test/standard-context.test.ts",
      "packages/pipelines/test/standard-planning-stages.test.ts",
      "packages/pipelines/test/standard-scheduler.test.ts",
      "packages/pipelines/test/standard-produce-assets.test.ts",
      "packages/pipelines/test/standard-post-production.test.ts",
      "packages/pipelines/test/standard-definition.test.ts",
      "packages/media/test/planning.test.ts",
      "packages/media/test/media-executor.test.ts",
      "packages/persistence/test/task-resource-store.test.ts",
      "packages/contracts/test/ipc.test.ts",
      "apps/desktop/test/template-render-service.test.ts",
      "apps/desktop/test/frame-render-service.test.ts",
      "apps/desktop/test/standard-services.test.ts",
      "apps/desktop/test/playback-protocol.test.ts",
      "apps/desktop/test/resource-import-service.test.ts",
      "apps/desktop/test/ipc-handlers.test.ts",
      "apps/desktop/test/preload-api.test.ts",
      "apps/desktop/test/renderer-app.test.tsx",
      "tests/contract/m4-standard-golden.contract.test.ts",
      "tests/contract/m4-boundaries.contract.test.ts",
      "tests/contract/m4-network-denial.contract.test.ts",
      "tests/integration/standard-media.test.ts",
    ]);
    expect(Object.isFrozen(M4_TESTS)).toBe(true);
    const calls: unknown[] = [];
    await expect(
      runM4Tests({
        execute: async (
          executable: string,
          args: readonly string[],
          options: { readonly shell: false },
        ) => {
          calls.push({ args, executable, options });
          return 0;
        },
        pnpmInvocation: (args: readonly string[]) => ({
          args: ["C:\\pnpm\\bin\\pnpm.cjs", ...args],
          executable: "C:\\node.exe",
        }),
        readAudit: async () => [{ kind: "ready", pid: 1 }],
      }),
    ).resolves.toBe(0);
    expect(calls).toEqual([
      expect.objectContaining({
        args: [
          "C:\\pnpm\\bin\\pnpm.cjs",
          "exec",
          "vitest",
          "run",
          ...M4_TESTS,
        ],
        executable: "C:\\node.exe",
        options: expect.objectContaining({
          env: expect.objectContaining({
            ONEPIX_M4_NETWORK_AUDIT_FILE: expect.any(String),
          }),
          shell: false,
          stdio: "inherit",
        }),
      }),
    ]);
  });

  it("fails the complete-suite process audit when any patched boundary is reached", async () => {
    await expect(
      runM4Tests({
        execute: async () => 0,
        prepareAudit: async () => undefined,
        readAudit: async () => [
          { kind: "ready", pid: 1 },
          { boundary: "fetch", kind: "attempt", pid: 1 },
        ],
        removeAudit: async () => undefined,
      }),
    ).rejects.toThrow(/external I\/O audit recorded 1 attempt/iu);
  });

  it("fails closed when the process preload does not report readiness", async () => {
    await expect(
      runM4Tests({
        execute: async () => 0,
        prepareAudit: async () => undefined,
        readAudit: async () => [],
        removeAudit: async () => undefined,
      }),
    ).rejects.toThrow(/preload did not report readiness/iu);
  });

  it("runs ownership coverage through the same audited native invocation", async () => {
    const calls: unknown[] = [];
    await expect(runM4Coverage({
      execute: async (executable: string, args: readonly string[], options: unknown) => {
        calls.push({ args, executable, options });
        return 0;
      },
      pnpmInvocation: (args: readonly string[]) => ({
        args: ["C:\\pnpm\\bin\\pnpm.cjs", ...args],
        executable: "C:\\node.exe",
      }),
      readAudit: async () => [{ kind: "ready", pid: 1 }],
    })).resolves.toBe(0);
    expect(M4_COVERAGE_ARGS).toEqual([
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.m4-coverage.config.ts",
    ]);
    expect(calls).toEqual([expect.objectContaining({
      args: ["C:\\pnpm\\bin\\pnpm.cjs", ...M4_COVERAGE_ARGS],
      executable: "C:\\node.exe",
    })]);
  });
});

describe("M4 candidate-bound canonical evidence", () => {
  it("injects the native pnpm resolver for canonical Windows commands", async () => {
    const repositoryRoot = await temporaryRepository();
    const pnpmArgs: Array<readonly string[]> = [];
    const dependencies = canonicalDependencies(repositoryRoot);
    await runM4Canonical({ allowDirty: false }, {
      ...dependencies,
      platform: "win32",
      pnpmInvocation: (args: readonly string[]) => {
        pnpmArgs.push(args);
        return {
          args: ["C:\\pnpm\\bin\\pnpm.cjs", ...args],
          executable: "C:\\node.exe",
        };
      },
    });
    expect(pnpmArgs).toHaveLength(4);
  });

  it("rejects an extra file in the pinned Python snapshot", async () => {
    const root = await temporaryRepository();
    await writeFile(join(root, "expected.py"), "expected\n", "utf8");
    await writeFile(join(root, "sitecustomize.py"), "raise RuntimeError\n", "utf8");
    const expected = Buffer.from("expected\n");
    const header = Buffer.from(`blob ${expected.length}\0`, "utf8");
    const blob = (await import("node:crypto")).createHash("sha1")
      .update(Buffer.concat([header, expected]))
      .digest("hex");

    await expect(
      verifyPythonSnapshot(
        root,
        `100644 blob ${blob}\texpected.py\0`,
      ),
    ).rejects.toThrow(/unexpected path.*sitecustomize\.py/iu);
  });

  it("accepts a valid executable Git blob when Windows loses execute bits", async () => {
    const root = await temporaryRepository();
    const path = join(root, "script.py");
    const expected = Buffer.from("#!/usr/bin/env python\n");
    await writeFile(path, expected);
    await chmod(path, 0o644);
    const header = Buffer.from(`blob ${expected.length}\0`, "utf8");
    const blob = (await import("node:crypto")).createHash("sha1")
      .update(Buffer.concat([header, expected]))
      .digest("hex");
    const tree = `100755 blob ${blob}\tscript.py\0`;

    await expect(
      verifyPythonSnapshot(root, tree, { platform: "win32" }),
    ).resolves.toEqual([`script.py\0${blob}`]);
    await expect(
      verifyPythonSnapshot(root, tree, { platform: "linux" }),
    ).rejects.toThrow(/mode differs.*script\.py/iu);
    await expect(
      verifyPythonSnapshot(
        root,
        `120000 blob ${blob}\tscript.py\0`,
        { platform: "win32" },
      ),
    ).rejects.toThrow(/mode differs.*script\.py/iu);

    await writeFile(path, "mutated\n", "utf8");
    await expect(
      verifyPythonSnapshot(root, tree, { platform: "win32" }),
    ).rejects.toThrow(/snapshot differs.*script\.py/iu);
  });

  it("extracts each pinned Python snapshot into a fresh private directory", async () => {
    const pollutedRoot = await temporaryRepository();
    await writeFile(join(pollutedRoot, "sitecustomize.py"), "polluted\n", "utf8");
    const prepared = await preparePythonReferenceSnapshot({
      pythonEnvironmentRoot: pollutedRoot,
      repositoryRoot: pollutedRoot,
    }, {
      archive: async (targetRoot: string) => {
        await writeFile(join(targetRoot, "expected.py"), "expected\n", "utf8");
      },
    });
    roots.push(prepared.temporaryRoot);
    expect(prepared.root).not.toBe(pollutedRoot);
    expect(await readdir(prepared.root)).toEqual(["expected.py"]);
  });

  it("accepts pnpm's literal argument separator and rejects unknown flags", () => {
    expect(
      parseCanonicalArgs(["--", "--allow-dirty", "--repeat-attempt", "3"]),
    ).toEqual({ allowDirty: true, repeatAttempt: 3 });
    expect(() => parseCanonicalArgs(["--", "--trusted"])).toThrow(
      /Unknown M4 canonical argument/iu,
    );
  });

  it("uses the fixed six-command local plan and writes candidate-bound evidence", async () => {
    const repositoryRoot = await temporaryRepository();
    const result = await runM4Canonical(
      { allowDirty: false, repeatAttempt: 1 },
      canonicalDependencies(repositoryRoot),
    );

    expect(
      M4_CANONICAL_COMMANDS.map(
        ({ id }: { readonly id: string }) => id,
      ),
    ).toEqual([
      "python-characterization",
      "python-ruff",
      "m4-tests",
      "m4-coverage",
      "real-media",
      "quick-create-e2e",
    ]);
    expect(result).toMatchObject({
      candidate,
      lane: "local",
      repeatAttempt: 1,
      status: "PASS",
      trusted: false,
      packaged: false,
    });
    expect(result.commands).toHaveLength(6);
    expect(result.commands.every(({ exitCode }: { exitCode: number }) => exitCode === 0))
      .toBe(true);
    expect(result.commands.slice(2).every((
      command: { externalIoAttempts?: number; networkDenialReadyProcesses?: number },
    ) =>
      command.externalIoAttempts === 0 &&
      command.networkDenialReadyProcesses === 1
    )).toBe(true);
    expect(result.evidence.every(({ sha256 }: { sha256: string }) => /^[a-f0-9]{64}$/u.test(sha256)))
      .toBe(true);
    expect(result.evidence.every(({ path }: { path: string }) =>
      path.includes("/local/runs/run-fixture-0001/")
    )).toBe(true);

    const evidenceDirectory = join(
      repositoryRoot,
      "test-results",
      "m4",
      candidate,
      "local",
    );
    const entries = await readdir(evidenceDirectory);
    expect(entries.some((entry) => entry.endsWith(".tmp"))).toBe(false);
    expect(entries).toContain("attempt-01.json");
    expect(
      JSON.parse(await readFile(join(evidenceDirectory, "attempt-01.json"), "utf8")),
    ).toEqual(result);
  });

  it("rejects dirty tracked state by default and permits only explicit development override", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(
      runM4Canonical(
        { allowDirty: false },
        canonicalDependencies(repositoryRoot, { dirty: " M package.json" }),
      ),
    ).rejects.toThrow(/dirty tracked worktree/iu);
    await expect(
      runM4Canonical(
        { allowDirty: true },
        canonicalDependencies(repositoryRoot, { dirty: " M package.json" }),
      ),
    ).resolves.toMatchObject({ candidate, lane: "local", status: "PASS" });
  });

  it("fails if the candidate changes and does not publish partial canonical JSON", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(
      runM4Canonical(
        { allowDirty: false },
        canonicalDependencies(repositoryRoot, {
          candidateAfter: "b".repeat(40),
        }),
      ),
    ).rejects.toThrow(/candidate changed/iu);
    await expect(
      stat(
        join(
          repositoryRoot,
          "test-results",
          "m4",
          candidate,
          "local",
          "canonical.json",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("invalidates a stale PASS and publishes the fresh failed rerun", async () => {
    const repositoryRoot = await temporaryRepository();
    const finalPath = join(
      repositoryRoot,
      "test-results",
      "m4",
      candidate,
      "local",
      "canonical.json",
    );
    await mkdir(dirname(finalPath), { recursive: true });
    await writeFile(finalPath, JSON.stringify({ status: "PASS" }), "utf8");
    const result = await runM4Canonical(
      { allowDirty: false },
      canonicalDependencies(repositoryRoot, { exitCode: 1 }),
    );

    expect(result.status).toBe("FAIL");
    expect(JSON.parse(await readFile(finalPath, "utf8"))).toEqual(result);
  });

  it("rechecks candidate identity at the atomic publication boundary", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(runM4Canonical(
      { allowDirty: false },
      canonicalDependencies(repositoryRoot, {
        candidateAfter: "b".repeat(40),
        candidateChangeAt: 14,
      }),
    )).rejects.toThrow(/candidate changed/iu);
    await expect(stat(join(
      repositoryRoot,
      "test-results",
      "m4",
      candidate,
      "local",
      "canonical.json",
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails if a command dirties the tracked worktree", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(
      runM4Canonical(
        { allowDirty: false },
        canonicalDependencies(repositoryRoot, {
          dirtyAfter: " M package.json",
        }),
      ),
    ).rejects.toThrow(/worktree became dirty/iu);
  });

  it("writes JSON through a sibling temporary file and atomic rename", async () => {
    const calls: string[] = [];
    await writeJsonAtomic("/evidence/canonical.json", { status: "PASS" }, {
      rename: async (from: string, to: string) => {
        calls.push(`rename:${from}->${to}`);
      },
      writeFile: async (path: string, value: string) => {
        calls.push(`write:${path}:${value}`);
      },
    });
    expect(calls[0]).toMatch(/^write:\/evidence\/\.canonical\.json\..+\.tmp:/u);
    expect(calls[1]).toMatch(
      /^rename:\/evidence\/\.canonical\.json\..+\.tmp->\/evidence\/canonical\.json$/u,
    );
  });
});

describe("M4 strict repeat gate", () => {
  it("runs exactly 20 attempts sequentially against one candidate", async () => {
    const repositoryRoot = await temporaryRepository();
    const calls: number[] = [];
    let active = 0;
    let peak = 0;
    const summary = await runM4Repeat({
      git: git(),
      repositoryRoot,
      runCanonical: async (
        attempt: number,
        context: { readonly runId: string },
      ) => {
        active += 1;
        peak = Math.max(peak, active);
        calls.push(attempt);
        await Promise.resolve();
        active -= 1;
        return { candidate, runId: context.runId, status: "PASS" as const };
      },
      runId: (() => {
        let value = 0;
        return () => `run-fixture-${String(++value).padStart(4, "0")}`;
      })(),
    });

    expect(calls).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(peak).toBe(1);
    expect(summary).toMatchObject({ candidate, status: "PASS" });
    expect(summary.attempts).toEqual(
      Array.from({ length: 20 }, (_, index) => ({
        attempt: index + 1,
        candidate,
        runId: `run-fixture-${String(index + 1).padStart(4, "0")}`,
        status: "PASS",
      })),
    );
  });

  it("stops on first failure and never publishes a partial PASS summary", async () => {
    const repositoryRoot = await temporaryRepository();
    const calls: number[] = [];
    await expect(
      runM4Repeat({
        git: git(),
        repositoryRoot,
        runCanonical: async (
          attempt: number,
          context: { readonly runId: string },
        ) => {
          calls.push(attempt);
          if (attempt === 3) throw new Error("attempt failed");
          return { candidate, runId: context.runId, status: "PASS" as const };
        },
      }),
    ).rejects.toThrow("attempt failed");
    expect(calls).toEqual([1, 2, 3]);
    await expect(
      stat(
        join(
          repositoryRoot,
          "test-results",
          "m4",
          candidate,
          "local",
          "repeat-summary.json",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a candidate change before starting another attempt", async () => {
    const repositoryRoot = await temporaryRepository();
    const calls: number[] = [];
    await expect(
      runM4Repeat({
        git: git({ candidateAfter: "b".repeat(40) }),
        repositoryRoot,
        runCanonical: async (
          attempt: number,
          context: { readonly runId: string },
        ) => {
          calls.push(attempt);
          return { candidate, runId: context.runId, status: "PASS" as const };
        },
      }),
    ).rejects.toThrow(/candidate changed/iu);
    expect(calls).toEqual([]);
  });

  it("rejects stale attempt files even when the canonical child exits zero", async () => {
    const repositoryRoot = await temporaryRepository();
    const attemptPath = join(
      repositoryRoot,
      "test-results",
      "m4",
      candidate,
      "local",
      "attempt-01.json",
    );
    await mkdir(dirname(attemptPath), { recursive: true });
    await writeFile(attemptPath, JSON.stringify({
      candidate,
      runId: "stale-run",
      status: "PASS",
    }), "utf8");

    await expect(runM4Repeat({
      executeCanonical: async () => 0,
      git: git(),
      pnpmInvocation: (args: readonly string[]) => ({
        args: ["pnpm.cjs", ...args],
        executable: "node",
      }),
      repositoryRoot,
      runId: () => "fresh-run-0001",
    })).rejects.toThrow(/ENOENT/iu);
    await expect(stat(attemptPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("validates strict attempt schema and every command evidence hash", async () => {
    const repositoryRoot = await temporaryRepository();
    const runId = "strict-run-0001";
    await runM4Canonical(
      { allowDirty: false, repeatAttempt: 1, runId },
      canonicalDependencies(repositoryRoot),
    );
    const attemptPath = join(
      repositoryRoot,
      "test-results",
      "m4",
      candidate,
      "local",
      "attempt-01.json",
    );
    await expect(validateM4AttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      launchedAt: "2026-07-27T23:59:59.000Z",
      repositoryRoot,
      runId,
    })).resolves.toMatchObject({ candidate, runId, status: "PASS" });

    const attempt = JSON.parse(await readFile(attemptPath, "utf8")) as {
      evidence: Array<{ path: string }>;
    };
    await writeFile(
      join(repositoryRoot, attempt.evidence[0]!.path),
      "mutated evidence\n",
      "utf8",
    );
    await expect(validateM4AttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      launchedAt: "2026-07-27T23:59:59.000Z",
      repositoryRoot,
      runId,
    })).rejects.toThrow(/hash mismatch/iu);
  });
});

async function sourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      paths.push(...await sourceFiles(path));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      paths.push(path);
    }
  }
  return paths.sort();
}
