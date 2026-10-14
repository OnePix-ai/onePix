import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { STANDARD_PIPELINE_TESTS, runStandardPipelineTests } from "../../scripts/run-standard-pipeline-tests.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { STANDARD_PIPELINE_COVERAGE_ARGS, runStandardPipelineCoverage } from "../../scripts/run-standard-pipeline-coverage.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { STANDARD_PIPELINE_CANONICAL_COMMANDS, parseCanonicalArgs, runStandardPipelineCanonical, writeJsonAtomic } from "../../scripts/run-standard-pipeline-canonical.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { runStandardPipelineRepeat, validateStandardPipelineAttemptEvidence } from "../../scripts/run-standard-pipeline-repeat.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { resolvePnpmInvocation } from "../../scripts/quality/standard-pipeline/process.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { readStandardPipelineCompatibilityIdentity } from "../../scripts/quality/standard-pipeline/compatibility.mjs";

const candidate = "a".repeat(40);
interface CompatibilityIdentity {
  manifestSha256: string;
  scenarioCount: number;
  schemaVersion: number;
}
const compatibility = Object.freeze({
  manifestSha256: "c".repeat(64),
  scenarioCount: 17,
  schemaVersion: 1,
});
const roots: string[] = [];
const template = templateBundleRefSchema.parse({
  digest: "b".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const taskId = "task_01j00000000000000000000000";
const textSelection = Object.freeze({
  model_id: "fixture-text",
  profile_id: "provider_profile_01k00000000000000000000001",
  provider_id: "deterministic",
});
const speechSelection = Object.freeze({
  model_id: "fixture-speech",
  profile_id: "provider_profile_01k00000000000000000000002",
  provider_id: "deterministic",
});
const visualSelection = Object.freeze({
  model_id: "fixture-visual",
  profile_id: "provider_profile_01k00000000000000000000003",
  provider_id: "deterministic",
});

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

async function temporaryRepository(): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-boundary-")),
  );
  roots.push(root);
  return root;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeFrozenCompatibility(
  repositoryRoot: string,
  options: {
    readonly malformedEntry?: boolean;
    readonly scenarioManifestSha256?: string;
  } = {},
) {
  const root = join(repositoryRoot, "tests", "fixtures", "compatibility");
  const scenarioPath = join(root, "golden", "standard-basic.json");
  const scenarioBytes = `${JSON.stringify({ scenario: "standard-basic" }, null, 2)}\n`;
  const scenario = {
    path: "standard-basic.json",
    sha256: options.scenarioManifestSha256 ?? sha256(scenarioBytes),
    ...(options.malformedEntry ? { unexpected: true } : {}),
  };
  const goldenBytes = `${JSON.stringify({
    schema_version: 1,
    scenarios: { "standard-basic": scenario },
  }, null, 2)}\n`;
  const manifestBytes = `${JSON.stringify({
    entries: [
      { path: "golden/manifest.json", sha256: sha256(goldenBytes) },
      { path: "golden/standard-basic.json", sha256: sha256(scenarioBytes) },
    ],
    schema_version: 1,
  }, null, 2)}\n`;
  await mkdir(dirname(scenarioPath), { recursive: true });
  await writeFile(scenarioPath, scenarioBytes, "utf8");
  await writeFile(join(root, "golden", "manifest.json"), goldenBytes, "utf8");
  await writeFile(join(root, "manifest.json"), manifestBytes, "utf8");
  return Object.freeze({
    manifestSha256: sha256(goldenBytes),
    scenarioCount: 1,
    schemaVersion: 1,
  });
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
    compatibilityIdentity: async () => compatibility,
    platform: "darwin",
    readAudit: async () => [{ kind: "ready", pid: 1 }],
    repositoryRoot,
    runId: () => "run-fixture-0001",
    versions: async () => ({ node: "v24.4.1", pnpm: "11.7.0" }),
  };
}

