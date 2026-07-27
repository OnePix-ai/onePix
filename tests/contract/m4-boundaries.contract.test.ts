import { readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { M4_CANONICAL_COMMANDS, parseCanonicalArgs, runM4Canonical, writeJsonAtomic } from "../../scripts/run-m4-canonical.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { runM4Repeat } from "../../scripts/run-m4-repeat.mjs";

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
  readonly dirty?: string;
  readonly dirtyAfter?: string;
} = {}) {
  let candidateReads = 0;
  let statusReads = 0;
  return async (args: readonly string[]): Promise<string> => {
    const command = args.join(" ");
    if (command === "rev-parse HEAD") {
      candidateReads += 1;
      return candidateReads === 1
        ? candidate
        : options.candidateAfter ?? candidate;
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
    }),
    repositoryRoot,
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
});

describe("M4 focused runner", () => {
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
      }),
    ).resolves.toBe(0);
    expect(calls).toEqual([
      expect.objectContaining({
        args: ["exec", "vitest", "run", ...M4_TESTS],
        executable: process.platform === "win32" ? "pnpm.cmd" : "pnpm",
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
        readAudit: async () => ["fetch"],
        removeAudit: async () => undefined,
      }),
    ).rejects.toThrow(/external I\/O audit recorded 1 attempt/iu);
  });
});

describe("M4 candidate-bound canonical evidence", () => {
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
    expect(result.evidence.every(({ sha256 }: { sha256: string }) => /^[a-f0-9]{64}$/u.test(sha256)))
      .toBe(true);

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
      runCanonical: async (attempt: number) => {
        active += 1;
        peak = Math.max(peak, active);
        calls.push(attempt);
        await Promise.resolve();
        active -= 1;
        return { candidate, status: "PASS" as const };
      },
    });

    expect(calls).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(peak).toBe(1);
    expect(summary).toMatchObject({ candidate, status: "PASS" });
    expect(summary.attempts).toEqual(
      Array.from({ length: 20 }, (_, index) => ({
        attempt: index + 1,
        candidate,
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
        runCanonical: async (attempt: number) => {
          calls.push(attempt);
          if (attempt === 3) throw new Error("attempt failed");
          return { candidate, status: "PASS" as const };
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
        runCanonical: async (attempt: number) => {
          calls.push(attempt);
          return { candidate, status: "PASS" as const };
        },
      }),
    ).rejects.toThrow(/candidate changed/iu);
    expect(calls).toEqual([]);
  });
});

async function sourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      paths.push(...await sourceFiles(path));
    } else if (entry.name.endsWith(".ts")) {
      paths.push(path);
    }
  }
  return paths.sort();
}
