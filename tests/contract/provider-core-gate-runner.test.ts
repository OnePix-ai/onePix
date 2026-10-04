import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { parse } from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as providerCoreNetworkGuard from "../../scripts/quality/provider-core/network-guard.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { PROVIDER_CORE_NETWORK_AUDIT_ENV, PROVIDER_CORE_NETWORK_SESSION_ENV, assertProviderCoreNetworkAudit, authorizeTestTarget, createProviderCoreNetworkEnvironment, readProviderCoreNetworkAudit, resolveNodeCliInvocation, runWithProviderCoreNetworkAudit } from "../../scripts/quality/provider-core/network-guard.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { PROVIDER_CORE_TESTS, runProviderCoreTests } from "../../scripts/run-provider-core-tests.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { PROVIDER_CORE_COVERAGE_ARGS, runProviderCoreCoverage } from "../../scripts/run-provider-core-coverage.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { PROVIDER_CORE_CANONICAL_COMMANDS, canonicalCommandSetSha256, normalizeColorEnvironment, resolveProviderCoreCanonicalInvocation, runProviderCoreCanonical } from "../../scripts/run-provider-core-canonical.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as providerCoreRepeatRunner from "../../scripts/run-provider-core-repeat.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { acquireProviderCoreRepeatClaim, PROVIDER_CORE_REPEAT_CLAIM_STALE_MS } from "../../scripts/quality/provider-core/repeat-claim.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { auditProviderCore, validateProviderCoreEvidence } from "../../scripts/quality/provider-core/audit.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { writeProviderCoreTrustedRecord } from "../../scripts/write-provider-core-trusted-record.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { createProviderCoreGitEnvironment, snapshotEnvironment } from "../../scripts/quality/provider-core/execution-context.mjs";
import {
  PROVIDER_CORE_ADAPTER_THRESHOLDS,
  PROVIDER_CORE_COVERAGE_EXCLUDE,
  PROVIDER_CORE_COVERAGE_INCLUDE,
  PROVIDER_CORE_COVERAGE_TESTS,
} from "../../vitest.provider-core.coverage.config.js";
import baseVitestConfig from "../../vitest.config.js";
import providerCoreCoverageConfig from "../../vitest.provider-core.coverage.config.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const temporaryRoots: string[] = [];
const {
  PROVIDER_CORE_REPEAT_ATTEMPTS,
  runProviderCoreRepeat,
} = providerCoreRepeatRunner;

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
  "packages/provider-adapters/test/llm-binding-catalog.test.ts",
  "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
  "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
  "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/tts-request-codecs.test.ts",
  "packages/provider-adapters/test/tts-response-codecs.test.ts",
  "packages/provider-adapters/test/speech-http-transport.test.ts",
  "packages/provider-adapters/test/direct-tts-adapter.test.ts",
  "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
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
  "apps/desktop/test/utility-direct-speech-finalizer.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
  "apps/desktop/test/provider-utility-client.test.ts",
  "apps/desktop/test/standard-services.test.ts",
  "apps/desktop/test/standard-services-adversarial.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/ipc-handlers.test.ts",
  "apps/desktop/test/preload-api.test.ts",
  "tests/contract/provider-core-boundaries.contract.test.ts",
  "tests/contract/provider-http.contract.test.ts",
  "tests/contract/llm-provider-matrix.test.ts",
  "tests/contract/direct-tts-provider-matrix.test.ts",
  "tests/contract/ipc.contract.test.ts",
] as const;

const expectedCanonicalCommands = [
  ["pnpm", ["test:provider-core"]],
  ["pnpm", ["test:provider-core:coverage"]],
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
  candidate: "a".repeat(40),
  kind: "provider-core-repository-toolchain-policy",
  packageJsonBlob: "1".repeat(40),
  pnpmLockBlob: "2".repeat(40),
  policyManifestBlob: "3".repeat(40),
  policySourceSha256: "4".repeat(64),
  pnpmVersion: "11.7.0",
  schemaVersion: 2,
  workflowSetupCount: 6,
  workflowTreeSha256: "5".repeat(64),
});
const repositoryToolchainSource = Object.freeze({
  candidate: "a".repeat(40),
  files: [],
  kind: "provider-core-candidate-policy-source",
  schemaVersion: 1,
});
const candidateToolchainDependency = Object.freeze({
  readCandidateToolchainPolicy: async () => ({
    policy: repositoryToolchainPolicy,
    source: repositoryToolchainSource,
  }),
});

function repositoryToolchainPolicyOutput() {
  return `${JSON.stringify(repositoryToolchainPolicy)}\n`;
}