describe("Standard pipeline version, ownership, and architecture boundaries", () => {
  it("locks Standard and Batch creation to V2 while checkpoint and IPC envelopes stay V1", () => {
    const standard = {
      mode: "fixed" as const,
      schema_version: 2 as const,
      speech: { mode: "direct" as const, selection: speechSelection },
      text: "Versioned.",
      text_selection: textSelection,
      visual: visualSelection,
    };
    expect(standardDraftInputSchema.parse(standard).schema_version).toBe(2);
    expect(() =>
      standardDraftInputSchema.parse({
        ...standard,
        schema_version: 1,
      }),
    ).toThrow();
    const batch = {
      configuration: {
        speech: { mode: "direct" as const, selection: speechSelection },
        text_selection: textSelection,
        visual: visualSelection,
      },
      schema_version: 2 as const,
      topics: ["One"],
    };
    expect(batchCreateInputSchema.parse(batch).schema_version).toBe(2);
    expect(() => batchCreateInputSchema.parse({
      ...batch,
      schema_version: 1,
    })).toThrow();
    expect(
      imageGenerationRequestSchema.parse({
        correlation_id: "correlation_01j00000000000000000000000",
        height: 1920,
        inputs: [],
        parameters: {},
        prompt: "Prompt",
        selection: visualSelection,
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
        workspace: {
          display_title: "New task",
          output_policy: "global",
        },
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
        schema_version: 2,
        speech: { mode: "direct", selection: speechSelection },
        text: "Owned.",
        text_selection: textSelection,
        visual: visualSelection,
      },
      { defaultTemplate: template },
    );
    expect(input.execution.runninghub_concurrency).toBe(8);
    expect(() =>
      createStandardInput(
        {
          execution: { runninghub_concurrency: 9 },
          mode: "fixed",
          schema_version: 2,
          speech: { mode: "direct", selection: speechSelection },
          text: "Owned.",
          text_selection: textSelection,
          visual: visualSelection,
        },
        { defaultTemplate: template },
      ),
    ).toThrow();
  });

  it("locks standard@1.0.0, all nine stages, and the pre-terminal 0.99 ceiling", () => {
    const definition = createStandardDefinition();
    expect({ id: definition.id, version: definition.version }).toEqual({
      id: "standard",
      version: "1.0.0",
    });
    expect(definition.steps.map(({ id }) => id)).toEqual(pipelineStages);
    expect(pipelineStages).toHaveLength(9);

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
    const runtimeFacade = await readFile("apps/desktop/src/utility/runtime.ts", "utf8");
    const visualFacade = await readFile(
      "apps/desktop/src/utility/standard/visual-service.ts",
      "utf8",
    );
    const servicesFacade = await readFile(
      "apps/desktop/src/utility/standard/services.ts",
      "utf8",
    );
    expect(runtimeFacade).toBe("export * from \"../../../../packages/node-engine/src/internal/utility/runtime.js\";\n");
    expect(visualFacade).toBe("export * from \"../../../../../packages/node-engine/src/internal/utility/standard/visual-service.js\";\n");
    expect(servicesFacade).toBe("export * from \"../../../../../packages/node-engine/src/internal/utility/standard/services.js\";\n");

    const runtime = await readFile("packages/node-engine/src/internal/utility/runtime.ts", "utf8");
    const visual = await readFile(
      "packages/node-engine/src/internal/utility/standard/visual-service.ts",
      "utf8",
    );
    const services = await readFile(
      "packages/node-engine/src/internal/utility/standard/services.ts",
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

describe("Standard pipeline focused runner", () => {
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

  it("keeps every Standard pipeline runner free of Windows command shims", async () => {
    for (const path of [
      "scripts/run-standard-pipeline-tests.mjs",
      "scripts/run-standard-pipeline-coverage.mjs",
      "scripts/run-standard-pipeline-canonical.mjs",
      "scripts/run-standard-pipeline-repeat.mjs",
    ]) {
      expect(await readFile(path, "utf8")).not.toContain("pnpm.cmd");
    }
  });

  it("freezes the exact reviewed test path list and spawns pnpm without a shell", async () => {
    expect(STANDARD_PIPELINE_TESTS).toEqual([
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
      "tests/contract/standard-pipeline-golden.contract.test.ts",
      "tests/contract/standard-pipeline-boundaries.contract.test.ts",
      "tests/contract/standard-pipeline-network-denial.contract.test.ts",
      "tests/integration/standard-media.test.ts",
    ]);
    expect(Object.isFrozen(STANDARD_PIPELINE_TESTS)).toBe(true);
    const calls: unknown[] = [];
    await expect(
      runStandardPipelineTests({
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
          ...STANDARD_PIPELINE_TESTS,
        ],
        executable: "C:\\node.exe",
        options: expect.objectContaining({
          env: expect.objectContaining({
            ONEPIX_STANDARD_PIPELINE_NETWORK_AUDIT_FILE: expect.any(String),
          }),
          shell: false,
          stdio: "inherit",
        }),
      }),
    ]);
  });

  it("fails the complete-suite process audit when any patched boundary is reached", async () => {
    await expect(
      runStandardPipelineTests({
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
      runStandardPipelineTests({
        execute: async () => 0,
        prepareAudit: async () => undefined,
        readAudit: async () => [],
        removeAudit: async () => undefined,
      }),
    ).rejects.toThrow(/preload did not report readiness/iu);
  });

  it("runs ownership coverage through the same audited native invocation", async () => {
    const calls: unknown[] = [];
    await expect(runStandardPipelineCoverage({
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
    expect(STANDARD_PIPELINE_COVERAGE_ARGS).toEqual([
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.standard-pipeline.coverage.config.ts",
    ]);
    expect(calls).toEqual([expect.objectContaining({
      args: ["C:\\pnpm\\bin\\pnpm.cjs", ...STANDARD_PIPELINE_COVERAGE_ARGS],
      executable: "C:\\node.exe",
    })]);
  });
});

describe("Standard pipeline candidate-bound canonical evidence", () => {
  it("reads the actual frozen Golden identity through the sealed top manifest", async () => {
    await expect(readStandardPipelineCompatibilityIdentity(
      resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
    )).resolves.toEqual({
      manifestSha256: "5d028b65928afa7e1b5e930dc27ca067d59d9788db971e64f3a8821ed0c632df",
      scenarioCount: 17,
      schemaVersion: 1,
    });
  });

  it("injects the native pnpm resolver for canonical Windows commands", async () => {
    const repositoryRoot = await temporaryRepository();
    const pnpmArgs: Array<readonly string[]> = [];
    const dependencies = canonicalDependencies(repositoryRoot);
    await runStandardPipelineCanonical({ allowDirty: false }, {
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
    expect(pnpmArgs).toHaveLength(5);
  });

  it("binds canonical evidence to the frozen compatibility manifest identity", async () => {
    const root = await temporaryRepository();
    const result = await runStandardPipelineCanonical(
      { allowDirty: false },
      canonicalDependencies(root),
    );

    expect(result.compatibility).toEqual({
      manifestSha256: "c".repeat(64),
      scenarioCount: 17,
      schemaVersion: 1,
    });
    expect(result).not.toHaveProperty("python");
  });

  it("rejects a malformed entry in the hash-sealed golden manifest", async () => {
    const root = await temporaryRepository();
    await writeFrozenCompatibility(root, { malformedEntry: true });
    const dependencies = {
      ...canonicalDependencies(root),
      compatibilityIdentity: undefined,
    };

    await expect(runStandardPipelineCanonical(
      { allowDirty: false },
      dependencies,
    )).rejects.toThrow(/golden compatibility scenario/iu);
  });

  it("rejects a golden scenario hash that differs from the sealed entry", async () => {
    const root = await temporaryRepository();
    await writeFrozenCompatibility(root, {
      scenarioManifestSha256: "d".repeat(64),
    });
    const dependencies = {
      ...canonicalDependencies(root),
      compatibilityIdentity: undefined,
    };

    await expect(runStandardPipelineCanonical(
      { allowDirty: false },
      dependencies,
    )).rejects.toThrow(/scenario set differs/iu);
  });

  it("rejects stale Python-shaped canonical attempt evidence", async () => {
    const repositoryRoot = await temporaryRepository();
    const runId = "stale-python-0001";
    await runStandardPipelineCanonical(
      { allowDirty: false, repeatAttempt: 1, runId },
      canonicalDependencies(repositoryRoot),
    );
    const attemptPath = join(
      repositoryRoot,
      "test-results",
      "standard-pipeline",
      candidate,
      "local",
      "attempt-01.json",
    );
    const record = JSON.parse(await readFile(attemptPath, "utf8")) as Record<string, unknown>;
    delete record.compatibility;
    record.python = {
      commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
      implementation: "python-0.3.0",
      snapshot: "stale",
      sourceTreeSha256: "f".repeat(64),
      verifiedFiles: 1,
    };
    record.schemaVersion = 1;
    await writeFile(attemptPath, JSON.stringify(record), "utf8");

    await expect(validateStandardPipelineAttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      compatibility,
      launchedAt: "2026-07-27T23:59:59.000Z",
      repositoryRoot,
      runId,
    })).rejects.toThrow(/schema is invalid/iu);
  });

  it("accepts pnpm's literal argument separator and rejects unknown flags", () => {
    expect(
      parseCanonicalArgs(["--", "--allow-dirty", "--repeat-attempt", "3"]),
    ).toEqual({ allowDirty: true, repeatAttempt: 3 });
    expect(() => parseCanonicalArgs(["--", "--trusted"])).toThrow(
      /Unknown Standard pipeline canonical argument/iu,
    );
  });

  it("uses the fixed self-contained local plan and writes candidate-bound evidence", async () => {
    const repositoryRoot = await temporaryRepository();
    const result = await runStandardPipelineCanonical(
      { allowDirty: false, repeatAttempt: 1 },
      canonicalDependencies(repositoryRoot),
    );

    expect(
      STANDARD_PIPELINE_CANONICAL_COMMANDS.map(
        ({ id }: { readonly id: string }) => id,
      ),
    ).toEqual([
      "compatibility-contracts",
      "standard-pipeline-tests",
      "standard-pipeline-coverage",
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
    expect(result.commands).toHaveLength(5);
    expect(result.commands.every(({ exitCode }: { exitCode: number }) => exitCode === 0))
      .toBe(true);
    expect(result.commands.every((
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
      "standard-pipeline",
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
      runStandardPipelineCanonical(
        { allowDirty: false },
        canonicalDependencies(repositoryRoot, { dirty: " M package.json" }),
      ),
    ).rejects.toThrow(/dirty tracked worktree/iu);
    await expect(
      runStandardPipelineCanonical(
        { allowDirty: true },
        canonicalDependencies(repositoryRoot, { dirty: " M package.json" }),
      ),
    ).resolves.toMatchObject({ candidate, lane: "local", status: "PASS" });
  });

  it("fails if the candidate changes and does not publish partial canonical JSON", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(
      runStandardPipelineCanonical(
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
          "standard-pipeline",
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
      "standard-pipeline",
      candidate,
      "local",
      "canonical.json",
    );
    await mkdir(dirname(finalPath), { recursive: true });
    await writeFile(finalPath, JSON.stringify({ status: "PASS" }), "utf8");
    const result = await runStandardPipelineCanonical(
      { allowDirty: false },
      canonicalDependencies(repositoryRoot, { exitCode: 1 }),
    );

    expect(result.status).toBe("FAIL");
    expect(JSON.parse(await readFile(finalPath, "utf8"))).toEqual(result);
  });

  it("rechecks candidate identity at the atomic publication boundary", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(runStandardPipelineCanonical(
      { allowDirty: false },
      canonicalDependencies(repositoryRoot, {
        candidateAfter: "b".repeat(40),
          candidateChangeAt: 12,
      }),
    )).rejects.toThrow(/candidate changed/iu);
    await expect(stat(join(
      repositoryRoot,
      "test-results",
      "standard-pipeline",
      candidate,
      "local",
      "canonical.json",
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails if a command dirties the tracked worktree", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(
      runStandardPipelineCanonical(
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

describe("Standard pipeline strict repeat gate", () => {
  it("runs exactly 20 attempts sequentially against one candidate", async () => {
    const repositoryRoot = await temporaryRepository();
    const calls: number[] = [];
    let active = 0;
    let peak = 0;
    const summary = await runStandardPipelineRepeat({
      compatibilityIdentity: async () => compatibility,
      git: git(),
      repositoryRoot,
      runCanonical: async (
        attempt: number,
        context: { readonly compatibility: typeof compatibility; readonly runId: string },
      ) => {
        active += 1;
        peak = Math.max(peak, active);
        calls.push(attempt);
        await Promise.resolve();
        active -= 1;
        return {
          candidate,
          compatibility: context.compatibility,
          runId: context.runId,
          status: "PASS" as const,
        };
      },
      runId: (() => {
        let value = 0;
        return () => `run-fixture-${String(++value).padStart(4, "0")}`;
      })(),
    });

    expect(calls).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(peak).toBe(1);
    expect(summary).toMatchObject({ candidate, compatibility, schemaVersion: 2, status: "PASS" });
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
      runStandardPipelineRepeat({
        compatibilityIdentity: async () => compatibility,
        git: git(),
        repositoryRoot,
        runCanonical: async (
          attempt: number,
          context: { readonly compatibility: typeof compatibility; readonly runId: string },
        ) => {
          calls.push(attempt);
          if (attempt === 3) throw new Error("attempt failed");
          return {
            candidate,
            compatibility: context.compatibility,
            runId: context.runId,
            status: "PASS" as const,
          };
        },
      }),
    ).rejects.toThrow("attempt failed");
    expect(calls).toEqual([1, 2, 3]);
    await expect(
      stat(
        join(
          repositoryRoot,
          "test-results",
          "standard-pipeline",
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
      runStandardPipelineRepeat({
        compatibilityIdentity: async () => compatibility,
        git: git({ candidateAfter: "b".repeat(40) }),
        repositoryRoot,
        runCanonical: async (
          attempt: number,
          context: { readonly compatibility: typeof compatibility; readonly runId: string },
        ) => {
          calls.push(attempt);
          return {
            candidate,
            compatibility: context.compatibility,
            runId: context.runId,
            status: "PASS" as const,
          };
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
      "standard-pipeline",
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

    await expect(runStandardPipelineRepeat({
      compatibilityIdentity: async () => compatibility,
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
    await runStandardPipelineCanonical(
      { allowDirty: false, repeatAttempt: 1, runId },
      canonicalDependencies(repositoryRoot),
    );
    const attemptPath = join(
      repositoryRoot,
      "test-results",
      "standard-pipeline",
      candidate,
      "local",
      "attempt-01.json",
    );
    await expect(validateStandardPipelineAttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      compatibility,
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
    await expect(validateStandardPipelineAttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      compatibility,
      launchedAt: "2026-07-27T23:59:59.000Z",
      repositoryRoot,
      runId,
    })).rejects.toThrow(/hash mismatch/iu);
  });

  it.each([
    ["manifest hash", { ...compatibility, manifestSha256: "d".repeat(64) }],
    ["scenario count", { ...compatibility, scenarioCount: 16 }],
    ["schema version", { ...compatibility, schemaVersion: 2 }],
  ])("rejects an attempt with the wrong compatibility %s", async (_label, actual) => {
    const repositoryRoot = await temporaryRepository();
    const runId = "identity-run-0001";
    await runStandardPipelineCanonical(
      { allowDirty: false, repeatAttempt: 1, runId },
      canonicalDependencies(repositoryRoot),
    );
    const attemptPath = join(
      repositoryRoot,
      "test-results",
      "standard-pipeline",
      candidate,
      "local",
      "attempt-01.json",
    );
    const record = JSON.parse(await readFile(attemptPath, "utf8")) as {
      compatibility: CompatibilityIdentity;
    };
    record.compatibility = actual;
    await writeFile(attemptPath, JSON.stringify(record), "utf8");

    await expect(validateStandardPipelineAttemptEvidence(attemptPath, {
      attempt: 1,
      candidate,
      compatibility,
      launchedAt: "2026-07-27T23:59:59.000Z",
      repositoryRoot,
      runId,
    })).rejects.toThrow(/compatibility identity/iu);
  });

  it("rejects a compatibility identity mismatch across repeat attempts", async () => {
    const repositoryRoot = await temporaryRepository();
    await expect(runStandardPipelineRepeat({
      compatibilityIdentity: async () => compatibility,
      git: git(),
      repositoryRoot,
      runCanonical: async (
        attempt: number,
        context: { readonly runId: string },
      ) => ({
        candidate,
        compatibility: attempt === 2
          ? { ...compatibility, manifestSha256: "d".repeat(64) }
          : compatibility,
        runId: context.runId,
        status: "PASS" as const,
      }),
    })).rejects.toThrow(/compatibility identity/iu);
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
