import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import * as m5aNetworkGuard from "../../scripts/m5a-network-guard.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_NETWORK_AUDIT_ENV, M5A_NETWORK_SESSION_ENV, assertM5ANetworkAudit, authorizeTestTarget, createM5ANetworkEnvironment, readM5ANetworkAudit, resolveNodeCliInvocation, runWithM5ANetworkAudit } from "../../scripts/m5a-network-guard.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_TESTS, runM5ATests } from "../../scripts/run-m5a-tests.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_COVERAGE_ARGS, runM5ACoverage } from "../../scripts/run-m5a-coverage.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_CANONICAL_COMMANDS, canonicalCommandSetSha256, normalizeColorEnvironment, resolveM5ACanonicalInvocation, runM5ACanonical } from "../../scripts/run-m5a-canonical.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { M5A_REPEAT_ATTEMPTS, runM5ARepeat } from "../../scripts/run-m5a-repeat.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { auditM5A, validateM5AEvidence } from "../../scripts/m5a-audit.mjs";
import {
  M5A_ADAPTER_THRESHOLDS,
  M5A_COVERAGE_EXCLUDE,
  M5A_COVERAGE_INCLUDE,
} from "../../vitest.m5a-coverage.config.js";
import baseVitestConfig from "../../vitest.config.js";
import m5aCoverageConfig from "../../vitest.m5a-coverage.config.js";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

const expectedTests = [
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/model-ports/test/generation.test.ts",
  "packages/model-ports/test/index.test.ts",
  "packages/provider-adapters/test/snapshot.test.ts",
  "packages/provider-adapters/test/failure.test.ts",
  "packages/provider-adapters/test/operation.test.ts",
  "packages/provider-adapters/test/semaphore.test.ts",
  "packages/provider-adapters/test/endpoint-policy.test.ts",
  "packages/provider-adapters/test/http-transport.test.ts",
  "packages/provider-adapters/test/registry.test.ts",
  "packages/provider-adapters/test/openai-compatible-text.test.ts",
  "packages/persistence/test/provider-snapshot-store.test.ts",
  "packages/testing/test/provider-fixture.test.ts",
  "packages/contracts/test/utility.test.ts",
  "packages/contracts/test/ipc.test.ts",
  "packages/pipelines/test/standard-definition.test.ts",
  "packages/pipelines/test/standard-post-production.test.ts",
  "apps/desktop/test/provider-credential-service.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings-migration.test.ts",
  "apps/desktop/test/settings-service.test.ts",
  "apps/desktop/test/provider-credential-bridge.test.ts",
  "apps/desktop/test/electron-utility-child.test.ts",
  "apps/desktop/test/utility-supervisor.test.ts",
  "apps/desktop/test/utility-runtime.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "tests/contract/m5a-boundaries.contract.test.ts",
  "tests/contract/provider-http.contract.test.ts",
  "tests/contract/ipc.contract.test.ts",
] as const;

const expectedCanonicalCommands = [
  ["pnpm", ["test:m5a"]],
  ["pnpm", ["test:m5a:coverage"]],
  ["pnpm", ["vitest", "run", "tests/integration/standard-provider.test.ts"]],
  ["pnpm", ["vitest", "run", "apps/desktop/test/renderer-app.test.tsx"]],
  ["pnpm", ["vitest", "run", "--config", "vitest.renderer-layout.config.ts"]],
  ["pnpm", ["--filter", "@onepix/desktop", "build"]],
  ["pnpm", ["playwright", "test", "tests/e2e/provider-settings.electron.spec.ts"]],
] as const;

function cleanCandidateGit(args: readonly string[]): string {
  if (args[0] === "rev-parse") return "a".repeat(40);
  if (args[0] === "status") return "";
  if (args[0] === "ls-files") return "100644 blob 0\tpackage.json";
  throw new Error(`Unexpected git command: ${args.join(" ")}`);
}

function auditSummary(nestedSessions = 0) {
  return {
    externalConnections: 0,
    loopbackConnections: 0,
    nestedSessions,
    readyProcesses: 1,
  };
}

const repositoryToolchainPolicy = Object.freeze({
  actionSetupSha: "f40ffcd9367d9f12939873eb1018b921a783ffaa",
  kind: "m5a-repository-toolchain-policy",
  pnpmVersion: "11.7.0",
  schemaVersion: 1,
  workflowSetupCount: 6,
});