function gitBlobId(source: string): string {
  const bytes = Buffer.from(source);
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("PROVIDER_CORE gate contract", () => {
  it("runs the frozen focused tests through executable plus argv with no shell", async () => {
    const calls: Array<{
      readonly args: readonly string[];
      readonly executable: string;
      readonly options: { readonly shell: boolean };
    }> = [];
    const context = Object.freeze({
      nodeExecutable: process.execPath,
      repositoryRoot: "/validated/repository",
    });
    let contexts = 0;
    const exitCode = await runProviderCoreTests({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      createContext: async () => {
        contexts += 1;
        return context;
      },
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      nodeCliInvocation: (
        _packageName: string,
        _binName: string,
        args: readonly string[],
        receivedContext: unknown,
      ) => {
        expect(receivedContext).toBe(context);
        return {
          args: ["/validated/vitest.mjs", ...args],
          executable: process.execPath,
        };
      },
      session: "session-12345678",
    });

    expect(PROVIDER_CORE_TESTS).toEqual(expectedTests);
    expect(contexts).toBe(1);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: ["/validated/vitest.mjs", "run", ...expectedTests],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  }, 30_000);

  it("runs the exact coverage config through executable plus argv with no shell", async () => {
    const calls: unknown[] = [];
    const context = Object.freeze({
      nodeExecutable: process.execPath,
      repositoryRoot: "/validated/repository",
    });
    let contexts = 0;
    const exitCode = await runProviderCoreCoverage({
      auditRecords: [{ kind: "ready", pid: 1, session: "session-12345678" }],
      createContext: async () => {
        contexts += 1;
        return context;
      },
      execute: async (executable: string, args: readonly string[], options: any) => {
        calls.push({ args, executable, options });
        return 0;
      },
      nodeCliInvocation: (
        _packageName: string,
        _binName: string,
        args: readonly string[],
        receivedContext: unknown,
      ) => {
        expect(receivedContext).toBe(context);
        return {
          args: ["/validated/vitest.mjs", ...args],
          executable: process.execPath,
        };
      },
      session: "session-12345678",
    });

    expect(PROVIDER_CORE_COVERAGE_ARGS).toEqual([
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.provider-core.coverage.config.ts",
    ]);
    expect(contexts).toBe(1);
    expect(exitCode).toBe(0);
    expect(calls).toEqual([{
      args: [
        "/validated/vitest.mjs",
        "run",
        "--config",
        "vitest.provider-core.coverage.config.ts",
      ],
      executable: process.execPath,
      options: expect.objectContaining({ shell: false }),
    }]);
  }, 30_000);

  it("freezes the immutable canonical order, command hash, and 20-run count", () => {
    expect(PROVIDER_CORE_CANONICAL_COMMANDS).toEqual(expectedCanonicalCommands);
    expect(Object.isFrozen(PROVIDER_CORE_CANONICAL_COMMANDS)).toBe(true);
    expect(PROVIDER_CORE_CANONICAL_COMMANDS.every((entry: unknown) => Object.isFrozen(entry))).toBe(true);
    expect(canonicalCommandSetSha256()).toMatch(/^[a-f0-9]{64}$/u);
    expect(PROVIDER_CORE_REPEAT_ATTEMPTS).toBe(20);
  });

  it("binds the protected dispatch audit to one GitHub SHA after the historical PROVIDER_CORE lanes were retired", async () => {
    const workflowSource = await readFile(
      new URL("../../.github/workflows/desktop-build.yml", import.meta.url),
      "utf8",
    );
    const workflow = parse(workflowSource, { uniqueKeys: true }) as {
      jobs: Record<string, { steps: Array<Record<string, any>> }>;
      on: Record<string, unknown>;
    };
    const localAudit = workflow.jobs["local-audit"];
    const checkout = localAudit?.steps.find((step) =>
      typeof step.uses === "string" && step.uses.startsWith("actions/checkout@"));
    const dispatchPolicy = localAudit?.steps.find((step) =>
      step.name === "Assert dispatch policy");
    const gate = localAudit?.steps.find((step) =>
      step.name === "Local gate and audit");

    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.jobs)).toEqual([
      "local-audit",
      "package-target",
      "real-media",
      "aggregate-audit",
      "publish",
    ]);
    expect(workflow.jobs.package).toBeUndefined();
    expect(workflow.jobs["provider-core-contract"]).toBeUndefined();
    expect(workflow.jobs["provider-core-audit"]).toBeUndefined();
    expect(checkout?.with).toEqual(expect.objectContaining({
      ref: "${{ github.sha }}",
    }));
    expect(dispatchPolicy?.env).toEqual(expect.objectContaining({
      RELEASE_HARDENING_CANDIDATE_SHA: "${{ inputs.candidate_sha }}",
    }));
    expect(dispatchPolicy?.run).toBe(
      "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/aggregate-audit.mjs assert-dispatch",
    );
    expect(gate?.run).toBe("pnpm release-hardening:gate\npnpm release-hardening:audit\n");
  });

  it("writes one exact contract wrapper without serializing ambient environment", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-trusted-writer-"));
    temporaryRoots.push(root);
    const subject = join(root, "repeat-summary.json");
    const output = join(root, "trusted", "contract.json");
    await writeFile(subject, "trusted summary\n", "utf8");
    const record = await writeProviderCoreTrustedRecord({
      lane: "contract",
      output,
      subject,
    }, {
      architecture: "x64",
      environment: {
        GITHUB_JOB: "provider-core-contract",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_RUN_ID: "424242",
        GITHUB_WORKFLOW_REF:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
        GITHUB_WORKFLOW_SHA: "a".repeat(40),
        ONEPIX_EVIDENCE_CANDIDATE: "a".repeat(40),
        ONEPIX_PROVIDER_CORE_PRODUCER_RESULT: "success",
        SECRET_SHOULD_NOT_APPEAR: "never serialize this",
      },
      gitHead: async () => "a".repeat(40),
      now: () => new Date("2026-07-30T01:00:00.000Z"),
      platform: "darwin",
      repositoryRoot: root,
    });

    expect(record).toEqual({
      candidate: "a".repeat(40),
      created_at: "2026-07-30T01:00:00.000Z",
      job: "provider-core-contract",
      invocation_id:
        "https://github.com/OnePix-ai/onePix/actions/runs/424242/attempts/2",
      lane: "contract",
      platform: "darwin-x64",
      producer_result: "success",
      repository: "OnePix-ai/onePix",
      run_attempt: "2",
      run_id: "424242",
      runtime_target: null,
      schema_version: 2,
      source_digest: "a".repeat(40),
      status: "PASS",
      subject_path: "repeat-summary.json",
      subject_sha256: createHash("sha256")
        .update("trusted summary\n")
        .digest("hex"),
      trust_scope: "github-actions-attested-v1",
      workflow_ref:
        "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
      workflow_sha: "a".repeat(40),
    });
    expect(await readFile(output, "utf8")).not.toContain(
      "SECRET_SHOULD_NOT_APPEAR",
    );
    expect(await readFile(output, "utf8")).not.toContain(
      "never serialize this",
    );
  });

  it.each([
    ["missing run id", { GITHUB_RUN_ID: undefined }],
    ["non-decimal run id", { GITHUB_RUN_ID: "run-42" }],
    ["zero run attempt", { GITHUB_RUN_ATTEMPT: "0" }],
    ["arbitrary producer job", { GITHUB_JOB: "other-job" }],
    ["candidate mismatch", {}, "b".repeat(40)],
  ])("rejects trusted wrapper %s", async (_name, environmentOverride, head?: string) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-trusted-invalid-"));
    temporaryRoots.push(root);
    const subject = join(root, "summary.json");
    await writeFile(subject, "summary\n", "utf8");
    const environment = {
      GITHUB_JOB: "provider-core-contract",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "424242",
      GITHUB_WORKFLOW_REF:
        "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
      GITHUB_WORKFLOW_SHA: "a".repeat(40),
      ONEPIX_EVIDENCE_CANDIDATE: "a".repeat(40),
      ONEPIX_PROVIDER_CORE_PRODUCER_RESULT: "success",
      ...environmentOverride,
    };

    await expect(writeProviderCoreTrustedRecord({
      lane: "contract",
      output: join(root, "contract.json"),
      subject,
    }, {
      architecture: "x64",
      environment,
      gitHead: async () => head ?? "a".repeat(40),
      platform: "darwin",
      repositoryRoot: root,
    })).rejects.toThrow("PROVIDER_CORE trusted evidence");
  });

  it.each([
    ["unknown lane", { lane: "other" }],
    ["missing package target", { lane: "package" }],
    ["unknown package target", {
      lane: "package",
      runtimeTarget: "linux-x64",
    }],
  ])("rejects trusted wrapper %s", async (_name, options) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-trusted-lane-"));
    temporaryRoots.push(root);
    const subject = join(root, "scan.json");
    await writeFile(subject, "scan\n", "utf8");

    await expect(writeProviderCoreTrustedRecord({
      ...options,
      output: join(root, "record.json"),
      subject,
    }, {
      architecture: "x64",
      environment: {
        GITHUB_JOB: "package",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RUN_ID: "424242",
        GITHUB_WORKFLOW_REF:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main",
        GITHUB_WORKFLOW_SHA: "a".repeat(40),
        ONEPIX_EVIDENCE_CANDIDATE: "a".repeat(40),
        ONEPIX_PROVIDER_CORE_PRODUCER_RESULT: "success",
      },
      gitHead: async () => "a".repeat(40),
      platform: "darwin",
      repositoryRoot: root,
    })).rejects.toThrow("PROVIDER_CORE trusted evidence");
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
    expect(PROVIDER_CORE_CANONICAL_COMMANDS.map((_command: unknown, index: number) =>
      resolveProviderCoreCanonicalInvocation(index, repositoryRoot, {
        nodeCliInvocation,
      }))).toEqual([
      {
        args: ["/validated/repository/scripts/run-provider-core-tests.mjs"],
        cwd: repositoryRoot,
        executable: process.execPath,
      },
      {
        args: ["/validated/repository/scripts/run-provider-core-coverage.mjs"],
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

  it("refuses to derive policy from mutable live repository files", async () => {
    const { readProviderCoreToolchainPolicy } = await import(
      // @ts-expect-error Executable Node scripts intentionally have no declaration files.
      "../../scripts/quality/provider-core/toolchain-policy.mjs"
    );
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-toolchain-policy-"));
    temporaryRoots.push(root);
    const workflowsRoot = join(root, ".github", "workflows");
    const actionSha = "f40ffcd9367d9f12939873eb1018b921a783ffaa";
    const workflow = (uses: string, version: string) => `
name: PROVIDER_CORE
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

    await expect(readProviderCoreToolchainPolicy({
      environment: {
        npm_config_user_agent: "pnpm/99.0.0",
        npm_execpath: "/tmp/fake-pnpm.cjs",
        PATH: "/tmp/fake-bin",
      },
      repositoryRoot: root,
    })).rejects.toThrow();

    await writeFile(
      join(workflowsRoot, "first.yml"),
      workflow("pnpm/action-setup@v4", "11.7.0"),
      "utf8",
    );
    await expect(readProviderCoreToolchainPolicy({
      repositoryRoot: root,
    })).rejects.toThrow();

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
    await expect(readProviderCoreToolchainPolicy({
      repositoryRoot: root,
    })).rejects.toThrow();
  });

  it("derives schema 2 policy only from verified candidate blobs", async () => {
    const { deriveProviderCoreToolchainPolicyFromSource } = await import(
      // @ts-expect-error Executable Node scripts intentionally have no declaration files.
      "../../scripts/quality/provider-core/toolchain-policy.mjs"
    );
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-policy-source-"));
    temporaryRoots.push(root);
    const actionSha = "f40ffcd9367d9f12939873eb1018b921a783ffaa";
    const workflowPath = ".github/workflows/provider-core.yml";
    const workflow = `
name: PROVIDER_CORE
jobs:
  test:
    steps:
      - uses: pnpm/action-setup@${actionSha}
        with:
          version: "11.7.0"
`;
    const packageJson = `${JSON.stringify({
      packageManager: "pnpm@11.7.0",
    })}\n`;
    const lockfile = "lockfileVersion: '9.0'\n";
    const policyManifest = `${JSON.stringify({
      actionSetupSha: actionSha,
      kind: "provider-core-toolchain-policy-manifest",
      lockfileVersion: "9.0",
      pnpmVersion: "11.7.0",
      schemaVersion: 1,
      workflows: [{
        actions: [{
          count: 1,
          uses: `pnpm/action-setup@${actionSha}`,
        }],
        path: workflowPath,
        setupCount: 1,
        sha256: createHash("sha256").update(workflow).digest("hex"),
      }],
    })}\n`;
    const files = ([
      ["package.json", packageJson],
      ["pnpm-lock.yaml", lockfile],
      ["scripts/quality/provider-core/toolchain-policy.json", policyManifest],
      [workflowPath, workflow],
    ] as const).map(([path, content]) => ({
      blobId: gitBlobId(content),
      contentBase64: Buffer.from(content).toString("base64"),
      path,
    }));
    const source = {
      candidate: "a".repeat(40),
      files,
      kind: "provider-core-candidate-policy-source",
      schemaVersion: 2,
    };

    await mkdir(join(root, ".github", "workflows"), { recursive: true });
    await mkdir(join(root, "node_modules", "yaml"), { recursive: true });
    await writeFile(
      join(root, ".github", "workflows", "untracked.yml"),
      workflow.replace(actionSha, "0".repeat(40)),
      "utf8",
    );
    await writeFile(
      join(root, "node_modules", "yaml", "index.js"),
      "throw new Error('shadow parser executed');\n",
      "utf8",
    );

    const policy = await deriveProviderCoreToolchainPolicyFromSource(source, {
      repositoryRoot: root,
    });
    expect(policy).toEqual({
      actionSetupSha: actionSha,
      candidate: "a".repeat(40),
      kind: "provider-core-repository-toolchain-policy",
      packageJsonBlob: files[0]?.blobId,
      pnpmLockBlob: files[1]?.blobId,
      policyManifestBlob: files[2]?.blobId,
      policySourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      pnpmVersion: "11.7.0",
      schemaVersion: 2,
      workflowSetupCount: 1,
      workflowTreeSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });

    const mutated = structuredClone(source);
    mutated.files[3]!.contentBase64 = Buffer.from(
      workflow.replace("11.7.0", "11.9.0"),
    ).toString("base64");
    await expect(deriveProviderCoreToolchainPolicyFromSource(mutated))
      .rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");
    await expect(deriveProviderCoreToolchainPolicyFromSource({
      ...source,
      schemaVersion: 0,
    })).rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");

    const nestedWithWorkflow = `
name: PROVIDER_CORE
jobs:
  test:
    steps:
      - uses: pnpm/action-setup@${actionSha}
        env:
          with:
            version: "11.7.0"
`;
    const nestedWithManifest = `${JSON.stringify({
      ...JSON.parse(policyManifest),
      workflows: [{
        actions: [{
          count: 1,
          uses: `pnpm/action-setup@${actionSha}`,
        }],
        path: workflowPath,
        setupCount: 1,
        sha256: createHash("sha256").update(nestedWithWorkflow).digest("hex"),
      }],
    })}\n`;
    const nestedWithSource = structuredClone(source);
    for (const [path, content] of ([
      [workflowPath, nestedWithWorkflow],
      ["scripts/quality/provider-core/toolchain-policy.json", nestedWithManifest],
    ] as const)) {
      const file = nestedWithSource.files.find((entry) => entry.path === path)!;
      file.blobId = gitBlobId(content);
      file.contentBase64 = Buffer.from(content).toString("base64");
    }
    await expect(deriveProviderCoreToolchainPolicyFromSource(nestedWithSource))
      .rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");

    const nullPackageSource = structuredClone(source);
    const nullPackage = nullPackageSource.files.find(
      (entry) => entry.path === "package.json",
    )!;
    nullPackage.blobId = gitBlobId("null\n");
    nullPackage.contentBase64 = Buffer.from("null\n").toString("base64");
    await expect(deriveProviderCoreToolchainPolicyFromSource(nullPackageSource))
      .rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");
  });

  it("rejects candidate policy blobs whose cumulative source exceeds the bound", async () => {
    const { readProviderCoreCandidatePolicySource } = await import(
      // @ts-expect-error Executable Node scripts intentionally have no declaration files.
      "../../scripts/quality/provider-core/toolchain-policy.mjs"
    );
    const large = "x".repeat(3 * 1024 * 1024);
    const small = "workflow\n";
    const largeBlob = gitBlobId(large);
    const smallBlob = gitBlobId(small);
    const entries = [
      { blobId: largeBlob, path: "package.json" },
      { blobId: largeBlob, path: "pnpm-lock.yaml" },
      { blobId: largeBlob, path: "scripts/quality/provider-core/toolchain-policy.json" },
      { blobId: smallBlob, path: ".github/workflows/provider-core.yml" },
    ];
    const tree = Buffer.from(entries.map(({ blobId, path }) =>
      `100644 blob ${blobId} ${blobId === largeBlob ? large.length : small.length}\t${path}\0`).join(""));

    await expect(readProviderCoreCandidatePolicySource({
      candidate: "a".repeat(40),
      gitEnvironment: Object.freeze({ LANG: "C" }),
      gitExecutable: "/usr/bin/git",
      gitBytes: async (args: readonly string[]) =>
        args.includes("ls-tree")
          ? tree
          : Buffer.from(args[2] === largeBlob ? large : small),
      repositoryRoot: "/controlled/repository",
    })).rejects.toThrow("PROVIDER_CORE candidate policy source exceeds byte limit");
  });

  it("ignores local Git replacement refs when reading candidate policy blobs", async () => {
    const { readProviderCoreCandidatePolicySource } = await import(
      // @ts-expect-error Executable Node scripts intentionally have no declaration files.
      "../../scripts/quality/provider-core/toolchain-policy.mjs"
    );
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-replace-ref-"));
    temporaryRoots.push(root);
    const workflowRoot = join(root, ".github", "workflows");
    await mkdir(join(root, "scripts", "quality", "provider-core"), { recursive: true });
    await mkdir(workflowRoot, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: root });
    await execFileAsync("git", ["config", "user.email", "provider-core@example.invalid"], {
      cwd: root,
    });
    await execFileAsync("git", ["config", "user.name", "PROVIDER_CORE Test"], {
      cwd: root,
    });
    const writeCandidate = async (packageManager: string) => {
      await writeFile(
        join(root, "package.json"),
        `${JSON.stringify({ packageManager })}\n`,
        "utf8",
      );
      await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      await writeFile(
        join(root, "scripts", "quality", "provider-core/toolchain-policy.json"),
        "{}\n",
      );
      await writeFile(join(workflowRoot, "provider-core.yml"), "name: PROVIDER_CORE\n");
      await execFileAsync("git", ["add", "."], { cwd: root });
      await execFileAsync("git", ["commit", "-m", packageManager], {
        cwd: root,
      });
      return (await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: root,
      })).stdout.trim();
    };
    const candidate = await writeCandidate("pnpm@11.7.0");
    const replacement = await writeCandidate("pnpm@99.0.0");
    await execFileAsync("git", ["replace", candidate, replacement], {
      cwd: root,
    });

    const source = await readProviderCoreCandidatePolicySource({
      candidate,
      gitEnvironment: createProviderCoreGitEnvironment(process.env),
      gitExecutable: (await realpath("/usr/bin/git")),
      repositoryRoot: root,
    });
    const packageJson = source.files.find(
      (file: { readonly path: string }) => file.path === "package.json",
    );
    expect(
      Buffer.from(packageJson.contentBase64, "base64").toString("utf8"),
    ).toBe(`${JSON.stringify({ packageManager: "pnpm@11.7.0" })}\n`);
  });

  it("records approved pnpm from a guarded repository policy probe before canonical commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-version-"));
    temporaryRoots.push(root);
    const calls: Array<{
      readonly args: readonly string[];
      readonly env: NodeJS.ProcessEnv;
      readonly input?: string;
    }> = [];
    const record = await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-version-probe",
    }, {
      auditRecords: [{ kind: "ready", pid: 1, session: "session-version-probe" }],
      execute: async (_executable: string, args: readonly string[], options: any) => {
        calls.push({ args, env: options.env, input: options.input });
        return {
          exitCode: 0,
          output: args[0] === "/validated/provider-core/toolchain-policy.mjs"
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
      readCandidateToolchainPolicy: async () => ({
        policy: repositoryToolchainPolicy,
        source: repositoryToolchainSource,
      }),
      pnpmInvocation: () => {
        throw new Error("canonical must not resolve or execute ambient pnpm");
      },
      toolchainPolicyInvocation: () => ({
        args: [
          "/validated/provider-core/toolchain-policy.mjs",
          "--candidate-source-stdin",
        ],
        executable: process.execPath,
      }),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({ ONEPIX_PROVIDER_CORE_NETWORK_SESSION: "authenticated" }),
      }),
      session: "session-version-probe",
    });

    expect(calls).toHaveLength(8);
    expect(calls[0]?.args).toEqual([
      "/validated/provider-core/toolchain-policy.mjs",
      "--candidate-source-stdin",
    ]);
    expect(calls[0]?.env.ONEPIX_PROVIDER_CORE_NETWORK_SESSION).toBe("authenticated");
    expect(calls[0]?.input).toBe(`${JSON.stringify(repositoryToolchainSource)}\n`);
    expect(record.pnpmVersion).toBe("11.7.0");
    expect(record.pnpmVersionSource).toBe("repository-policy");
    expect(record.schema_version).toBe(2);
    expect(record.toolchainPolicy).toEqual(repositoryToolchainPolicy);
    expect(record.versionProbe).toEqual(expect.objectContaining({
      actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
      args: ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
      commandSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      executable: "node",
      exitCode: 0,
      externalConnections: 0,
      kind: "repository-policy",
      outputSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      policySourceSha256: repositoryToolchainPolicy.policySourceSha256,
      workflowSetupCount: 6,
    }));
  });

  it("uses the frozen execution context for canonical host identity and subprocesses", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-frozen-context-"));
    temporaryRoots.push(root);
    const capturedNode = join(root, "captured-node");
    await writeFile(capturedNode, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(capturedNode, 0o755);
    const capturedEnvironment = Object.freeze({
      CAPTURED_ONLY: "yes",
      PATH: "/captured/bin",
    });
    const executables: string[] = [];
    const environments: NodeJS.ProcessEnv[] = [];
    const phases: string[] = [];
    const record = await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-frozen-context",
    }, {
      executionContext: Object.freeze({
        architecture: "x64",
        argv: Object.freeze([]),
        environment: capturedEnvironment,
        execArgv: Object.freeze([]),
        gitEnvironment: Object.freeze({}),
        gitExecutable: "/captured/git",
        nodeExecutable: capturedNode,
        pid: 4242,
        platform: "linux",
        repositoryRoot,
      }),
      execute: async (
        executable: string,
        args: readonly string[],
        options: { readonly env: NodeJS.ProcessEnv },
      ) => {
        executables.push(executable);
        environments.push(options.env);
        return {
          exitCode: 0,
          output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
            ? repositoryToolchainPolicyOutput()
            : "ok\n",
        };
      },
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      readCandidateToolchainPolicy: async () => ({
        policy: repositoryToolchainPolicy,
        source: repositoryToolchainSource,
      }),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await (() => {
          phases.push(context.phase);
          return run(context.env);
        })(),
      }),
    });

    expect(record).toMatchObject({
      architecture: "x64",
      platform: "linux",
    });
    expect(executables).toEqual(Array(8).fill(capturedNode));
    expect(environments).toHaveLength(8);
    for (const environment of environments) {
      expect(environment).toMatchObject(capturedEnvironment);
    }
    expect(phases).toEqual([
      "repository-policy",
      "test",
      "coverage",
      "integration",
      "renderer",
      "renderer-layout",
      "build",
      "e2e",
    ]);
  });

  it("blocks canonical evidence for an untracked influencing file", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-untracked-gate-"));
    temporaryRoots.push(root);
    const execute = vi.fn();
    const readCandidateToolchainPolicy = vi.fn();

    await expect(runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-untracked-gate",
    }, {
      execute,
      git: async (args: readonly string[]) => {
        if (args[0] === "status") {
          return "?? scripts/influencing-gate.mjs\0";
        }
        return cleanCandidateGit(args);
      },
      readCandidateToolchainPolicy,
    })).rejects.toThrow("dirty");

    expect(readCandidateToolchainPolicy).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("requires nested audit evidence from canonical test and coverage commands", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-nested-contract-"));
    temporaryRoots.push(root);
    await expect(runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-nested-contract",
    }, {
      ...candidateToolchainDependency,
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
    })).rejects.toThrow("PROVIDER_CORE canonical test gates require nested audit evidence");
  });

  it("records a failed generation without publishing canonical PASS evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-failed-generation-"));
    temporaryRoots.push(root);
    let executions = 0;

    await expect(runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-failed-generation",
    }, {
      ...candidateToolchainDependency,
      clock: {
        now: (() => {
          let value = Date.parse("2026-07-30T01:00:00.000Z");
          return () => new Date(value += 1_000);
        })(),
      },
      execute: async () => {
        executions += 1;
        return executions === 1
          ? { exitCode: 0, output: repositoryToolchainPolicyOutput() }
          : { exitCode: 17, output: "failed\n" };
      },
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({}),
      }),
    })).rejects.toThrow("PROVIDER_CORE canonical command 1 failed with exit 17");

    const localRoot = join(
      root,
      "test-results",
      "provider-core",
      "a".repeat(40),
      "local",
    );
    const failed = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    expect(failed.status).toBe("failed");
    await expect(readFile(join(localRoot, "canonical.json"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    "../outside",
    "/absolute/run",
    "nested/run",
    "nested\\run",
    "provider-core..run",
  ])("rejects destructive run id %s before filesystem access", async (runId) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-run-id-"));
    temporaryRoots.push(root);
    const sentinel = join(root, "outside");
    await writeFile(sentinel, "keep\n", "utf8");
    await expect(runProviderCoreCanonical({
      evidenceRoot: root,
      runId,
    }, {
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      versions: () => ({ node: process.version, pnpm: "11.7.0" }),
    })).rejects.toThrow("PROVIDER_CORE canonical run id is invalid");
    await expect(readFile(sentinel, "utf8")).resolves.toBe("keep\n");
  });

  it("rejects a symlinked runs directory without deleting its target", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-run-link-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const localRoot = join(root, "test-results", "provider-core", candidate, "local");
    const target = join(root, "outside-runs");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "keep.txt"), "keep\n", "utf8");
    await mkdir(localRoot, { recursive: true });
    await symlink(target, join(localRoot, "runs"));

    await expect(runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-safe-run",
    }, {
      ...candidateToolchainDependency,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      versions: () => ({ node: process.version, pnpm: "11.7.0" }),
    })).rejects.toThrow("PROVIDER_CORE evidence path cannot contain symbolic links");
    await expect(readFile(join(target, "keep.txt"), "utf8")).resolves.toBe("keep\n");
  });

  it.each(["test-results", "candidate-directory"] as const)(
    "rejects a statically symlinked canonical %s ancestor before recursive reset",
    async (replaced) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-reset-link-"));
      const outside = await mkdtemp(join(tmpdir(), "onepix-provider-core-reset-target-"));
      temporaryRoots.push(root, outside);
      const candidate = "a".repeat(40);
      let attackedLocalRoot;
      if (replaced === "test-results") {
        attackedLocalRoot = join(outside, "provider-core", candidate, "local");
        await symlink(outside, join(root, "test-results"), "dir");
      } else {
        const candidateParent = join(root, "test-results", "provider-core");
        await mkdir(candidateParent, { recursive: true });
        attackedLocalRoot = join(outside, "local");
        await symlink(
          outside,
          join(candidateParent, candidate),
          "dir",
        );
      }
      await mkdir(attackedLocalRoot, { recursive: true });
      const sentinel = join(attackedLocalRoot, "keep.txt");
      await writeFile(sentinel, "keep\n", "utf8");

      await expect(runProviderCoreCanonical({
        evidenceRoot: root,
        runId: "canonical-reset-ancestor",
      }, {
        ...candidateToolchainDependency,
        auditRecords: [{
          kind: "ready",
          pid: 1,
          session: "session-reset-ancestor",
        }],
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
      })).rejects.toThrow(
        "PROVIDER_CORE evidence path cannot contain symbolic links",
      );
      await expect(readFile(sentinel, "utf8")).resolves.toBe("keep\n");
    },
  );

  it.each(["local", "runs"] as const)(
    "rejects a statically replaced repeat %s root before reading or writing generation evidence",
    async (replaced) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-link-"));
      temporaryRoots.push(root);
      const candidate = "a".repeat(40);
      const localRoot = join(root, "test-results", "provider-core", candidate, "local");
      await runProviderCoreCanonical({
        evidenceRoot: root,
        runId: "canonical-repeat-link",
      }, {
        ...candidateToolchainDependency,
        auditRecords: [{ kind: "ready", pid: 1, session: "session-repeat-link" }],
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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

      await expect(runProviderCoreRepeat({
        evidenceRoot: root,
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        nonce: "staticsymlink",
        now: () => new Date("2026-07-29T01:00:00.000Z"),
        runCanonical: async () => {
          callbacks += 1;
          throw new Error("repeat callback must not run");
        },
      })).rejects.toThrow("PROVIDER_CORE evidence path cannot contain symbolic links");

      expect(callbacks).toBe(0);
      const preservedGeneration = replaced === "local"
        ? join(target, "generation.json")
        : generationPath;
      await expect(readFile(preservedGeneration, "utf8"))
        .resolves.toBe(generationBefore);
    },
  );

  it.each(["test-results", "candidate-directory"] as const)(
    "rejects a symlinked repeat %s ancestor without touching its outside target",
    async (replaced) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-ancestor-"));
      temporaryRoots.push(root);
      const candidate = "a".repeat(40);
      await runProviderCoreCanonical({
        evidenceRoot: root,
        runId: "canonical-repeat-ancestor",
      }, {
        ...candidateToolchainDependency,
        auditRecords: [{
          kind: "ready",
          pid: 1,
          session: "session-repeat-ancestor",
        }],
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
      const replacedPath = replaced === "test-results"
        ? join(root, "test-results")
        : join(root, "test-results", "provider-core", candidate);
      const target = join(root, `outside-${replaced}`);
      await rename(replacedPath, target);
      await symlink(target, replacedPath, "dir");
      const sentinel = join(target, "outside-sentinel.txt");
      await writeFile(sentinel, "keep\n");
      let callbacks = 0;

      await expect(runProviderCoreRepeat({
        evidenceRoot: root,
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        nonce: "ancestorlink",
        runCanonical: async () => {
          callbacks += 1;
          throw new Error("repeat callback must not run");
        },
      })).rejects.toThrow("PROVIDER_CORE evidence path cannot contain symbolic links");

      expect(callbacks).toBe(0);
      await expect(readFile(sentinel, "utf8")).resolves.toBe("keep\n");
      const preservedGeneration = replaced === "test-results"
        ? join(target, "provider-core", candidate, "local", "generation.json")
        : join(target, "local", "generation.json");
      await expect(readFile(preservedGeneration, "utf8"))
        .resolves.toContain('"status":"canonical-passed"');
    },
  );

  it("recovers a stale repeat claim before validating canonical shape", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-stale-entry-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-stale-entry",
    }, {
      ...candidateToolchainDependency,
      auditRecords: [{
        kind: "ready",
        pid: 1,
        session: "session-stale-entry",
      }],
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
    const localRoot = join(root, "test-results", "provider-core", candidate, "local");
    const generation = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    await writeFile(join(localRoot, "repeat-claim.json"), JSON.stringify({
      candidate,
      createdAtMs: 1,
      generationId: generation.generation_id,
      ownerToken: "crashed-repeat-owner",
      pid: 44,
    }));

    await expect(runProviderCoreRepeat({
      claimDependencies: {
        isProcessActive: () => false,
        now: () => 2 + PROVIDER_CORE_REPEAT_CLAIM_STALE_MS,
        ownerToken: () => "replacement-repeat-owner",
        pid: 1234,
      },
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "stalerecovery",
      now: () => new Date("2030-07-30T02:00:00.000Z"),
      runCanonical: async () => {
        throw new Error("stale repeat recovery reached attempt");
      },
    })).rejects.toThrow("stale repeat recovery reached attempt");
    await expect(access(join(localRoot, "repeat-claim.json")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects repeat before canonical without deleting stale evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-generation-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const localRoot = join(root, "test-results", "provider-core", candidate, "local");
    const stale = join(localRoot, "runs", "stale-run", "stale.log");
    await mkdir(join(localRoot, "runs", "stale-run"), { recursive: true });
    await writeFile(stale, "stale\n", "utf8");

    await expect(runProviderCoreRepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "freshgeneration",
      now: () => new Date("2026-07-29T01:00:00.000Z"),
    })).rejects.toThrow("PROVIDER_CORE repeat requires a completed canonical generation");
    await expect(readFile(stale, "utf8")).resolves.toBe("stale\n");
  });

  it("captures the repeat candidate with the canonical tracked snapshot tuple", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-snapshot-"));
    temporaryRoots.push(root);
    const calls: string[][] = [];

    await expect(runProviderCoreRepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => {
        calls.push([...args]);
        return cleanCandidateGit(args);
      },
      nonce: "sharedsnapshot",
    })).rejects.toThrow("PROVIDER_CORE repeat requires a completed canonical generation");

    expect(calls).toEqual([
      ["rev-parse", "HEAD"],
      ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
      ["ls-files", "-s", "-z"],
      ["rev-parse", "HEAD"],
    ]);
  });

  it("lets the authenticated public repeat reach its exact nested canonical child", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-public-repeat-"));
    temporaryRoots.push(root);
    let tick = Date.parse("2026-07-30T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-public-repeat",
    }, {
      ...candidateToolchainDependency,
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
      "provider-core",
      "a".repeat(40),
      "local",
    );
    const generation = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    const probePath = join(root, "public-repeat-probe.mjs");
    const auditPath = join(root, "public-repeat-audit.jsonl");
    const repeatWrapper = join(repositoryRoot, "scripts", "run-provider-core-repeat.mjs");
    const repeatRuntime = join(
      repositoryRoot,
      "scripts",
      "run-provider-core-repeat.runtime.mjs",
    );
    const canonicalWrapper = join(
      repositoryRoot,
      "scripts",
      "run-provider-core-canonical.mjs",
    );
    const guardPath = join(repositoryRoot, "scripts", "quality", "provider-core/network-guard.mjs");
    const authKey = "d".repeat(64);
    const session = "provider-core-task17-public-repeat";
    await writeFile(probePath, `
      import { EventEmitter } from "node:events";
      import { realpathSync, writeFileSync } from "node:fs";
      import { createRequire } from "node:module";
      import { pathToFileURL } from "node:url";

      const require = createRequire(${JSON.stringify(join(repositoryRoot, "package.json"))});
      const childProcess = require("node:child_process");
      const nativeCalls = [];
      childProcess.spawn = (command, args, options) => {
        nativeCalls.push({
          args,
          command,
          cwd: options.cwd,
          hasSignal: options.signal instanceof AbortSignal,
          session: options.env.ONEPIX_PROVIDER_CORE_NETWORK_SESSION,
          shell: options.shell,
          stdio: options.stdio,
        });
        const child = new EventEmitter();
        child.pid = 1234;
        queueMicrotask(() => child.emit("exit", 17, null));
        return child;
      };

      const execution = await import(${JSON.stringify(
        pathToFileURL(join(repositoryRoot, "scripts", "quality", "provider-core", "execution-context.mjs")).href,
      )});
      const policy = await import(${JSON.stringify(
        pathToFileURL(join(repositoryRoot, "scripts", "quality", "provider-core", "network-policy.mjs")).href,
      )});
      const publicEntrypoint = await import(${JSON.stringify(
        pathToFileURL(join(repositoryRoot, "scripts", "quality", "provider-core", "public-entrypoint.mjs")).href,
      )});
      const nodeExecutable = realpathSync(process.execPath);
      const repeatWrapper = realpathSync(${JSON.stringify(repeatWrapper)});
      const repeatRuntime = realpathSync(${JSON.stringify(repeatRuntime)});
      const guardImport = "--import=" + pathToFileURL(
        realpathSync(${JSON.stringify(guardPath)}),
      ).href;
      const environment = {
        ...process.env,
        NODE_OPTIONS: guardImport,
        ONEPIX_PROVIDER_CORE_NETWORK_AUDIT_FILE: ${JSON.stringify(auditPath)},
        ONEPIX_PROVIDER_CORE_NETWORK_AUTH: ${JSON.stringify(authKey)},
        ONEPIX_PROVIDER_CORE_NETWORK_SESSION: ${JSON.stringify(session)},
      };
      const context = await execution.createProviderCoreExecutionContext({
        repositoryRoot: realpathSync(${JSON.stringify(repositoryRoot)}),
        snapshot: execution.captureProviderCoreBootstrapSnapshot({
          arch: process.arch,
          argv: [nodeExecutable, repeatWrapper],
          env: environment,
          execArgv: [],
          execPath: nodeExecutable,
          pid: process.pid,
          platform: process.platform,
        }),
      });
      writeFileSync(
        ${JSON.stringify(auditPath)},
        JSON.stringify({
          kind: "ready",
          pid: process.pid,
          session: ${JSON.stringify(session)},
        }) + "\\n",
      );
      const stop = policy.installProviderCoreNetworkGuard(
        policy.createProviderCoreProcessAudit(
          ${JSON.stringify(auditPath)},
          ${JSON.stringify(session)},
        ),
        {
          allowedExecutablesJson: JSON.stringify([nodeExecutable]),
          allowedNodeEntrypointsJson: JSON.stringify([repeatRuntime]),
          auditPath: ${JSON.stringify(auditPath)},
          authKey: ${JSON.stringify(authKey)},
          context,
          expandInstalledPolicy: true,
          nodeOptions: guardImport,
          session: ${JSON.stringify(session)},
        },
      );
      let message;
      try {
        await publicEntrypoint.runProviderCorePublicEntrypoint({
          runtimeUrl: pathToFileURL(repeatRuntime),
          run: (runtime, activeContext) => runtime.runProviderCoreRepeatCli({
            repeatDependencies: {
              evidenceRoot: ${JSON.stringify(root)},
              executionContext: activeContext,
              git: async (args) => {
                if (args[0] === "rev-parse") return "a".repeat(40);
                if (args[0] === "status") return "";
                if (args[0] === "ls-files") {
                  return "100644 blob 0\\tpackage.json";
                }
                throw new Error("unexpected Git command: " + args.join(" "));
              },
              nonce: "task17nonce",
              now: () => new Date("2026-07-30T02:00:00.000Z"),
            },
          }),
        });
      } catch (error) {
        message = error?.message;
      } finally {
        stop();
      }
      const records = await policy.readProviderCoreNetworkAudit(
        ${JSON.stringify(auditPath)},
      );
      process.stdout.write(JSON.stringify({
        external: records.filter(({ kind }) => kind === "external").length,
        message,
        nativeCalls,
      }));
    `, "utf8");

    const result = await execFileAsync(process.execPath, [probePath]);
    expect(JSON.parse(result.stdout)).toEqual({
      external: 0,
      message: "PROVIDER_CORE canonical attempt 1 failed with exit 17",
      nativeCalls: [{
        args: [
          canonicalWrapper,
          "--expected-candidate",
          "a".repeat(40),
          "--repeat-attempt",
          "1",
          "--generation-id",
          generation.generation_id,
          "--run-id",
          "repeat-01-task17nonce",
        ],
        command: await realpath(process.execPath),
        cwd: repositoryRoot,
        hasSignal: true,
        session,
        shell: false,
        stdio: "inherit",
      }],
    });
  }, 30_000);

  it("turns CLI termination into awaited owner-safe repeat cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-signal-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-repeat-signal",
    }, {
      ...candidateToolchainDependency,
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
    expect(typeof providerCoreRepeatRunner.runProviderCoreRepeatCli).toBe("function");
    const signalSource = new EventEmitter();
    let attemptStarted!: () => void;
    const started = new Promise<void>((resolvePromise) => {
      attemptStarted = resolvePromise;
    });
    const repeat = providerCoreRepeatRunner.runProviderCoreRepeatCli({
      repeatDependencies: {
        evidenceRoot: root,
        git: async (args: readonly string[]) => cleanCandidateGit(args),
        nonce: "ownersafesignal",
        now: clock.now,
        runCanonical: async (_attempt: number, context: any) => {
          attemptStarted();
          await new Promise((_resolve, reject) => {
            const abort = () => reject(new Error("PROVIDER_CORE repeat aborted"));
            if (context.signal?.aborted) {
              abort();
            } else {
              context.signal?.addEventListener("abort", abort, { once: true });
            }
          });
        },
      },
      signalSource,
    });
    await started;
    signalSource.emit("SIGINT");
    await expect(repeat).rejects.toThrow("PROVIDER_CORE repeat aborted");
    expect(signalSource.listenerCount("SIGINT")).toBe(0);
    expect(signalSource.listenerCount("SIGTERM")).toBe(0);

    const localRoot = join(root, "test-results", "provider-core", candidate, "local");
    const generation = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    expect(generation.status).toBe("failed");
    const probe = await acquireProviderCoreRepeatClaim(localRoot, {
      candidate,
      generationId: generation.generation_id,
    });
    await probe.release();
  });

  it("runs canonical and repeat in one fresh production-owned generation to LOCAL_PASS", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-orchestration-"));
    temporaryRoots.push(root);
    const candidate = "a".repeat(40);
    const stale = join(
      root,
      "test-results",
      "provider-core",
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
      ...candidateToolchainDependency,
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
          ? repositoryToolchainPolicyOutput()
          : "ok\n",
      }),
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      runNetworkAudit: async (run: any, context: any) => ({
        audit: auditSummary(
          context.kind === "command" && context.commandIndex < 2 ? 1 : 0,
        ),
        value: await run({ ONEPIX_PROVIDER_CORE_NETWORK_SESSION: "authenticated" }),
      }),
    };
    const canonical = await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-production-generation",
    }, canonicalDependencies);
    const localRoot = join(root, "test-results", "provider-core", candidate, "local");
    const canonicalGeneration = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    expect(canonicalGeneration.status).toBe("canonical-passed");
    let claims = 0;
    let releases = 0;

    await runProviderCoreRepeat({
      acquireRepeatClaim: async () => {
        claims += 1;
        return {
          ownerToken: "repeat-owner",
          release: async () => {
            releases += 1;
          },
        };
      },
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "productiongeneration",
      now: clock.now,
      runCanonical: async (attempt: number, context: any) => {
        const record = await runProviderCoreCanonical({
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

    expect(claims).toBe(1);
    expect(releases).toBe(1);
    const finalGeneration = JSON.parse(
      await readFile(join(localRoot, "generation.json"), "utf8"),
    );
    expect(finalGeneration.status).toBe("repeat-passed");
    const records = [
      canonical,
      ...await Promise.all(
        Array.from({ length: 20 }, async (_value, index) =>
          JSON.parse(await readFile(
            join(localRoot, `attempt-${String(index + 1).padStart(2, "0")}.json`),
            "utf8",
          ))),
      ),
    ];
    const sharedIdentity = {
      candidate,
      command_set_sha256: canonical.command_set_sha256,
      generation_id: canonical.generation_id,
      lockfile_sha256: canonical.lockfile_sha256,
      safe_snapshot_id: canonical.safe_snapshot_id,
      safe_snapshot_sha256: canonical.safe_snapshot_sha256,
      schema_version: 2,
      toolchain_policy_sha256: canonical.toolchain_policy_sha256,
      trust_scope: "local-controlled-checkout-v1",
    };
    expect(records).toHaveLength(21);
    expect(records.every((record) =>
      JSON.stringify({
        candidate: record.candidate,
        command_set_sha256: record.command_set_sha256,
        generation_id: record.generation_id,
        lockfile_sha256: record.lockfile_sha256,
        safe_snapshot_id: record.safe_snapshot_id,
        safe_snapshot_sha256: record.safe_snapshot_sha256,
        schema_version: record.schema_version,
        toolchain_policy_sha256: record.toolchain_policy_sha256,
        trust_scope: record.trust_scope,
      }) === JSON.stringify(sharedIdentity))).toBe(true);
    await expect(readFile(stale, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const local = await validateProviderCoreEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date(tick + 60_000),
      readCandidateToolchainPolicy:
        candidateToolchainDependency.readCandidateToolchainPolicy,
      safeSnapshotId: canonical.safe_snapshot_id,
    });
    expect(local).toBe("pass");
    expect(auditProviderCore({ local, packageScan: "pass", trusted: "missing" })).toEqual({
      blockers: ["PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING"],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  }, 60_000);

  it("rejects a partial generation whose canonical record is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-partial-generation-"));
    temporaryRoots.push(root);
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-partial-generation",
    }, {
      ...candidateToolchainDependency,
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
      "provider-core",
      "a".repeat(40),
      "local",
      "canonical.json",
    ));

    await expect(runProviderCoreRepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "partialgeneration",
      now: clock.now,
    })).rejects.toThrow("PROVIDER_CORE repeat requires matching canonical PASS evidence");
  });

  it.each(["candidate", "snapshot", "generation"] as const)(
    "rejects a %s mismatch in the active evidence generation",
    async (mismatch) => {
      const root = await mkdtemp(join(tmpdir(), `onepix-provider-core-${mismatch}-mismatch-`));
      temporaryRoots.push(root);
      let tick = Date.parse("2026-07-29T01:00:00.000Z");
      const clock = { now: () => new Date(tick += 1_000) };
      const record = await runProviderCoreCanonical({
        evidenceRoot: root,
        runId: `canonical-${mismatch}-mismatch`,
      }, {
        ...candidateToolchainDependency,
        clock,
        execute: async (_executable: string, args: readonly string[]) => ({
          exitCode: 0,
          output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
        "provider-core",
        "a".repeat(40),
        "local",
      );
      if (mismatch === "generation") {
        const canonicalPath = join(localRoot, "canonical.json");
        const canonical = JSON.parse(await readFile(canonicalPath, "utf8"));
        canonical.generation_id =
          "provider-core-generation-22222222-2222-4222-8222-222222222222";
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

      await expect(runProviderCoreRepeat({
        evidenceRoot: root,
        git,
        nonce: `${mismatch}mismatch`,
        now: clock.now,
      })).rejects.toThrow(
        mismatch === "generation"
          ? "PROVIDER_CORE repeat requires matching canonical PASS evidence"
          : "PROVIDER_CORE evidence generation does not match the active run",
      );
      expect(record.generation_id).toMatch(/^provider-core-generation-/u);
    },
  );

  it("rejects injected repeat evidence without clearing the active generation again", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-injected-evidence-"));
    temporaryRoots.push(root);
    let tick = Date.parse("2026-07-29T01:00:00.000Z");
    const clock = { now: () => new Date(tick += 1_000) };
    await runProviderCoreCanonical({
      evidenceRoot: root,
      runId: "canonical-injected-evidence",
    }, {
      ...candidateToolchainDependency,
      clock,
      execute: async (_executable: string, args: readonly string[]) => ({
        exitCode: 0,
        output: args[0]?.endsWith("provider-core/toolchain-policy.mjs")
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
      "provider-core",
      "a".repeat(40),
      "local",
      "attempt-01.json",
    );
    await writeFile(injected, "do-not-delete\n", "utf8");

    await expect(runProviderCoreRepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "injectedevidence",
      now: clock.now,
      runCanonical: async () => {
        throw new Error("attempt callback must not run");
      },
    })).rejects.toThrow("PROVIDER_CORE canonical generation contains unexpected evidence");
    await expect(readFile(injected, "utf8")).resolves.toBe("do-not-delete\n");
  });

  it("rejects a repeat nonce that could escape the runs directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-repeat-nonce-"));
    temporaryRoots.push(root);
    await expect(runProviderCoreRepeat({
      evidenceRoot: root,
      git: async (args: readonly string[]) => cleanCandidateGit(args),
      nonce: "../../outside",
    })).rejects.toThrow("PROVIDER_CORE repeat nonce is invalid");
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

  it("freezes the PROVIDER_CORE coverage scope and adapter thresholds", () => {
    expect(PROVIDER_CORE_COVERAGE_INCLUDE).toEqual([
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
    expect(PROVIDER_CORE_COVERAGE_EXCLUDE).toEqual(["**/index.ts"]);
    expect(PROVIDER_CORE_COVERAGE_TESTS).toEqual([
      ...PROVIDER_CORE_TESTS,
      "packages/provider-adapters/test/**/*.test.ts",
    ]);
    expect(providerCoreCoverageConfig.test?.include).toEqual(PROVIDER_CORE_COVERAGE_TESTS);
    expect(providerCoreCoverageConfig.test?.testTimeout).toBe(20_000);
    expect(PROVIDER_CORE_ADAPTER_THRESHOLDS).toEqual({
      branches: 80,
      functions: 85,
      lines: 85,
      statements: 85,
    });
    expect(baseVitestConfig.server?.host).toBe("127.0.0.1");
    expect(providerCoreCoverageConfig.server?.host).toBe("127.0.0.1");
    expect(providerCoreCoverageConfig.test?.coverage?.thresholds).toEqual({
      "packages/provider-adapters/src/**/*.ts": PROVIDER_CORE_ADAPTER_THRESHOLDS,
    });
    expect(providerCoreCoverageConfig.test?.coverage?.reporter).toEqual([
      "text",
      "json",
      "json-summary",
    ]);
    expect(providerCoreCoverageConfig.test?.coverage?.reportsDirectory).toBe(
      "coverage/provider-core",
    );
  });

  it("collects only explicit test and spec modules from the tests tree", () => {
    expect(baseVitestConfig.test?.include).toEqual([
      "packages/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.ts",
      "apps/*/test/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.spec.ts",
    ]);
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
      "PROVIDER_CORE external network denied",
    );
    expect(audit).toEqual({ externalAttempts: 1, loopbackAttempts: 0 });
  });

  it("allows and counts only an exact IPv4 loopback target", () => {
    const audit = { externalAttempts: 0, loopbackAttempts: 0 };
    expect(authorizeTestTarget("127.0.0.1", 443, audit)).toBeUndefined();
    expect(audit).toEqual({ externalAttempts: 0, loopbackAttempts: 1 });
  });

  it("rejects every ambient Node option and preserves only the exact nested guard", () => {
    const clean = createProviderCoreNetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: {},
      session: "session-12345678",
    });
    expect(clean.NODE_OPTIONS).toMatch(/^--import=.*provider-core\/network-guard\.mjs$/u);

    const nested = createProviderCoreNetworkEnvironment({
      auditPath: "/tmp/nested-audit.jsonl",
      baseEnv: clean,
      session: "session-nested-12345678",
    });
    expect(nested.NODE_OPTIONS).toBe(clean.NODE_OPTIONS);

    for (const nodeOptions of [
      "--trace-warnings",
      "--loader=data:text/javascript,export%20async%20function%20load(){}",
      "--experimental-loader=./early-loader.mjs",
      "--require=./early-hook.cjs",
      "-r ./early-hook.cjs",
      "--import=./early-hook.mjs",
      "--inspect=127.0.0.1:0",
      "--inspect-brk=0.0.0.0:9229",
      "--inspect-port=9229",
      "--experimental-policy=./policy.json",
      "--policy-integrity=sha256-deadbeef",
      "--conditions=attacker",
      "--trace-warnings 'unterminated",
      `${clean.NODE_OPTIONS} --trace-warnings`,
    ]) {
      expect(() => createProviderCoreNetworkEnvironment({
        auditPath: "/tmp/audit.jsonl",
        baseEnv: { NODE_OPTIONS: nodeOptions },
        session: "session-12345678",
      }), nodeOptions).toThrow("PROVIDER_CORE rejects pre-existing Node options");
    }
  });

  it("blocks ambient loader, preload, import, and inspector options before a real child starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-node-options-"));
    temporaryRoots.push(root);
    const markerPath = join(root, "marker");
    const preloadPath = join(root, "preload.cjs");
    const importPath = join(root, "import.mjs");
    const noopPath = join(root, "noop.mjs");
    const parentPath = join(root, "parent.mjs");
    await writeFile(
      preloadPath,
      `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "preload");\n`,
      "utf8",
    );
    await writeFile(
      importPath,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerPath)}, "import");\n`,
      "utf8",
    );
    await writeFile(noopPath, "", "utf8");
    await writeFile(parentPath, `
      import { spawnSync } from "node:child_process";
      import { existsSync } from "node:fs";
      import net from "node:net";
      import { createProviderCoreNetworkEnvironment } from ${JSON.stringify(
        pathToFileURL(
          new URL("../../scripts/quality/provider-core/network-guard.mjs", import.meta.url).pathname,
        ).href,
      )};

      const port = 43124;
      for (const value of [
        "--loader=${pathToFileURL(importPath).href}",
        "--experimental-loader=${pathToFileURL(importPath).href}",
        "--require=" + ${JSON.stringify(preloadPath)},
        "--import=${pathToFileURL(importPath).href}",
        "--inspect=127.0.0.1:" + port,
      ]) {
        try {
          const env = createProviderCoreNetworkEnvironment({
            allowedNodeEntrypoints: [${JSON.stringify(noopPath)}],
            auditPath: ${JSON.stringify(join(root, "audit.jsonl"))},
            baseEnv: { ...process.env, NODE_OPTIONS: value },
            session: "session-ambient-options",
          });
          spawnSync(process.execPath, [${JSON.stringify(noopPath)}], { env });
          process.exitCode = 91;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE rejects pre-existing Node options") {
            process.exitCode = 92;
          }
        }
      }
      if (existsSync(${JSON.stringify(markerPath)})) process.exitCode = 93;
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()));
    `, "utf8");

    await execFileAsync(process.execPath, [parentPath]);
    await expect(readFile(markerPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 30_000);

  it("binds every approved esbuild binary to its owning package context", async () => {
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
    const expected = await Promise.all(esbuildRequires.map(async (esbuildRequire) => {
      const manifest = JSON.parse(
        await readFile(esbuildRequire.resolve("esbuild/package.json"), "utf8"),
      ) as { readonly version: string };
      return {
        executable: await realpath(
          esbuildRequire.resolve(`${platformPackage}/${executable}`),
        ),
        version: manifest.version,
      };
    }));
    expect(expected.map(({ version }) => version)).toEqual([
      "0.28.1",
      "0.25.12",
    ]);
    const environment = createProviderCoreNetworkEnvironment({
      auditPath: "/tmp/audit.jsonl",
      baseEnv: {},
      session: "session-esbuild-contexts",
    });
    const allowed = JSON.parse(
      environment.ONEPIX_PROVIDER_CORE_ALLOWED_EXECUTABLES ?? "[]",
    );
    expect(allowed).toEqual(expect.arrayContaining(
      expected.map(({ executable: path }) => path),
    ));
  });

  it("fails closed when declared esbuild identity cannot be authenticated", async () => {
    vi.doMock("../../scripts/quality/provider-core/installed-tooling.mjs", async (importOriginal) => {
      const original = await importOriginal() as {
        resolveInstalledToolingIdentity(
          context: unknown,
          packageName: string,
          dependencies?: unknown,
        ): unknown;
      };
      return {
        ...original,
        resolveInstalledToolingIdentity(
          context: unknown,
          packageName: string,
          dependencies?: unknown,
        ) {
          if (packageName === "esbuild") {
            throw new TypeError("PROVIDER_CORE tooling package identity is invalid");
          }
          return original.resolveInstalledToolingIdentity(
            context,
            packageName,
            dependencies,
          );
        },
      };
    });
    try {
      const policy = await import(
        // @ts-expect-error Executable Node scripts intentionally have no declaration files.
        "../../scripts/quality/provider-core/network-policy.mjs?declared-esbuild"
      ) as {
        createProviderCoreNetworkEnvironment: typeof createProviderCoreNetworkEnvironment;
      };
      expect(() => policy.createProviderCoreNetworkEnvironment({
        auditPath: "/tmp/audit.jsonl",
        baseEnv: {},
        session: "session-declared-esbuild",
      })).toThrow(/PROVIDER_CORE (?:esbuild|fork tooling package) identity is invalid/u);
    } finally {
      vi.doUnmock("../../scripts/quality/provider-core/installed-tooling.mjs");
      vi.resetModules();
    }
  });

  it("authenticates fork workers and preloads against exact installed package roots", async () => {
    const assertOwnership = (providerCoreNetworkGuard as any)
      .assertProviderCoreForkToolingOwnership;
    expect(assertOwnership).toBeTypeOf("function");

    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-fork-owner-"));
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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

    const symlinkRoot = join(root, "vitest-link");
    await symlink(realRoot, symlinkRoot, "dir");
    expect(() => assertOwnership(
      join(symlinkRoot, "dist", "workers", "forks.js"),
      join(symlinkRoot, "suppress-warnings.cjs"),
    )).toThrow(/PROVIDER_CORE fork tooling (?:package identity is invalid|path cannot contain symbolic links)/u);
  });

  it("anchors fork tooling resolution at the repository package root and lockfile", async () => {
    const assertOwnership = (providerCoreNetworkGuard as any)
      .assertProviderCoreForkToolingOwnership;
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-fork-root-"));
    temporaryRoots.push(temporaryRoot);
    const root = await realpath(temporaryRoot);
    const repositoryRoot = join(root, "repository");
    const nodeModulesRoot = join(repositoryRoot, "node_modules");
    const virtualStoreRoot = join(nodeModulesRoot, ".pnpm");
    const vitestRoot = join(
      virtualStoreRoot,
      "vitest@4.1.10",
      "node_modules",
      "vitest",
    );
    const playwrightTestRoot = join(
      virtualStoreRoot,
      "@playwright+test@1.61.1",
      "node_modules",
      "@playwright",
      "test",
    );
    const playwrightRoot = join(
      virtualStoreRoot,
      "playwright@1.61.1",
      "node_modules",
      "playwright",
    );
    const vitestAlias = join(nodeModulesRoot, "vitest");
    const playwrightTestAlias = join(
      nodeModulesRoot,
      "@playwright",
      "test",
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
    const repositoryManifest = JSON.stringify({
      devDependencies: {
        "@playwright/test": "1.61.1",
        vitest: "4.1.10",
      },
    });
    const repositoryLockfile = `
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
  '@playwright/test@1.61.1':
    resolution: {integrity: sha512-cGxheXdyaWdodHRlc3Q=}
  playwright@1.61.1:
    resolution: {integrity: sha512-cGxheXdyaWdodA==}
  vitest@4.1.10:
    resolution: {integrity: sha512-dml0ZXN0}
snapshots:
  '@playwright/test@1.61.1':
    dependencies:
      playwright: 1.61.1
  playwright@1.61.1: {}
  vitest@4.1.10: {}
`;

    const shadowRepositoryRoot = join(root, "shadow-repository");
    const shadowVitestRoot = join(
      shadowRepositoryRoot,
      "node_modules",
      "vitest",
    );
    const shadowPlaywrightTestRoot = join(
      shadowRepositoryRoot,
      "node_modules",
      "@playwright",
      "test",
    );
    const shadowPlaywrightRoot = join(
      shadowPlaywrightTestRoot,
      "node_modules",
      "playwright",
    );
    await mkdir(shadowRepositoryRoot, { recursive: true });
    await writeFile(
      join(shadowRepositoryRoot, "package.json"),
      repositoryManifest,
      "utf8",
    );
    await writeFile(
      join(shadowRepositoryRoot, "pnpm-lock.yaml"),
      repositoryLockfile,
      "utf8",
    );
    await writePackage(
      shadowVitestRoot,
      { name: "vitest", version: "4.1.10" },
      ["dist/workers/forks.js", "suppress-warnings.cjs"],
    );
    await writePackage(
      shadowPlaywrightTestRoot,
      {
        dependencies: { playwright: "1.61.1" },
        name: "@playwright/test",
        version: "1.61.1",
      },
      ["index.js"],
    );
    await writePackage(
      shadowPlaywrightRoot,
      { name: "playwright", version: "1.61.1" },
      ["lib/worker/workerProcessEntry.js", "lib/transform/esmLoader.js"],
    );
    expect(() => assertOwnership(
      join(shadowVitestRoot, "dist", "workers", "forks.js"),
      join(shadowVitestRoot, "suppress-warnings.cjs"),
      { repositoryRoot: shadowRepositoryRoot },
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");
    expect(() => resolveNodeCliInvocation(
      "vitest",
      "vitest",
      [],
      { repositoryRoot: shadowRepositoryRoot },
    )).toThrow("PROVIDER_CORE Node CLI package is unavailable");

    await mkdir(repositoryRoot, { recursive: true });
    await writeFile(
      join(repositoryRoot, "package.json"),
      repositoryManifest,
      "utf8",
    );
    await writeFile(
      join(repositoryRoot, "pnpm-lock.yaml"),
      repositoryLockfile,
      "utf8",
    );
    await mkdir(virtualStoreRoot, { recursive: true });
    await writeFile(
      join(virtualStoreRoot, "lock.yaml"),
      repositoryLockfile,
      "utf8",
    );
    await writePackage(
      vitestRoot,
      {
        bin: { vitest: "vitest.mjs" },
        name: "vitest",
        version: "4.1.10",
      },
      ["dist/workers/forks.js", "suppress-warnings.cjs", "vitest.mjs"],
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
    await mkdir(dirname(vitestAlias), { recursive: true });
    await symlink(
      vitestRoot,
      vitestAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    await mkdir(dirname(playwrightTestAlias), { recursive: true });
    await symlink(
      playwrightTestRoot,
      playwrightTestAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const nestedPlaywrightAlias = join(
      playwrightTestRoot,
      "node_modules",
      "playwright",
    );
    await mkdir(dirname(nestedPlaywrightAlias), { recursive: true });
    await symlink(
      playwrightRoot,
      nestedPlaywrightAlias,
      process.platform === "win32" ? "junction" : "dir",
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
    expect(resolveNodeCliInvocation(
      "vitest",
      "vitest",
      ["run"],
      { repositoryRoot },
    ).args).toEqual([join(vitestRoot, "vitest.mjs"), "run"]);

    const outsideCliRoot = join(root, "outside-cli");
    await mkdir(outsideCliRoot);
    await writeFile(join(outsideCliRoot, "vitest.mjs"), "", "utf8");
    await symlink(
      outsideCliRoot,
      join(vitestRoot, "substituted-bin"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await writeFile(join(vitestRoot, "package.json"), JSON.stringify({
      bin: { vitest: "substituted-bin/vitest.mjs" },
      name: "vitest",
      version: "4.1.10",
    }), "utf8");
    expect(() => resolveNodeCliInvocation(
      "vitest",
      "vitest",
      ["run"],
      { repositoryRoot },
    )).toThrow("PROVIDER_CORE Node CLI declaration is invalid");
    await rm(join(vitestRoot, "substituted-bin"));
    await writeFile(join(vitestRoot, "package.json"), JSON.stringify({
      bin: { vitest: "vitest.mjs" },
      name: "vitest",
      version: "4.1.10",
    }), "utf8");

    const malformedPeerRepository = join(root, "malformed-peer-repository");
    const malformedPeerVirtualStore = join(
      malformedPeerRepository,
      "node_modules",
      ".pnpm",
    );
    const malformedPeerRoot = join(
      malformedPeerVirtualStore,
      "vitest@4.1.10_attacker",
      "node_modules",
      "vitest",
    );
    await writePackage(
      malformedPeerRoot,
      {
        bin: { vitest: "vitest.mjs" },
        name: "vitest",
        version: "4.1.10",
      },
      ["vitest.mjs"],
    );
    const malformedPeerLockfile = repositoryLockfile
      .replace(
        "        version: 4.1.10\npackages:",
        "        version: 4.1.10(attacker)\npackages:",
      )
      .replace(
        "  vitest@4.1.10: {}\n",
        "  vitest@4.1.10(attacker): {}\n",
      );
    await mkdir(malformedPeerVirtualStore, { recursive: true });
    await writeFile(
      join(malformedPeerRepository, "package.json"),
      repositoryManifest,
      "utf8",
    );
    await writeFile(
      join(malformedPeerRepository, "pnpm-lock.yaml"),
      malformedPeerLockfile,
      "utf8",
    );
    await writeFile(
      join(malformedPeerVirtualStore, "lock.yaml"),
      malformedPeerLockfile,
      "utf8",
    );
    const malformedPeerAlias = join(
      malformedPeerRepository,
      "node_modules",
      "vitest",
    );
    await symlink(
      malformedPeerRoot,
      malformedPeerAlias,
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(() => resolveNodeCliInvocation(
      "vitest",
      "vitest",
      ["run"],
      { repositoryRoot: malformedPeerRepository },
    )).toThrow("PROVIDER_CORE Node CLI package is unavailable");

    await rm(vitestAlias, { force: true, recursive: true });
    await writePackage(
      vitestAlias,
      { name: "vitest", version: "4.1.10" },
      ["dist/workers/forks.js", "suppress-warnings.cjs"],
    );
    expect(() => assertOwnership(
      join(vitestAlias, "dist", "workers", "forks.js"),
      join(vitestAlias, "suppress-warnings.cjs"),
      { repositoryRoot },
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");
    await rm(vitestAlias, { force: true, recursive: true });
    await symlink(
      vitestRoot,
      vitestAlias,
      process.platform === "win32" ? "junction" : "dir",
    );

    const fakeVirtualRoot = join(
      virtualStoreRoot,
      "vitest@4.1.10_substituted",
      "node_modules",
      "vitest",
    );
    await writePackage(
      fakeVirtualRoot,
      { name: "vitest", version: "4.1.10" },
      ["worker.js", "preload.cjs"],
    );
    expect(() => assertOwnership(
      join(fakeVirtualRoot, "worker.js"),
      join(fakeVirtualRoot, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

    const malformedRoot = join(vitestRoot, "dist", "malformed");
    await mkdir(malformedRoot, { recursive: true });
    await writeFile(join(malformedRoot, "package.json"), "{", "utf8");
    await writeFile(join(malformedRoot, "worker.js"), "", "utf8");
    await writeFile(join(malformedRoot, "preload.cjs"), "", "utf8");
    expect(() => assertOwnership(
      join(malformedRoot, "worker.js"),
      join(malformedRoot, "preload.cjs"),
      { repositoryRoot },
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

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
    )).toThrow("PROVIDER_CORE fork tooling package identity is invalid");

    const symlinkRoot = join(repositoryRoot, "vitest-link");
    await symlink(vitestRoot, symlinkRoot, "dir");
    expect(() => assertOwnership(
      join(symlinkRoot, "dist", "workers", "forks.js"),
      join(symlinkRoot, "suppress-warnings.cjs"),
      { repositoryRoot },
    )).toThrow("PROVIDER_CORE fork tooling path cannot contain symbolic links");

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
    )).toThrow("PROVIDER_CORE Node CLI declaration is invalid");
  });

  it("requires exact schemas for every network audit record kind", () => {
    const session = "session-exact-schemas";
    expect(assertProviderCoreNetworkAudit([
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
      expect(() => assertProviderCoreNetworkAudit([
        { kind: "ready", pid: 42, session },
        malformed,
      ], session)).toThrow("PROVIDER_CORE network guard audit evidence is invalid");
    }
    expect(() => assertProviderCoreNetworkAudit([
      { kind: "ready", pid: 42, session },
      {
        boundary: "connect",
        host: "example.invalid",
        kind: "external",
        pid: 42,
        port: 443,
        session,
      },
    ], session)).toThrow("PROVIDER_CORE network guard recorded 1 external connection attempt");
  });

  it("authenticates unique final-audit handoffs and binds each nested summary to its pair", () => {
    const authKey = "1".repeat(64);
    const auditPath = "/tmp/provider-core-parent-audit.jsonl";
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
        "provider-core-nested-handoff-v2",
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
        "provider-core-nested-summary-v2",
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
    expect(assertProviderCoreNetworkAudit(valid, session, {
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
    expect(() => assertProviderCoreNetworkAudit(arbitrary, session, {
      auditPath,
      authKey,
    })).toThrow("PROVIDER_CORE nested network audit evidence is invalid");

    const replayed = [...valid, structuredClone(first[0]), structuredClone(first[1])];
    expect(() => assertProviderCoreNetworkAudit(replayed, session, {
      auditPath,
      authKey,
    })).toThrow("PROVIDER_CORE nested network audit evidence is invalid");

    const duplicateChild = [
      { kind: "ready", pid: 41, session },
      ...first,
      ...pair("session-child-first", "/tmp/child-other.jsonl", 44),
    ];
    expect(() => assertProviderCoreNetworkAudit(duplicateChild, session, {
      auditPath,
      authKey,
    })).toThrow("PROVIDER_CORE nested network audit evidence is invalid");

    const swapped = structuredClone(valid);
    const swappedNested = swapped.filter(
      (record) => record.kind === "nested",
    ) as Array<{ handoff: string }>;
    [swappedNested[0]!.handoff, swappedNested[1]!.handoff] = [
      swappedNested[1]!.handoff,
      swappedNested[0]!.handoff,
    ];
    expect(() => assertProviderCoreNetworkAudit(swapped, session, {
      auditPath,
      authKey,
    })).toThrow("PROVIDER_CORE nested network audit evidence is invalid");
  });

  it("denies every callback and promise DNS operation, including both Resolver classes", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-dns-"));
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
          if (error.message !== "PROVIDER_CORE external network denied") process.exitCode = 32;
        }
      }
      if (!calls.some(([scope, name]) => scope === "dns.promises.Resolver" &&
        name === "resolveTlsa")) process.exitCode = 33;
    `, "utf8");

    await execFileAsync(process.execPath, [scriptPath], {
      env: createProviderCoreNetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await readProviderCoreNetworkAudit(auditPath);
    const boundaries = records
      .filter((record: any) => record.kind === "external")
      .map((record: any) => record.boundary);
    expect(boundaries).toContain("dns.resolveTlsa");
    expect(boundaries).toContain("dns.promises.resolveTlsa");
    expect(boundaries).toContain("dns.Resolver.resolveTlsa");
    expect(boundaries).toContain("dns.promises.Resolver.resolveTlsa");
    expect(boundaries).toContain("dns.promises.Resolver.resolve4");
  }, 30_000);

  it("rejects shell interpreters, shell mode, PATH shims, and direct network binaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-child-policy-"));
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
          if (error.message !== "PROVIDER_CORE child process denied") process.exitCode = 42;
        }
      }
      try {
        spawnSync(process.execPath, ["-e", "process.exit(0)"], {
          shell: false,
        });
        process.exitCode = 43;
      } catch (error) {
        if (error.message !== "PROVIDER_CORE child process denied") process.exitCode = 44;
      }
    `, "utf8");
    await execFileAsync(process.execPath, [scriptPath], {
      env: createProviderCoreNetworkEnvironment({
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });
    const records = await readProviderCoreNetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary.startsWith("child_process."))).toHaveLength(14);
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "allows only the local pnpm workspace-root probe used by offline packaging",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-pnpm-probe-"));
      temporaryRoots.push(root);
      const auditPath = join(root, "audit.jsonl");
      const session = "session-package-pnpm-probe";
      const result = await execFileAsync(
        "pnpm",
        ["--workspace-root", "exec", "pwd"],
        {
          cwd: join(repositoryRoot, "apps", "desktop"),
          env: createProviderCoreNetworkEnvironment({
            auditPath,
            baseEnv: snapshotEnvironment(process.env),
            phase: "package-build",
            session,
          }),
          shell: false,
        },
      );
      expect(result.stdout.trim()).toBe(repositoryRoot);
      const records = await readProviderCoreNetworkAudit(auditPath);
      expect(records.filter((record: any) => record.kind === "external"))
        .toEqual([]);
    },
    30_000,
  );

  it.skipIf(process.platform !== "darwin")(
    "preserves promisified xattr output while allowing only exact read-only queries",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-xattr-policy-"));
      temporaryRoots.push(root);
      const auditPath = join(root, "audit.jsonl");
      const scriptPath = join(root, "xattr-policy.mjs");
      const runtimePath = join(
        repositoryRoot,
        ".cache",
        "ffmpeg",
        `darwin-${process.arch}`,
        "ffmpeg",
      );
      await realpath(runtimePath);
      await writeFile(scriptPath, `
        import { execFile, execFileSync } from "node:child_process";
        import { promisify } from "node:util";
        const execFileAsync = promisify(execFile);
        const options = {
          encoding: "utf8",
          env: { LANG: "C", LC_ALL: "C" },
          maxBuffer: 4096,
          shell: false,
          timeout: 5000,
          windowsHide: true,
        };
        const result = await execFileAsync(
          "/usr/bin/xattr",
          [${JSON.stringify(runtimePath)}],
          options,
        );
        if (
          typeof result.stdout !== "string" ||
          typeof result.stderr !== "string"
        ) {
          process.exitCode = 70;
        }
        execFileSync("/usr/bin/xattr", [${JSON.stringify(runtimePath)}], options);
        const version = await execFileAsync(
          ${JSON.stringify(runtimePath)},
          ["-version"],
          options,
        );
        if (!version.stdout.startsWith("ffmpeg version 8.0.1-")) {
          process.exitCode = 75;
        }
        try {
          await execFileAsync(
            ${JSON.stringify(runtimePath)},
            ["-i", "https://example.invalid/input.mp4", "-f", "null", "-"],
            options,
          );
          process.exitCode = 76;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE child process denied") {
            process.exitCode = 77;
          }
        }
        try {
          await execFileAsync(
            "/usr/bin/xattr",
            ["-l", ${JSON.stringify(runtimePath)}],
            options,
          );
          process.exitCode = 71;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE child process denied") {
            process.exitCode = 72;
          }
        }
        try {
          execFileSync(
            "/usr/bin/xattr",
            ["-l", ${JSON.stringify(runtimePath)}],
            options,
          );
          process.exitCode = 73;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE child process denied") {
            process.exitCode = 74;
          }
        }
      `, "utf8");

      await execFileAsync(process.execPath, [scriptPath], {
        env: createProviderCoreNetworkEnvironment({
          auditPath,
          baseEnv: process.env,
          session: "session-xattr-policy",
        }),
      });
      const records = await readProviderCoreNetworkAudit(auditPath);
      expect(records.filter((record: any) =>
        record.kind === "external" &&
        record.boundary === "child_process.execFileSync"
      )).toHaveLength(1);
      expect(records.filter((record: any) =>
        record.kind === "external" &&
        record.boundary === "child_process.execFile"
      )).toHaveLength(2);
    },
    30_000,
  );

  it.skipIf(process.platform !== "darwin")(
    "hands exact packaged media and smoke executables through the preload policy",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-handoff-"));
      temporaryRoots.push(root);
      const auditPath = join(root, "audit.jsonl");
      const mediaRuntime = join(root, "ffmpeg");
      const smokeExecutable = join(root, "onePix");
      const smokeProfile = join(root, "onepix-package-smoke-profile");
      const scriptPath = join(root, "package-handoff.mjs");
      await writeFile(mediaRuntime, "packaged media runtime\n", "utf8");
      await writeFile(smokeExecutable, "#!/bin/sh\nexit 0\n", "utf8");
      await chmod(smokeExecutable, 0o755);
      await mkdir(smokeProfile);
      const exactMediaRuntime = await realpath(mediaRuntime);
      const exactSmokeExecutable = await realpath(smokeExecutable);
      await writeFile(scriptPath, `
        import { execFile } from "node:child_process";
        import { promisify } from "node:util";
        const execFileAsync = promisify(execFile);
        const queryOptions = {
          encoding: "utf8",
          env: { LANG: "C", LC_ALL: "C" },
          maxBuffer: 4096,
          shell: false,
          timeout: 5000,
          windowsHide: true,
        };
        await execFileAsync(
          "/usr/bin/xattr",
          [${JSON.stringify(exactMediaRuntime)}],
          queryOptions,
        );
        await execFileAsync(
          ${JSON.stringify(exactSmokeExecutable)},
          [
            "--force-color-profile=srgb",
            "--remote-debugging-port=0",
            "--user-data-dir=${smokeProfile}",
          ],
          { detached: false, shell: false, stdio: "ignore" },
        );
        try {
          await execFileAsync(
            ${JSON.stringify(exactSmokeExecutable)},
            [
              "--force-color-profile=srgb",
              "--remote-debugging-port=0",
              "--user-data-dir=${smokeProfile}",
            ],
            { detached: true, shell: false, stdio: "ignore" },
          );
          process.exitCode = 75;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE child process denied") process.exitCode = 76;
        }
      `, "utf8");

      await execFileAsync(process.execPath, [scriptPath], {
        env: createProviderCoreNetworkEnvironment({
          allowedNodeEntrypoints: [scriptPath],
          auditPath,
          baseEnv: process.env,
          mediaRuntimeExecutables: { [exactMediaRuntime]: "ffmpeg" },
          packageSmokeExecutable: exactSmokeExecutable,
          phase: "package-smoke",
          session: "session-package-handoff",
        }),
      });
      const records = await readProviderCoreNetworkAudit(auditPath);
      expect(records.filter((record: any) => record.kind === "external"))
        .toEqual([
          expect.objectContaining({
            boundary: "child_process.execFile",
            host: "<package smoke arguments>",
          }),
        ]);
    },
    30_000,
  );


  it("denies Node and Electron pre-entry hooks through every child API", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-child-hooks-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const markerPath = join(root, "preload-marker");
    const preloadPath = join(root, "preload.cjs");
    const loaderPath = join(root, "loader.mjs");
    const workerPath = join(root, "worker.mjs");
    const parentPath = join(root, "parent.mjs");
    const electronExecutable = createRequire(import.meta.url)("electron");
    await writeFile(
      preloadPath,
      `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "preload");\n`,
      "utf8",
    );
    await writeFile(
      loaderPath,
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerPath)}, "loader");\n`,
      "utf8",
    );
    await writeFile(workerPath, "", "utf8");
    await writeFile(parentPath, `
      import {
        execFile,
        execFileSync,
        fork,
        spawn,
        spawnSync,
      } from "node:child_process";
      import { existsSync } from "node:fs";
      import net from "node:net";

      const electron = ${JSON.stringify(electronExecutable)};
      const inspectorPort = 43123;
      let attemptIndex = 0;
      const deny = (attempt) => {
        const index = ++attemptIndex;
        try {
          const child = attempt();
          child?.kill?.();
          console.error("unexpectedly allowed child attempt " + index);
          process.exitCode = 81;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE child process denied") {
            console.error(
              "unexpected child error at attempt " + index + ": " + error.message,
            );
            process.exitCode = 82;
          }
        }
      };
      deny(() => spawn(process.execPath, [
        "--inspect=127.0.0.1:" + inspectorPort,
        ${JSON.stringify(workerPath)},
      ]));
      deny(() => spawnSync(process.execPath, [
        "--loader=${pathToFileURL(loaderPath).href}",
        ${JSON.stringify(workerPath)},
      ]));
      deny(() => execFile(process.execPath, [
        "--import=${pathToFileURL(loaderPath).href}",
        ${JSON.stringify(workerPath)},
      ]));
      deny(() => execFileSync(process.execPath, [
        "--require=" + ${JSON.stringify(preloadPath)},
        ${JSON.stringify(workerPath)},
      ]));
      deny(() => fork(${JSON.stringify(workerPath)}, [], {
        execArgv: ["--inspect=127.0.0.1:" + inspectorPort],
      }));
      deny(() => fork(${JSON.stringify(workerPath)}, [], {
        execArgv: ["--import=${pathToFileURL(loaderPath).href}"],
      }));

      deny(() => spawn(electron, [
        "--remote-debugging-port=" + inspectorPort,
        "--version",
      ], { stdio: "ignore" }));
      deny(() => spawnSync(electron, [
        "--inspect=127.0.0.1:" + inspectorPort,
        "--version",
      ], { stdio: "ignore" }));
      deny(() => execFile(electron, [
        "--remote-debugging-port=" + inspectorPort,
        "--version",
      ], { stdio: "ignore" }));
      deny(() => execFileSync(electron, [
        "--preload=" + ${JSON.stringify(preloadPath)},
        "--version",
      ], { stdio: "ignore" }));
      deny(() => fork(${JSON.stringify(workerPath)}, [], {
        execArgv: [],
        execPath: electron,
      }));

      if (existsSync(${JSON.stringify(markerPath)})) process.exitCode = 83;
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(inspectorPort, "127.0.0.1", resolve);
      });
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()));
    `, "utf8");

    try {
      await execFileAsync(process.execPath, [parentPath], {
        env: createProviderCoreNetworkEnvironment({
          allowedNodeEntrypoints: [workerPath],
          auditPath,
          baseEnv: process.env,
          session: "session-child-hooks",
        }),
      });
    } catch (error) {
      const failure = error as {
        readonly code?: number;
        readonly stderr?: string;
        readonly stdout?: string;
      };
      throw new Error(
        `guarded child hook probe failed with exit ${failure.code ?? "unknown"}\n` +
          `stdout:\n${failure.stdout ?? ""}\nstderr:\n${failure.stderr ?? ""}`,
        { cause: error },
      );
    }
    await expect(readFile(markerPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    const records = await readProviderCoreNetworkAudit(auditPath);
    expect(records.filter((record: any) =>
      record.kind === "external" &&
      record.boundary.startsWith("child_process."))).toHaveLength(11);
  }, 30_000);


  it("binds nested sessions to both nonempty inner and outer audit evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-nested-"));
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
      import { runWithProviderCoreNetworkAudit } from ${JSON.stringify(
        pathToFileURL(
          new URL("../../scripts/quality/provider-core/network-guard.mjs", import.meta.url).pathname,
        ).href,
      )};
      const nested = await runWithProviderCoreNetworkAudit((env) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [${JSON.stringify(childPath)}], {
          env,
          shell: false,
          stdio: "inherit",
        });
        child.once("error", reject);
        child.once("exit", (code) => code === 0 ? resolve(0) :
          reject(new Error("nested child failed")));
      }), {
        allowedNodeEntrypoints: [${JSON.stringify(childPath)}],
        auditPath: join(${JSON.stringify(root)}, "inner.jsonl"),
        session: "session-inner-bound",
      });
      if (nested.audit.readyProcesses < 1 || nested.audit.loopbackConnections < 1) {
        process.exitCode = 51;
      }
    `, "utf8");

    const result = await runWithProviderCoreNetworkAudit(
      (env: NodeJS.ProcessEnv) => execFileAsync(process.execPath, [parentPath], { env }),
      {
        allowedNodeEntrypoints: [childPath],
        auditPath: outerAuditPath,
        session: "session-outer-bound",
      },
    );
    expect(result.audit.readyProcesses).toBeGreaterThan(0);
    expect(result.audit.loopbackConnections).toBeGreaterThan(0);
    expect(result.audit.nestedSessions).toBe(1);

    const outerRecords = await readProviderCoreNetworkAudit(outerAuditPath);
    expect(outerRecords).toEqual([]);
  }, 30_000);

  it("rejects tampered or replayed nested-session handoffs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-nested-tamper-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "outer.jsonl");
    const parentPath = join(root, "tamper-parent.mjs");
    const childPath = join(root, "noop.mjs");
    await writeFile(childPath, "", "utf8");
    await writeFile(parentPath, `
      import { spawnSync } from "node:child_process";
      import {
        PROVIDER_CORE_NETWORK_SESSION_ENV,
        createProviderCoreNetworkEnvironment,
      } from ${JSON.stringify(
        pathToFileURL(
          new URL("../../scripts/quality/provider-core/network-guard.mjs", import.meta.url).pathname,
        ).href,
      )};
      const valid = createProviderCoreNetworkEnvironment({
        allowedNodeEntrypoints: [${JSON.stringify(childPath)}],
        auditPath: ${JSON.stringify(join(root, "inner.jsonl"))},
        session: "session-inner-original",
      });
      const attempts = [
        { ...valid, ONEPIX_PROVIDER_CORE_NETWORK_HANDOFF: "0".repeat(64) },
        { ...valid, [PROVIDER_CORE_NETWORK_SESSION_ENV]: "session-inner-replayed" },
      ];
      for (const env of attempts) {
        try {
          spawnSync(process.execPath, [${JSON.stringify(childPath)}], {
            env,
            shell: false,
          });
          process.exitCode = 61;
        } catch (error) {
          if (error.message !== "PROVIDER_CORE nested network session handoff invalid") {
            process.exitCode = 62;
          }
        }
      }
    `, "utf8");
    await execFileAsync(process.execPath, [parentPath], {
      env: createProviderCoreNetworkEnvironment({
        allowedNodeEntrypoints: [childPath],
        auditPath,
        baseEnv: process.env,
        session: "session-outer-tamper",
      }),
    });
  }, 30_000);

  it("preloads child processes even when they omit NODE_OPTIONS and audits alternate APIs", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-core-guard-"));
    temporaryRoots.push(root);
    const auditPath = join(root, "audit.jsonl");
    const parentPath = join(root, "parent.mjs");
    const childPath = join(root, "child.mjs");
    const session = "session-child-propagation";
    await writeFile(childPath, `
      import dns from "node:dns";
      try { dns.Resolver.prototype.resolve4.call(new dns.Resolver(), "localhost", () => {}); }
      catch (error) {
        if (error.message !== "PROVIDER_CORE external network denied") process.exitCode = 11;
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
      try {
        const portlessLoopback = new net.Socket();
        portlessLoopback.once("error", () => undefined);
        portlessLoopback.connect({ host: "127.0.0.1", port: 0 });
        portlessLoopback.destroy();
      } catch {
        // The audit classification remains authoritative for this invalid port.
      }
      for (const host of ["::1", "0.0.0.0", "example.invalid"]) {
        try { new net.Socket().connect({ host, port: 443 }); }
        catch (error) {
          if (error.message !== "PROVIDER_CORE external network denied") process.exitCode = 12;
        }
      }
      const child = spawn(process.execPath, [${JSON.stringify(childPath)}], {
        env: {
          ${JSON.stringify(PROVIDER_CORE_NETWORK_AUDIT_ENV)}: process.env[${JSON.stringify(PROVIDER_CORE_NETWORK_AUDIT_ENV)}],
          ${JSON.stringify(PROVIDER_CORE_NETWORK_SESSION_ENV)}: process.env[${JSON.stringify(PROVIDER_CORE_NETWORK_SESSION_ENV)}],
        },
        shell: false,
        stdio: "inherit",
      });
      child.once("exit", (code) => {
        if (code !== 0) process.exitCode = 13;
      });
    `, "utf8");

    await execFileAsync(process.execPath, [parentPath], {
      env: createProviderCoreNetworkEnvironment({
        allowedNodeEntrypoints: [childPath],
        auditPath,
        baseEnv: process.env,
        session,
      }),
    });

    const records = await readProviderCoreNetworkAudit(auditPath);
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
  }, 30_000);
});