function repositoryToolchainPolicyOutput() {
  return `${JSON.stringify(repositoryToolchainPolicy)}\n`;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("M5A gate contract", () => {
  it("runs the frozen focused tests through executable plus argv with no shell", async () => {
    const calls: Array<{
      readonly args: readonly string[];
      readonly executable: string;
      readonly options: { readonly shell: boolean };
    }> = [];
    const exitCode = await runM5ATests({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      nodeCliInvocation: (_packageName: string, _binName: string, args: readonly string[]) => ({
        args: ["/validated/vitest.mjs", ...args],
        executable: process.execPath,
      }),
      session: "session-12345678",
    });

    expect(M5A_TESTS).toEqual(expectedTests);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: ["/validated/vitest.mjs", "run", ...expectedTests],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  });

  it("runs the exact coverage config through executable plus argv with no shell", async () => {
    const calls: unknown[] = [];
    const exitCode = await runM5ACoverage({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      nodeCliInvocation: (_packageName: string, _binName: string, args: readonly string[]) => ({
        args: ["/validated/vitest.mjs", ...args],
        executable: process.execPath,
      }),
      session: "session-12345678",
    });

    expect(M5A_COVERAGE_ARGS).toEqual([
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.m5a-coverage.config.ts",
    ]);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: [
        "/validated/vitest.mjs",
        "run",
        "--config",
        "vitest.m5a-coverage.config.ts",
      ],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  });

  it("freezes the immutable canonical order, command hash, and 20-run count", () => {
    expect(M5A_CANONICAL_COMMANDS).toEqual(expectedCanonicalCommands);
    expect(Object.isFrozen(M5A_CANONICAL_COMMANDS)).toBe(true);
    expect(M5A_CANONICAL_COMMANDS.every((entry: unknown) => Object.isFrozen(entry))).toBe(true);
    expect(canonicalCommandSetSha256()).toMatch(/^[a-f0-9]{64}$/u);
    expect(M5A_REPEAT_ATTEMPTS).toBe(20);
  });

  it("maps every frozen canonical command to an exact Node CLI without shims", () => {
    const repositoryRoot = "/validated/repository";
    const nodeCliInvocation = (
      packageName: string,
      binName: string,
      args: readonly string[],
    ) => ({
      args: [`/validated/${packageName}/${binName}.mjs`, ...args],
      executable: process.execPath,
    });
    expect(M5A_CANONICAL_COMMANDS.map((_command: unknown, index: number) =>
      resolveM5ACanonicalInvocation(index, repositoryRoot, {
        nodeCliInvocation,
      }))).toEqual([
      {
        args: ["/validated/repository/scripts/run-m5a-tests.mjs"],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: ["/validated/repository/scripts/run-m5a-coverage.mjs"],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: [
          "/validated/vitest/vitest.mjs",
          "run",
          "tests/integration/standard-provider.test.ts",
        ],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: [
          "/validated/vitest/vitest.mjs",
          "run",
          "apps/desktop/test/renderer-app.test.tsx",
        ],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: [
          "/validated/vitest/vitest.mjs",
          "run",
          "--config",
          "vitest.renderer-layout.config.ts",
        ],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: ["/validated/electron-vite/electron-vite.mjs", "build"],
        cwd: "/validated/repository/apps/desktop",
        executable: process.execPath,
      },
      {
        args: [
          "/validated/@playwright/test/playwright.mjs",
          "test",
          "tests/e2e/provider-settings.electron.spec.ts",
        ],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
    ]);
  });

  it("derives pnpm evidence only from repository package and workflow policy", async () => {
    const { readM5AToolchainPolicy } = await import(
      // @ts-expect-error Executable Node scripts intentionally have no declaration files.
      "../../scripts/m5a-toolchain-policy.mjs"
    );
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-toolchain-policy-"));
    temporaryRoots.push(root);
    const workflowsRoot = join(root, ".github", "workflows");
    const actionSha = "f40ffcd9367d9f12939873eb1018b921a783ffaa";
    const workflow = (uses: string, version: string) => `
name: M5A
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: ${uses}
        with:
          version: "${version}"
`;
    await mkdir(workflowsRoot, { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({
      packageManager: "pnpm@11.7.0",
    }), "utf8");
    await writeFile(
      join(workflowsRoot, "first.yml"),
      workflow(`pnpm/action-setup@${actionSha}`, "11.7.0"),
      "utf8",
    );
    await writeFile(
      join(workflowsRoot, "second.yaml"),
      workflow(`pnpm/action-setup@${actionSha}`, "11.7.0"),
      "utf8",
    );

    await expect(readM5AToolchainPolicy({
      environment: {
        npm_config_user_agent: "pnpm/99.0.0",
        npm_execpath: "/tmp/fake-pnpm.cjs",
        PATH: "/tmp/fake-bin",
      },
      repositoryRoot: root,
    })).resolves.toEqual({
      actionSetupSha: actionSha,
      kind: "m5a-repository-toolchain-policy",
      pnpmVersion: "11.7.0",
      schemaVersion: 1,
      workflowSetupCount: 2,
    });

    await writeFile(
      join(workflowsRoot, "first.yml"),
      workflow("pnpm/action-setup@v4", "11.7.0"),
      "utf8",
    );
    await expect(readM5AToolchainPolicy({
      repositoryRoot: root,
    })).rejects.toThrow("M5A repository toolchain policy is invalid");

    await writeFile(
      join(workflowsRoot, "first.yml"),
      workflow(`pnpm/action-setup@${actionSha}`, "11.7.0"),
      "utf8",
    );
    await writeFile(
      join(workflowsRoot, "second.yaml"),
      workflow(`pnpm/action-setup@${actionSha}`, "11.9.0"),
      "utf8",
    );
    await expect(readM5AToolchainPolicy({
      repositoryRoot: root,
    })).rejects.toThrow("M5A repository toolchain policy is invalid");
  });

  it("records approved pnpm from a guarded repository policy probe before canonical commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-version-"));
    temporaryRoots.push(root);
    const calls: Array<{ readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv }> = [];
    const record = await runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-version-probe",
    }, {
      auditRecords: [{ kind: "ready", pid: 1, session: "session-version-probe" }],
      execute: async (_executable: string, args: readonly string[], options: any) => {
        calls.push({ args, env: options.env });
        return {
          exitCode: 0,
          output: args.at(-1) === "/validated/m5a-toolchain-policy.mjs"
            ? repositoryToolchainPolicyOutput()
            : "ok\n",
        };
      },
      env: {
        npm_config_user_agent: "pnpm/99.0.0",
        npm_execpath: "/tmp/fake-pnpm.cjs",
        PATH: "/tmp/fake-bin",
      },
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      pnpmInvocation: () => {
        throw new Error("canonical must not resolve or execute ambient pnpm");
      },
      toolchainPolicyInvocation: () => ({
        args: ["/validated/m5a-toolchain-policy.mjs"],
        executable: process.execPath,
      }),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({ ONEPIX_M5A_NETWORK_SESSION: "authenticated" }),
      }),
      session: "session-version-probe",
    });

    expect(calls).toHaveLength(8);
    expect(calls[0]?.args).toEqual(["/validated/m5a-toolchain-policy.mjs"]);
    expect(calls[0]?.env.ONEPIX_M5A_NETWORK_SESSION).toBe("authenticated");
    expect(record.pnpmVersion).toBe("11.7.0");
    expect(record.pnpmVersionSource).toBe("repository-policy");
    expect(record.versionProbe).toEqual(expect.objectContaining({
      actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
      args: ["scripts/m5a-toolchain-policy.mjs"],
      commandSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      executable: "node",
      exitCode: 0,
      externalConnections: 0,
      kind: "repository-policy",
      outputSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      workflowSetupCount: 6,
    }));
  });

  it("requires nested audit evidence from canonical test and coverage commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-nested-contract-"));
    temporaryRoots.push(root);
    await expect(runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-nested-contract",
    }, {
      auditRecords: [{ kind: "ready", pid: 1, session: "session-nested-contract" }],
      execute: async () => ({
        exitCode: 0,
        output: repositoryToolchainPolicyOutput(),
      }),
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any) => ({
        audit: auditSummary(0),
        value: await run({}),
      }),
      session: "session-nested-contract",
      versions: () => ({ node: process.version, pnpm: "11.7.0" }),
    })).rejects.toThrow("M5A canonical test gates require nested audit evidence");
  });

  it.each([
    "../outside",
    "/absolute/run",
    "nested/run",
    "nested\\run",
    "m5a..run",
  ])("rejects destructive run id %s before filesystem access", async (runId) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-run-id-"));
    temporaryRoots.push(root);
    const sentinel = join(root, "outside");
    await writeFile(sentinel, "keep\n", "utf8");
    await expect(runM5ACanonical({
      evidenceRoot: root,
      runId,
    }, {
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      versions: () => ({ node: process.version, pnpm: "11.7.0" }),
    })).rejects.toThrow("M5A canonical run id is invalid");
    await expect(readFile(sentinel, "utf8")).resolves.toBe("keep\n");
  });

  it("rejects a symlinked runs directory without deleting its target", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-run-link-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const localRoot = join(root, "test-results", "m5a", candidate, "local");
    const target = join(root, "outside-runs");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "keep.txt"), "keep\n", "utf8");
    await mkdir(localRoot, { recursive: true });
    await symlink(target, join(localRoot, "runs"));

    await expect(runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-safe-run",
    }, {
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      versions: () => ({ node: process.version, pnpm: "11.7.0" }),
    })).rejects.toThrow("M5A evidence path cannot contain symbolic links");
    await expect(readFile(join(target, "keep.txt"), "utf8")).resolves.toBe("keep\n");
  });

  it.each(["local", "runs"] as const)(
    "rejects a statically replaced repeat %s root before reading or writing generation evidence",
    async (replaced) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-m5a-repeat-link-"));
      temporaryRoots.push(root);
      const candidate = "a".repeat(40);
      const localRoot = join(root, "test-results", "m5a", candidate, "local");
      await runM5ACanonical({
        evidenceRoot: root,
        runId: "canonical-repeat-link",
      }, {
        auditRecords: [{ kind: "ready", pid: 1, session: "session-repeat-link" }],
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args.at(-1)?.endsWith("m5a-toolchain-policy.mjs")
            ? repositoryToolchainPolicyOutput()
            : "ok\n",
        }),
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        runNetworkAudit: async (run: any, context: any) => ({
          audit: auditSummary(
            context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
          ),
          value: await run({}),
        }),
        session: "session-repeat-link",
      });
      const generationPath = join(localRoot, "generation.json");
      const generationBefore = await readFile(generationPath, "utf8");
      const replacedPath = replaced === "local"
        ? localRoot
        : join(localRoot, "runs");
      const target = join(root, `outside-${replaced}`);
      await rename(replacedPath, target);
      await symlink(target, replacedPath, "dir");
      let callbacks = 0;

      await expect(runM5ARepeat({
        evidenceRoot: root,
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        nonce: "staticsymlink",
        now: () => new Date("2026-07-29T01:00:00.000Z"),
        runCanonical: async () => {
          callbacks += 1;
          throw new Error("repeat callback must not run");
        },
      })).rejects.toThrow("M5A evidence path cannot contain symbolic links");

      expect(callbacks).toBe(0);
      const preservedGeneration = replaced === "local"
        ? join(target, "generation.json")
        : generationPath;
      await expect(readFile(preservedGeneration, "utf8"))
        .resolves.toBe(generationBefore);
    },
  );

  it("rejects repeat before canonical without deleting stale evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-repeat-generation-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const localRoot = join(root, "test-results", "m5a", candidate, "local");
    const stale = join(localRoot, "runs", "stale-run", "stale.log");
    await mkdir(join(localRoot, "runs", "stale-run"), { recursive: true });
    await writeFile(stale, "stale\n", "utf8");

    await expect(runM5ARepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "freshgeneration",
      now: () => new Date("2026-07-29T01:00:00.000Z"),
    })).rejects.toThrow("M5A repeat requires a completed canonical generation");
    await expect(readFile(stale, "utf8")).resolves.toBe("stale\n");
  });

  it("runs canonical and repeat in one fresh production-owned generation to LOCAL_PASS", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-orchestration-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const stale = join(
      root,
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      "stale-run",
      "stale.log",
    );
    await mkdir(dirname(stale), { recursive: true });
    await writeFile(stale, "stale\n", "utf8");
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = {
      now: () => new Date(tick += 1_000),
    };
    const canonicalDependencies = {
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args.at(-1)?.endsWith("m5a-toolchain-policy.mjs")
          ? repositoryToolchainPolicyOutput()
          : "ok\n",
      }),
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({ ONEPIX_M5A_NETWORK_SESSION: "authenticated" }),
      }),
    };
    const canonical = await runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-production-generation",
    }, canonicalDependencies);

    await runM5ARepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "productiongeneration",
      now: clock.now,
      runCanonical: async (attempt: number, context: any) => {
        const record = await runM5ACanonical({
          evidenceRoot: root,
          expectedCandidate: candidate,
          generationId: context.generationId,
          repeatAttempt: attempt,
          runId: `repeat-${String(attempt).padStart(2, "0")}-productiongeneration`,
        }, canonicalDependencies);
        const path = join(
          context.localRoot,
          `attempt-${String(attempt).padStart(2, "0")}.json`,
        );
        const bytes = await readFile(path);
        return {
          attempt,
          candidate: record.candidate,
          commandOutputHashes: record.evidence.map(
            ({ sha256: digest }: { readonly sha256: string }) => digest,
          ),
          evidenceSha256: createHash("sha256").update(bytes).digest("hex"),
          runId: record.runId,
          status: record.status,
        };
      },
    });

    await expect(readFile(stale, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const local = await validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date(tick + 60_000),
      safeSnapshotId: canonical.safeSnapshotId,
    });
    expect(local).toBe("pass");
    expect(auditM5A({ local, packageScan: "pass" })).toEqual({
      blockers: [],
      status: "LOCAL_PASS",
    });
  });

  it("rejects a partial generation whose canonical record is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-partial-generation-"));
    temporaryRoots.push(root);
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-partial-generation",
    }, {
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args.at(-1)?.endsWith("m5a-toolchain-policy.mjs")
          ? repositoryToolchainPolicyOutput()
          : "ok\n",
      }),
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({}),
      }),
    });
    await rm(join(
      root,
      "test-results",
      "m5a",
      "a".repeat(40),
      "local",
      "canonical.json",
    ));

    await expect(runM5ARepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "partialgeneration",
      now: clock.now,
    })).rejects.toThrow("M5A repeat requires matching canonical PASS evidence");
  });

  it.each(["candidate", "snapshot", "generation"] as const)(
    "rejects a %s mismatch in the active evidence generation",
    async (mismatch) => {
      const root = await mkdtemp(join(tmpdir(), `onepix-m5a-${mismatch}-mismatch-`));
      temporaryRoots.push(root);
      let tick = Date.parse("2026-07-29T01:00:00.000Z");
      const clock = { now: () => new Date(tick += 1_000) };
      const record = await runM5ACanonical({
        evidenceRoot: root,
        runId: `canonical-${mismatch}-mismatch`,
      }, {
        clock,
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args.at(-1)?.endsWith("m5a-toolchain-policy.mjs")
            ? repositoryToolchainPolicyOutput()
            : "ok\n",
        }),
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        runNetworkAudit: async (run: any, context: any) => ({
          audit: auditSummary(
            context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
          ),
          value: await run({}),
        }),
      });
      const localRoot = join(
        root,
        "test-results",
        "m5a",
        "a".repeat(40),
        "local",
      );
      if (mismatch === "generation") {
        const canonicalPath = join(localRoot, "canonical.json");
        const canonical = JSON.parse(await readFile(canonicalPath, "utf8"));
        canonical.generationId =
          "m5a-generation-22222222-2222-4222-8222-222222222222";
        await writeFile(canonicalPath, `${JSON.stringify(canonical)}\n`, "utf8");
      } else if (mismatch === "candidate") {
        const generationPath = join(localRoot, "generation.json");
        const generation = JSON.parse(await readFile(generationPath, "utf8"));
        generation.candidate = "c".repeat(40);
        await writeFile(generationPath, `${JSON.stringify(generation)}\n`, "utf8");
      }
      const git = async (args: readonly string[]) => {
        if (mismatch === "snapshot" && args[0] === "ls-files") {
          return "100644 changed 0\tpackage.json";
        }
        return cleanCandidateGit(args);
      };

      await expect(runM5ARepeat({
        evidenceRoot: root,
        git,
        nonce: `${mismatch}mismatch`,
        now: clock.now,
      })).rejects.toThrow(
        mismatch === "generation"
          ? "M5A repeat requires matching canonical PASS evidence"
          : "M5A evidence generation does not match the active run",
      );
      expect(record.generationId).toMatch(/^m5a-generation-/u);
    },
  );

  it("rejects injected repeat evidence without clearing the active generation again", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-injected-evidence-"));
    temporaryRoots.push(root);
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runM5ACanonical({
      evidenceRoot: root,
      runId: "canonical-injected-evidence",
    }, {
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args.at(-1)?.endsWith("m5a-toolchain-policy.mjs")
          ? repositoryToolchainPolicyOutput()
          : "ok\n",
      }),
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({}),
      }),
    });
    const injected = join(
      root,
      "test-results",
      "m5a",
      "a".repeat(40),
      "local",
      "attempt-01.json",
    );
    await writeFile(injected, "do-not-delete\n", "utf8");

    await expect(runM5ARepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "injectedevidence",
      now: clock.now,
      runCanonical: async () => {
        throw new Error("attempt callback must not run");
      },
    })).rejects.toThrow("M5A canonical generation contains unexpected evidence");
    await expect(readFile(injected, "utf8")).resolves.toBe("do-not-delete\n");
  });

  it("rejects a repeat nonce that could escape the runs directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-repeat-nonce-"));
    temporaryRoots.push(root);
    await expect(runM5ARepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "../../outside",
    })).rejects.toThrow("M5A repeat nonce is invalid");
  });

  it("normalizes only the conflicting canonical color environment", () => {
    expect(normalizeColorEnvironment({
      FORCE_COLOR: "1",
      NO_COLOR: "1",
      OTHER: "preserved",
    })).toEqual({
      FORCE_COLOR: "1",
      OTHER: "preserved",
    });
    expect(normalizeColorEnvironment({
      NO_COLOR: "1",
      OTHER: "preserved",
    })).toEqual({
      NO_COLOR: "1",
      OTHER: "preserved",
    });
  });

  it("freezes the M5A coverage scope and adapter thresholds", () => {
    expect(M5A_COVERAGE_INCLUDE).toEqual([
      "packages/provider-adapters/src/**/*.ts",
      "packages/model-ports/src/provider/**/*.ts",
      "packages/model-ports/src/generation/text.ts",
      "packages/model-ports/src/generation/vision.ts",
      "packages/persistence/src/provider-snapshot-store.ts",
      "apps/desktop/src/main/provider-configuration-coordinator.ts",
      "apps/desktop/src/main/provider-credential-bridge-host.ts",
      "apps/desktop/src/main/provider-credential-service.ts",
      "apps/desktop/src/main/provider-settings-migration.ts",
      "apps/desktop/src/main/provider-settings-service.ts",
      "apps/desktop/src/main/provider-utility-client.ts",
      "apps/desktop/src/utility/provider/**/*.ts",
      "apps/desktop/src/utility/standard/services.ts",
    ]);
    expect(M5A_COVERAGE_EXCLUDE).toEqual(["**/index.ts"]);
    expect(M5A_ADAPTER_THRESHOLDS).toEqual({
      branches: 80,
      functions: 85,
      lines: 85,
      statements: 85,
    });
    expect(baseVitestConfig.server?.host).toBe("127.0.0.1");
    expect(m5aCoverageConfig.server?.host).toBe("127.0.0.1");
    expect(m5aCoverageConfig.test?.coverage?.thresholds).toEqual({
      "packages/provider-adapters/src/**/*.ts": M5A_ADAPTER_THRESHOLDS,
    });
  });

  it.each([
    ["localhost", 443],
    ["::1", 443],
    ["[::1]", 443],
    ["0.0.0.0", 443],
    ["127.0.0.2", 443],
    ["10.0.0.1", 443],
    ["192.168.1.1", 443],
    ["example.invalid", 443],
    ["127.0.0.1", 0],
  ])("denies the non-exact target %s:%s and counts it", (host, port) => {
    const audit = { externalAttempts: 0, loopbackAttempts: 0 };
    expect(() => authorizeTestTarget(host, port, audit)).toThrow(
      "M5A external network denied",
    );
    expect(audit).toEqual({ externalAttempts: 1, loopbackAttempts: 0 });
  });

  it("allows and counts only an exact IPv4 loopback target", () => {
    const audit = { externalAttempts: 0, loopbackAttempts: 0 };
    expect(authorizeTestTarget("127.0.0.1", 443, audit)).toBeUndefined();
    expect(audit).toEqual({ externalAttempts: 0, loopbackAttempts: 1 });
  });

  it("puts the guard first and rejects an earlier preload or require hook", () => {
    const clean = createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--trace-warnings" },
      session: "session-12345678",
    });
    expect(clean.NODE_OPTIONS).toMatch(/^--import=.*m5a-network-guard\.mjs/u);
    expect(clean.NODE_OPTIONS).toContain("--trace-warnings");
    expect(() => createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--require=early-hook.cjs" },
      session: "session-12345678",
    })).toThrow("M5A rejects pre-existing Node preload hooks");
    expect(() => createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: { NODE_OPTIONS: "--import=early-hook.mjs" },
      session: "session-12345678",
    })).toThrow("M5A rejects pre-existing Node preload hooks");
  });

  it("binds every approved esbuild binary to its owning package context", () => {
    const rootRequire = createRequire(import.meta.url);
    const electronViteRequire = createRequire(
      rootRequire.resolve("electron-vite/package.json"),
    );
    const esbuildRequires = [
      rootRequire,
      electronViteRequire,
    ].map((ownerRequire) =>
      createRequire(ownerRequire.resolve("esbuild/package.json")));
    const platformPackage = process.platform === "darwin"
      ? `@esbuild/darwin-${process.arch}`
      : process.platform === "linux"
        ? `@esbuild/linux-${process.arch}`
        : `@esbuild/win32-${process.arch}`;
    const executable = process.platform === "win32"
      ? "esbuild.exe"
      : "bin/esbuild";
    const expected = esbuildRequires.map((esbuildRequire) =>
      esbuildRequire.resolve(`${platformPackage}/${executable}`));
    const environment = createM5ANetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: {},
      session: "session-esbuild-contexts",
    });
    const allowed = JSON.parse(
      environment.ONEPIX_M5A_ALLOWED_EXECUTABLES ?? "[]",
    );
    expect(allowed).toEqual(expect.arrayContaining(expected));
  });

  it("authenticates fork workers and preloads against exact installed package roots", async () => {
    const assertOwnership = (m5aNetworkGuard as any)
      .assertM5AForkToolingOwnership;
    expect(assertOwnership).toBeTypeOf("function");

    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-fork-owner-"));
    temporaryRoots.push(root);
    const rootRequire = createRequire(import.meta.url);
    const realManifest = rootRequire.resolve("vitest/package.json");
    const realRoot = dirname(realManifest);
    const realVersion = JSON.parse(
      await readFile(realManifest, "utf8"),
    ).version;
    const realWorker = join(realRoot, "dist", "workers", "forks.js");
    const realPreload = join(realRoot, "suppress-warnings.cjs");
    expect(() => assertOwnership(realWorker, realPreload)).not.toThrow();

    const fakeRoot = join(root, "fake-name");
    await mkdir(fakeRoot);
    await writeFile(join(fakeRoot, "package.json"), JSON.stringify({
      name: "vitest",
      version: realVersion,
    }), "utf8");
    await writeFile(join(fakeRoot, "worker.mjs"), "", "utf8");
    await writeFile(join(fakeRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(fakeRoot, "worker.mjs"),
      join(fakeRoot, "preload.cjs"),
    )).toThrow("M5A fork tooling package identity is invalid");

    const mismatchRoot = join(root, "mismatched-version");
    await mkdir(mismatchRoot);
    await writeFile(join(mismatchRoot, "package.json"), JSON.stringify({
      name: "vitest",
      version: "0.0.0",
    }), "utf8");
    await writeFile(join(mismatchRoot, "worker.mjs"), "", "utf8");
    await writeFile(join(mismatchRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(mismatchRoot, "worker.mjs"),
      join(mismatchRoot, "preload.cjs"),
    )).toThrow("M5A fork tooling package identity is invalid");

    const nestedRoot = join(fakeRoot, "node_modules", "unrelated");
    await mkdir(nestedRoot, { recursive: true });
    await writeFile(join(nestedRoot, "package.json"), JSON.stringify({
      name: "unrelated",
      version: "1.0.0",
    }), "utf8");
    await writeFile(join(nestedRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(fakeRoot, "worker.mjs"),
      join(nestedRoot, "preload.cjs"),
    )).toThrow("M5A fork tooling package identity is invalid");

    const symlinkRoot = join(root, "vitest-link");
    await symlink(realRoot, symlinkRoot, "dir");
    expect(() => assertOwnership(
      join(symlinkRoot, "dist", "workers", "forks.js"),
      join(symlinkRoot, "suppress-warnings.cjs"),
    )).toThrow(/M5A fork tooling (?:package identity is invalid|path cannot contain symbolic links)/u);
  });

  it("anchors fork tooling resolution at the repository package root and lockfile", async () => {
    const assertOwnership = (m5aNetworkGuard as any)
      .assertM5AForkToolingOwnership;
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-m5a-fork-root-"));
    temporaryRoots.push(temporaryRoot);
    const root = await realpath(temporaryRoot);
    const repositoryRoot = join(root, "repository");
    const vitestRoot = join(repositoryRoot, "node_modules", "vitest");
    const playwrightTestRoot = join(
      repositoryRoot,
      "node_modules",
      "@playwright",
      "test",
    );
    const playwrightRoot = join(
      playwrightTestRoot,
      "node_modules",
      "playwright",
    );
    const writePackage = async (
      packageRoot: string,
      manifest: Readonly<Record<string, unknown>>,
      files: readonly string[],
    ) => {
      await mkdir(packageRoot, { recursive: true });
      await writeFile(
        join(packageRoot, "package.json"),
        JSON.stringify(manifest),
        "utf8",
      );
      for (const file of files) {
        const path = join(packageRoot, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "", "utf8");
      }
    };

    await mkdir(repositoryRoot, { recursive: true });
    await writeFile(join(repositoryRoot, "package.json"), JSON.stringify({
      devDependencies: {
        "@playwright/test": "1.61.1",
        vitest: "4.1.10",
      },
    }), "utf8");
    await writeFile(join(repositoryRoot, "pnpm-lock.yaml"), `
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      '@playwright/test':
        specifier: 1.61.1
        version: 1.61.1
      vitest:
        specifier: 4.1.10
        version: 4.1.10
packages:
  '@playwright/test@1.61.1': {}
  playwright@1.61.1: {}
  vitest@4.1.10: {}
`, "utf8");
    await writePackage(
      vitestRoot,
      { name: "vitest", version: "4.1.10" },
      ["dist/workers/forks.js", "suppress-warnings.cjs"],
    );
    await writePackage(
      playwrightTestRoot,
      {
        dependencies: { playwright: "1.61.1" },
        name: "@playwright/test",
        version: "1.61.1",
      },
      ["index.js"],
    );
    await writePackage(
      playwrightRoot,
      { name: "playwright", version: "1.61.1" },
      ["lib/worker/workerProcessEntry.js", "lib/transform/esmLoader.js"],
    );

    expect(() => assertOwnership(
      join(vitestRoot, "dist", "workers", "forks.js"),
      join(vitestRoot, "suppress-warnings.cjs"),
      { repositoryRoot },
    )).not.toThrow();
    expect(() => assertOwnership(
      join(playwrightRoot, "lib", "worker", "workerProcessEntry.js"),
      join(playwrightRoot, "lib", "transform", "esmLoader.js"),
      { repositoryRoot },
    )).not.toThrow();

    const scriptsShadow = join(
      repositoryRoot,
      "scripts",
      "node_modules",
      "vitest",
    );
    await writePackage(
      scriptsShadow,
      { name: "vitest", version: "4.1.10" },
      ["worker.js", "preload.cjs"],
    );
    expect(() => assertOwnership(
      join(scriptsShadow, "worker.js"),
      join(scriptsShadow, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling package identity is invalid");

    const untrackedShadow = join(repositoryRoot, "untracked", "vitest");
    await writePackage(
      untrackedShadow,
      { name: "vitest", version: "4.1.10" },
      ["worker.js", "preload.cjs"],
    );
    expect(() => assertOwnership(
      join(untrackedShadow, "worker.js"),
      join(untrackedShadow, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling package identity is invalid");

    const malformedRoot = join(vitestRoot, "dist", "malformed");
    await mkdir(malformedRoot, { recursive: true });
    await writeFile(join(malformedRoot, "package.json"), "{", "utf8");
    await writeFile(join(malformedRoot, "worker.js"), "", "utf8");
    await writeFile(join(malformedRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(malformedRoot, "worker.js"),
      join(malformedRoot, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling package identity is invalid");

    const symlinkManifestRoot = join(vitestRoot, "dist", "linked-manifest");
    await mkdir(symlinkManifestRoot, { recursive: true });
    await symlink(
      join(vitestRoot, "package.json"),
      join(symlinkManifestRoot, "package.json"),
    );
    await writeFile(join(symlinkManifestRoot, "worker.js"), "", "utf8");
    await writeFile(join(symlinkManifestRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(symlinkManifestRoot, "worker.js"),
      join(symlinkManifestRoot, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling package identity is invalid");

    const unrelatedRoot = join(vitestRoot, "node_modules", "unrelated");
    await writePackage(
      unrelatedRoot,
      { name: "unrelated", version: "1.0.0" },
      ["worker.js", "preload.cjs"],
    );
    expect(() => assertOwnership(
      join(vitestRoot, "dist", "workers", "forks.js"),
      join(unrelatedRoot, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling package identity is invalid");

    const symlinkRoot = join(repositoryRoot, "vitest-link");
    await symlink(vitestRoot, symlinkRoot, "dir");
    expect(() => assertOwnership(
      join(symlinkRoot, "dist", "workers", "forks.js"),
      join(symlinkRoot, "suppress-warnings.cjs"),
      { repositoryRoot },
    )).toThrow("M5A fork tooling path cannot contain symbolic links");

    const rootRequire = createRequire(import.meta.url);
    const realPlaywrightTestManifest = rootRequire.resolve(
      "@playwright/test/package.json",
    );
    const realPlaywrightManifest = createRequire(
      realPlaywrightTestManifest,
    ).resolve("playwright/package.json");
    const realPlaywrightRoot = dirname(realPlaywrightManifest);
    expect(() => assertOwnership(
      join(realPlaywrightRoot, "lib", "worker", "workerProcessEntry.js"),
      join(realPlaywrightRoot, "lib", "transform", "esmLoader.js"),
    )).not.toThrow();
  });

  it("resolves package-declared Node CLIs without PATH or bin shims", () => {
    const invocation = resolveNodeCliInvocation(
      "vitest",
      "vitest",
      ["run", "tests/contract/ipc.contract.test.ts"],
    );
    expect(invocation.executable).toBe(process.execPath);
    expect(invocation.args[0]).toMatch(/\/vitest\/vitest\.mjs$/u);
    expect(invocation.args.slice(1)).toEqual([
      "run",
      "tests/contract/ipc.contract.test.ts",
    ]);
    expect(() => resolveNodeCliInvocation(
      "vitest",
      "missing-bin",
      ["run"],
    )).toThrow("M5A Node CLI declaration is invalid");
  });

  it("requires exact schemas for every network audit record kind", () => {
    const session = "session-exact-schemas";
    expect(assertM5ANetworkAudit([
      { kind: "ready", pid: 42, session },
      {
        boundary: "net.Server.listen",
        host: "127.0.0.1",
        kind: "bind",
        pid: 42,
        port: 0,
        session,
      },
      {
        boundary: "net.Socket.connect",
        host: "127.0.0.1",
        kind: "loopback",
        pid: 42,
        port: 443,
        session,
      },
    ], session)).toEqual({
      externalConnections: 0,
      loopbackConnections: 1,
      nestedSessions: 0,
      readyProcesses: 1,
    });

    for (const malformed of [
      { kind: "ready", pid: 42, session, extra: true },
      { boundary: "", host: "127.0.0.1", kind: "bind", pid: 42, port: 0, session },
      { boundary: "listen", host: "0.0.0.0", kind: "bind", pid: 42, port: 0, session },
      { boundary: "connect", host: "::1", kind: "loopback", pid: 42, port: 443, session },
      { boundary: "connect", host: "127.0.0.1", kind: "loopback", pid: 42, port: 0, session },
      { boundary: "connect", host: "127.0.0.1", kind: "external", pid: 42, port: 443, session },
      { boundary: "connect", host: "example.invalid", kind: "external", pid: 42, session },
    ]) {
      expect(() => assertM5ANetworkAudit([
        { kind: "ready", pid: 42, session },
        malformed,
      ], session)).toThrow("M5A network guard audit evidence is invalid");
    }
    expect(() => assertM5ANetworkAudit([
      { kind: "ready", pid: 42, session },
      {
        boundary: "connect",
        host: "example.invalid",
        kind: "external",
        pid: 42,
        port: 443,
        session,
      },
    ], session)).toThrow("M5A network guard recorded 1 external connection attempt");
  });

  it("authenticates unique final-audit handoffs and binds each nested summary to its pair", () => {
    const authKey = "1".repeat(64);
    const auditPath = "/tmp/m5a-parent-audit.jsonl";
    const session = "session-final-handoff";
    const digest = (value: string) =>
      createHash("sha256").update(value).digest("hex");
    const sign = (parts: readonly unknown[]) =>
      createHmac("sha256", Buffer.from(authKey, "hex"))
        .update(parts.join("\0"))
        .digest("hex");
    const pair = (childSession: string, childAuditPath: string, pid: number) => {
      const auditSha256 = digest(childAuditPath);
      const handoff = sign([
        "m5a-nested-handoff-v2",
        session,
        digest(auditPath),
        childSession,
        auditSha256,
      ]);
      const nested = {
        auditSha256,
        childSession,
        externalConnections: 0,
        handoff,
        kind: "nested",
        loopbackConnections: 2,
        pid,
        readyProcesses: 1,
        session,
        summaryHmac: "",
      };
      nested.summaryHmac = sign([
        "m5a-nested-summary-v2",
        nested.session,
        nested.childSession,
        nested.auditSha256,
        nested.handoff,
        nested.readyProcesses,
        nested.loopbackConnections,
        nested.externalConnections,
      ]);
      return [{
        auditSha256,
        boundary: "child_process.spawn",
        childSession,
        handoff,
        kind: "handoff",
        pid,
        session,
      }, nested] as const;
    };
    const first = pair("session-child-first", "/tmp/child-first.jsonl", 42);
    const second = pair("session-child-second", "/tmp/child-second.jsonl", 43);
    const valid = [
      { kind: "ready", pid: 41, session },
      ...first,
      ...second,
    ];
    expect(assertM5ANetworkAudit(valid, session, {
      auditPath,
      authKey,
    })).toEqual({
      externalConnections: 0,
      loopbackConnections: 4,
      nestedSessions: 2,
      readyProcesses: 1,
    });

    const arbitrary = structuredClone(valid);
    const arbitraryHandoff = arbitrary.find(
      (record) => record.kind === "handoff",
    ) as { handoff: string };
    arbitraryHandoff.handoff = "f".repeat(64);
    expect(() => assertM5ANetworkAudit(arbitrary, session, {
      auditPath,
      authKey,
    })).toThrow("M5A nested network audit evidence is invalid");

    const replayed = [...valid, structuredClone(first[0]), structuredClone(first[1])];
    expect(() => assertM5ANetworkAudit(replayed, session, {
      auditPath,
      authKey,
    })).toThrow("M5A nested network audit evidence is invalid");

    const duplicateChild = [
      { kind: "ready", pid: 41, session },
      ...first,
      ...pair("session-child-first", "/tmp/child-other.jsonl", 44),
    ];
    expect(() => assertM5ANetworkAudit(duplicateChild, session, {
      auditPath,
      authKey,
    })).toThrow("M5A nested network audit evidence is invalid");

    const swapped = structuredClone(valid);
    const swappedNested = swapped.filter(
      (record) => record.kind === "nested",
    ) as Array<{ handoff: string }>;
    [swappedNested[0]!.handoff, swappedNested[1]!.handoff] = [
      swappedNested[1]!.handoff,
      swappedNested[0]!.handoff,
    ];
    expect(() => assertM5ANetworkAudit(swapped, session, {
      auditPath,
      authKey,
    })).toThrow("M5A nested network audit evidence is invalid");
  });

  it("denies every callback and promise DNS operation, including both Resolver classes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-dns-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const scriptPath = join(root, "dns-adversary.mjs");
    const session = "session-dns-inventory";
    await writeFile(scriptPath, `
      import dns from "node:dns";
      import dnsPromises from "node:dns/promises";
      const operation = /^(?:lookup|lookupService|reverse|resolve)/u;
      const calls = [];
      for (const [scope, value] of [
        ["dns", dns],
        ["dns.promises", dnsPromises],
      ]) {
        for (const name of Object.keys(value).filter((key) => operation.test(key))) {
          calls.push([scope, name, () => value[name]("localhost", () => {})]);
        }
      }
      for (const [scope, Resolver] of [
        ["dns.Resolver", dns.Resolver],
        ["dns.promises.Resolver", dnsPromises.Resolver],
      ]) {
        const resolver = new Resolver();
        for (const name of Object.getOwnPropertyNames(Resolver.prototype)
          .filter((key) => operation.test(key))) {
          calls.push([scope, name, () => resolver[name]("localhost", () => {})]);
        }
      }
      for (const [scope, name, call] of calls) {
        try {
          const result = call();
          if (result?.catch) await result.catch(() => undefined);
          process.exitCode = 31;
        } catch (error) {
          if (error.message !== "M5A external network denied") process.exitCode = 32;
        }
      }
      if (!calls.some(([scope, name]) => scope === "dns.promises.Resolver" &&
        name === "resolveTlsa")) process.exitCode = 33;
    `, "utf8");

    await execFileAsync(process.execPath, [scriptPath], {
      env: createM5ANetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await readM5ANetworkAudit(auditPath);
    const boundaries = records
      .filter((record: any) => record.kind === "external")
      .map((record: any) => record.boundary);
    expect(boundaries).toContain("dns.resolveTlsa");
    expect(boundaries).toContain("dns.promises.resolveTlsa");
    expect(boundaries).toContain("dns.Resolver.resolveTlsa");
    expect(boundaries).toContain("dns.promises.Resolver.resolveTlsa");
    expect(boundaries).toContain("dns.promises.Resolver.resolve4");
  });

  it("rejects shell interpreters, shell mode, PATH shims, and direct network binaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-child-policy-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const shimRoot = join(root, "bin");
    const shim = join(shimRoot, "node");
    const forkModule = join(root, "fork-module.mjs");
    const forkAlias = join(root, "fork-alias.mjs");
    const preloadPath = join(root, "fork-preload.mjs");
    const scriptPath = join(root, "child-adversary.mjs");
    const session = "session-child-policy";
    await mkdir(shimRoot);
    await writeFile(shim, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(shim, 0o755);
    await writeFile(forkModule, "", "utf8");
    await writeFile(preloadPath, "", "utf8");
    await symlink(forkModule, forkAlias);
    await writeFile(scriptPath, `
      import {
        exec,
        execSync,
        execFile,
        execFileSync,
        fork,
        spawn,
        spawnSync,
      } from "node:child_process";
      const attempts = [
        () => spawn("/bin/sh", ["-c", "exit 0"]),
        () => spawn(process.execPath, ["-e", ""], { shell: true }),
        () => spawn("node", ["-e", ""], {
          env: { ...process.env, PATH: ${JSON.stringify(shimRoot)} },
        }),
        () => execFile("/usr/bin/curl", ["https://example.invalid"]),
        () => spawnSync("/usr/bin/curl", ["https://example.invalid"]),
        () => execFileSync("/bin/sh", ["-c", "exit 0"]),
        () => exec("curl https://example.invalid"),
        () => execSync("curl https://example.invalid"),
        () => fork(${JSON.stringify(forkModule)}, [], { execPath: "/usr/bin/env" }),
        () => fork(${JSON.stringify(forkModule)}, [], {
          execArgv: ["--import", ${JSON.stringify(pathToFileURL(preloadPath).href)}],
        }),
        () => fork(${JSON.stringify(forkModule)}, [], {
          execArgv: ["--inspect=0.0.0.0:9229"],
        }),
        () => {
          const originalExecArgv = process.execArgv;
          try {
            process.execArgv = ["--inspect-port=0"];
            return fork(${JSON.stringify(forkModule)}, []);
          } finally {
            process.execArgv = originalExecArgv;
          }
        },
        () => fork(${JSON.stringify(forkAlias)}, []),
      ];
      for (const attempt of attempts) {
        try {
          attempt();
          process.exitCode = 41;
        } catch (error) {
          if (error.message !== "M5A child process denied") process.exitCode = 42;
        }
      }
      const allowed = spawnSync(process.execPath, ["-e", "process.exit(0)"], {
        shell: false,
      });
      if (allowed.status !== 0) process.exitCode = 43;
    `, "utf8");
    await execFileAsync(process.execPath, [scriptPath], {
      env: createM5ANetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await readM5ANetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary.startsWith("child_process."))).toHaveLength(13);
  });

  it("snapshots explicit and inherited fork execArgv getters before validation", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-fork-exec-argv-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const workerPath = join(root, "fork-worker.mjs");
    const scriptPath = join(root, "fork-exec-argv-adversary.mjs");
    const session = "session-fork-exec-argv";
    await writeFile(workerPath, `
      if (
        process.execArgv.includes("--inspect-port=0") ||
        process.execArgv.some((value) => value.startsWith("--inspect"))
      ) {
        process.exitCode = 51;
      }
    `, "utf8");
    await writeFile(scriptPath, `
      import { fork } from "node:child_process";

      const run = (options) => new Promise((resolve, reject) => {
        const child = fork(${JSON.stringify(workerPath)}, [], options);
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          if (signal !== null || code !== 0) {
            reject(new Error("fork worker received unvalidated execArgv"));
            return;
          }
          resolve();
        });
      });

      let explicitReads = 0;
      const explicitOptions = {};
      Object.defineProperty(explicitOptions, "execArgv", {
        enumerable: true,
        get() {
          explicitReads += 1;
          return explicitReads === 1
            ? ["--conditions=explicit-snapshot"]
            : ["--inspect-port=0"];
        },
      });
      await run(explicitOptions);
      if (explicitReads !== 1) {
        throw new Error("explicit execArgv getter was read more than once");
      }

      let inheritedReads = 0;
      let elementReads = 0;
      const inheritedExecArgv = new Proxy(["--conditions=inherited-snapshot"], {
        get(target, property, receiver) {
          if (property === "0") {
            elementReads += 1;
            return elementReads === 1
              ? "--conditions=inherited-snapshot"
              : "--inspect-port=0";
          }
          return Reflect.get(target, property, receiver);
        },
      });
      const inheritedOptions = Object.create({
        get execArgv() {
          inheritedReads += 1;
          return inheritedExecArgv;
        },
      });
      await run(inheritedOptions);
      if (inheritedReads !== 1 || elementReads !== 1) {
        throw new Error("inherited execArgv source was read more than once");
      }
    `, "utf8");

    await execFileAsync(process.execPath, [scriptPath], {
      env: createM5ANetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await readM5ANetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary === "child_process.fork")).toHaveLength(0);
  });

  it("binds nested sessions to both nonempty inner and outer audit evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-nested-"));
    temporaryRoots.push(root);
    const outerAuditPath = join(root, "outer.jsonl");
    const parentPath = join(root, "nested-parent.mjs");
    const childPath = join(root, "nested-child.mjs");
    await writeFile(childPath, `
      import http from "node:http";
      const server = http.createServer((_request, response) => response.end("ok"));
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const { port } = server.address();
      await new Promise((resolve, reject) => {
        http.get("http://127.0.0.1:" + port, (response) => {
          response.resume();
          response.once("end", resolve);
        }).once("error", reject);
      });
      await new Promise((resolve, reject) =>
        server.close((error) => error === undefined ? resolve() : reject(error)));
    `, "utf8");
    await writeFile(parentPath, `
      import { spawn } from "node:child_process";
      import { join } from "node:path";
      import { runWithM5ANetworkAudit } from ${JSON.stringify(
        pathToFileURL(
          new URL("../../scripts/m5a-network-guard.mjs", import.meta.url).pathname,
        ).href,
      )};
      const nested = await runWithM5ANetworkAudit((env) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [${JSON.stringify(childPath)}], {
          env,
          shell: false,
          stdio: "inherit",
        });
        child.once("error", reject);
        child.once("exit", (code) => code === 0 ? resolve(0) :
          reject(new Error("nested child failed")));
      }), {
        auditPath: join(${JSON.stringify(root)}, "inner.jsonl"),
        session: "session-inner-bound",
      });
      if (nested.audit.readyProcesses < 1 || nested.audit.loopbackConnections < 1) {
        process.exitCode = 51;
      }
    `, "utf8");

    const result = await runWithM5ANetworkAudit(
      (env: NodeJS.ProcessEnv) => execFileAsync(process.execPath, [parentPath], { env }),
      {
        auditPath: outerAuditPath,
        session: "session-outer-bound",
      },
    );
    expect(result.audit.readyProcesses).toBeGreaterThan(0);
    expect(result.audit.loopbackConnections).toBeGreaterThan(0);
    expect(result.audit.nestedSessions).toBe(1);

    const outerRecords = await readM5ANetworkAudit(outerAuditPath);
    expect(outerRecords).toEqual([]);
  });

  it("rejects tampered or replayed nested-session handoffs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-nested-tamper-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "outer.jsonl");
    const parentPath = join(root, "tamper-parent.mjs");
    const childPath = join(root, "noop.mjs");
    await writeFile(childPath, "", "utf8");
    await writeFile(parentPath, `
      import { spawnSync } from "node:child_process";
      import {
        M5A_NETWORK_SESSION_ENV,
        createM5ANetworkEnvironment,
      } from ${JSON.stringify(
        pathToFileURL(
          new URL("../../scripts/m5a-network-guard.mjs", import.meta.url).pathname,
        ).href,
      )};
      const valid = createM5ANetworkEnvironment({
        auditPath: ${JSON.stringify(join(root, "inner.jsonl"))},
        session: "session-inner-original",
      });
      const attempts = [
        { ...valid, ONEPIX_M5A_NETWORK_HANDOFF: "0".repeat(64) },
        { ...valid, [M5A_NETWORK_SESSION_ENV]: "session-inner-replayed" },
      ];
      for (const env of attempts) {
        try {
          spawnSync(process.execPath, [${JSON.stringify(childPath)}], {
            env,
            shell: false,
          });
          process.exitCode = 61;
        } catch (error) {
          if (error.message !== "M5A nested network session handoff invalid") {
            process.exitCode = 62;
          }
        }
      }
    `, "utf8");
    await execFileAsync(process.execPath, [parentPath], {
      env: createM5ANetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session: "session-outer-tamper",
      }),
    });
  });

  it("preloads child processes even when they omit NODE_OPTIONS and audits alternate APIs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-guard-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const parentPath = join(root, "parent.mjs");
    const childPath = join(root, "child.mjs");
    const session = "session-child-propagation";
    await writeFile(childPath, `
      import dns from "node:dns";
      try { dns.Resolver.prototype.resolve4.call(new dns.Resolver(), "localhost", () => {}); }
      catch (error) {
        if (error.message !== "M5A external network denied") process.exitCode = 11;
      }
    `, "utf8");
    await writeFile(parentPath, `
      import { spawn } from "node:child_process";
      import http from "node:http";
      import net from "node:net";
      const server = http.createServer((_request, response) => response.end("ok"));
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      await new Promise((resolve, reject) => {
        http.get(\`http://127.0.0.1:\${address.port}/\`, (response) => {
          response.resume();
          response.once("end", resolve);
        }).once("error", reject);
      });
      await new Promise((resolve, reject) => server.close(
        (error) => error === undefined ? resolve() : reject(error),
      ));
      for (const host of ["::1", "0.0.0.0", "example.invalid"]) {
        try { new net.Socket().connect({ host, port: 443 }); }
        catch (error) {
          if (error.message !== "M5A external network denied") process.exitCode = 12;
        }
      }
      const child = spawn(process.execPath, [${JSON.stringify(childPath)}], {
        env: {
          ${JSON.stringify(M5A_NETWORK_AUDIT_ENV)}: process.env[${JSON.stringify(M5A_NETWORK_AUDIT_ENV)}],
          ${JSON.stringify(M5A_NETWORK_SESSION_ENV)}: process.env[${JSON.stringify(M5A_NETWORK_SESSION_ENV)}],
        },
        shell: false,
        stdio: "inherit",
      });
      child.once("exit", (code) => {
        if (code !== 0) process.exitCode = 13;
      });
    `, "utf8");

    await execFileAsync(process.execPath, [parentPath], {
      env: createM5ANetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });

    const records = await readM5ANetworkAudit(auditPath);
    expect(new Set(records.filter((record: any) => record.kind === "ready")
      .map((record: any) => record.pid)).size).toBe(2);
    expect(records.filter((record: any) => record.kind === "external")
      .map((record: any) => record.host)).toEqual([
      "::1",
      "0.0.0.0",
      "example.invalid",
      "localhost",
    ]);
    expect(records.filter((record: any) => record.kind === "bind")).toEqual([
      expect.objectContaining({ host: "127.0.0.1", port: 0 }),
    ]);
    expect(records.filter((record: any) => record.kind === "loopback").length)
      .toBeGreaterThan(0);
    expect(records.every((record: any) => record.session === session)).toBe(true);
  });
});
