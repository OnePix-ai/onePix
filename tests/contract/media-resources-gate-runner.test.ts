import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { runMediaResourcesGate } from "../../scripts/run-media-resources-gate.mjs";

const candidate = "a".repeat(40);
const sourceSha = candidate;
const mismatchedSourceSha = "b".repeat(40);
const workflowSha = "c".repeat(40);
const sourceRef = "refs/pull/2/merge";
const workflowRevisionRef = "refs/heads/main";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-media-resources-runner-"));
  roots.push(root);
  return root;
}

function git(outputByCommand: Readonly<Record<string, string>> = {}): (args: readonly string[]) => Promise<string> {
  return async (args) => {
    const command = args.join(" ");
    if (outputByCommand[command] !== undefined) return outputByCommand[command];
    if (command === "rev-parse HEAD") return candidate;
    if (command === "status --porcelain --untracked-files=all") return "";
    if (command === "remote get-url origin") return "git@github.com:OnePix-ai/onePix.git";
    return "";
  };
}

describe("Media resources gate evidence runner", () => {
  it("records a local gate from the fixed command and current clean candidate", async () => {
    const repositoryRoot = await fixtureRoot();
    const calls: Array<{ args: readonly string[]; executable: string }> = [];

    const exitCode = await runMediaResourcesGate("check", {
      arch: "x64",
      clock: sequenceClock([
        "2026-07-22T06:00:00.000Z",
        "2026-07-22T06:00:01.000Z",
      ]),
      env: {},
      execute: async (executable: string, args: readonly string[]) => {
        calls.push({ args, executable });
        return { exitCode: 0, output: "all checks passed\n" };
      },
      git: git(),
      platform: "darwin",
      repositoryRoot,
    });

    expect(exitCode).toBe(0);
    expect(calls).toEqual([{ args: ["check"], executable: "pnpm" }]);
    const logPath = join(repositoryRoot, "test-results", "media-resources", "check.json");
    const log = JSON.parse(await readFile(logPath, "utf8")) as Record<string, unknown>;
    expect(log).toMatchObject({
      candidate,
      command: "pnpm check",
      completedAt: "2026-07-22T06:00:01.000Z",
      exitCode: 0,
      id: "check",
      outputText: "$ pnpm check\nall checks passed\n",
      provenance: { kind: "local", repository: "OnePix-ai/onePix" },
      schemaVersion: 1,
      startedAt: "2026-07-22T06:00:00.000Z",
      target: "local",
    });
    expect(log.outputSha256).toBe(
      createHash("sha256").update(String(log.outputText)).digest("hex"),
    );
    await expect(
      stat(join(repositoryRoot, "test-results", "media-resources", "evidence.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("executes the self-contained compatibility contract through pnpm", async () => {
    const repositoryRoot = await fixtureRoot();
    const calls: Array<{ args: readonly string[]; executable: string }> = [];

    await expect(runMediaResourcesGate("compatibility-contracts", {
      arch: "x64",
      clock: sequenceClock([
        "2026-07-22T06:00:00.000Z",
        "2026-07-22T06:00:01.000Z",
      ]),
      env: {},
      execute: async (executable: string, args: readonly string[]) => {
        calls.push({ args, executable });
        return { exitCode: 0, output: "compatibility contracts passed\n" };
      },
      git: git(),
      platform: "darwin",
      repositoryRoot,
    })).resolves.toBe(0);

    expect(calls).toEqual([{ args: ["test:compatibility"], executable: "pnpm" }]);
  });

  it("retains a failed gate record and returns the command exit code", async () => {
    const repositoryRoot = await fixtureRoot();
    const exitCode = await runMediaResourcesGate("build", {
      arch: "x64",
      clock: sequenceClock([
        "2026-07-22T06:00:00.000Z",
        "2026-07-22T06:00:01.000Z",
      ]),
      env: {},
      execute: async () => ({ exitCode: 9, output: "build failed\n" }),
      git: git(),
      platform: "darwin",
      repositoryRoot,
    });

    expect(exitCode).toBe(9);
    expect(
      JSON.parse(
        await readFile(join(repositoryRoot, "test-results", "media-resources", "build.json"), "utf8"),
      ),
    ).toMatchObject({ exitCode: 9, outputText: "$ pnpm build\nbuild failed\n" });
  });

  it("requires fully clean state before and after every gate", async () => {
    const repositoryRoot = await fixtureRoot();
    const execute = async (): Promise<{ exitCode: number; output: string }> => ({
      exitCode: 0,
      output: "not called\n",
    });
    await expect(
      runMediaResourcesGate("check", {
        arch: "x64",
        clock: sequenceClock([]),
        env: {},
        execute,
        git: git({ "status --porcelain --untracked-files=all": "?? injected.test.ts" }),
        platform: "darwin",
        repositoryRoot,
      }),
    ).rejects.toThrow(/clean candidate/iu);

    let statusReads = 0;
    await expect(
      runMediaResourcesGate("check", {
        arch: "x64",
        clock: sequenceClock([
          "2026-07-22T06:00:00.000Z",
          "2026-07-22T06:00:01.000Z",
        ]),
        env: {},
        execute,
        git: async (args: readonly string[]) => {
          if (args.join(" ") === "status --porcelain --untracked-files=all") {
            statusReads += 1;
            return statusReads === 1 ? "" : " M package.json";
          }
          return git()(args);
        },
        platform: "darwin",
        repositoryRoot,
      }),
    ).rejects.toThrow(/changed while Media resources gate was running/iu);
  });

  it("uses cmd.exe for the fixed pnpm plan on Windows", async () => {
    const repositoryRoot = await fixtureRoot();
    const calls: Array<{ args: readonly string[]; executable: string }> = [];
    const env = {
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_JOB: "visual",
      GITHUB_REF: sourceRef,
      GITHUB_REPOSITORY: "OnePix-ai/onePix",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: sourceSha,
      GITHUB_WORKFLOW_REF:
        `OnePix-ai/onePix/.github/workflows/media-resources-visual-windows.yml@${workflowRevisionRef}`,
      GITHUB_WORKFLOW_SHA: workflowSha,
      ONEPIX_EVIDENCE_CANDIDATE: candidate,
      ONEPIX_EVIDENCE_JOB_NAME: "Windows visual comparison",
      RUNNER_ENVIRONMENT: "github-hosted",
    };
    await expect(
      runMediaResourcesGate("visual-windows", {
        arch: "x64",
        clock: sequenceClock([
          "2026-07-22T06:00:00.000Z",
          "2026-07-22T06:00:01.000Z",
        ]),
        env,
        execute: async (executable: string, args: readonly string[]) => {
          calls.push({ args, executable });
          return { exitCode: 0, output: "visuals passed\n" };
        },
        git: git(),
        platform: "win32",
        repositoryRoot,
      }),
    ).resolves.toBe(0);
    expect(calls).toEqual([
      {
        args: ["/d", "/s", "/c", "pnpm.cmd", "test:media-resources:visual"],
        executable: env.ComSpec,
      },
    ]);
    const log = JSON.parse(
      await readFile(
        join(repositoryRoot, "test-results/media-resources/visual-windows.json"),
        "utf8",
      ),
    );
    expect(log.provenance).toEqual({
      eventName: "pull_request",
      job: "visual",
      jobName: "Windows visual comparison",
      kind: "github-actions-oidc",
      repository: "OnePix-ai/onePix",
      runAttempt: "1",
      runId: "42",
      runnerEnvironment: "github-hosted",
      sourceRef,
      sourceSha,
      workflowRef:
        `OnePix-ai/onePix/.github/workflows/media-resources-visual-windows.yml@${workflowRevisionRef}`,
      workflowSha,
    });
  });

  it("accepts the fixed same-run desktop Windows producer", async () => {
    const repositoryRoot = await fixtureRoot();
    const env = {
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_JOB: "media-resources-visual-windows",
      GITHUB_REF: sourceRef,
      GITHUB_REPOSITORY: "OnePix-ai/onePix",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: sourceSha,
      GITHUB_WORKFLOW_REF:
        `OnePix-ai/onePix/.github/workflows/desktop-build.yml@${workflowRevisionRef}`,
      GITHUB_WORKFLOW_SHA: workflowSha,
      ONEPIX_EVIDENCE_CANDIDATE: candidate,
      ONEPIX_EVIDENCE_JOB_NAME: "Windows visual comparison",
      RUNNER_ENVIRONMENT: "github-hosted",
    };
    await expect(runMediaResourcesGate("visual-windows", {
      arch: "x64",
      clock: sequenceClock([
        "2026-07-22T06:00:00.000Z",
        "2026-07-22T06:00:01.000Z",
      ]),
      env,
      execute: async () => ({ exitCode: 0, output: "visuals passed\n" }),
      git: git(),
      platform: "win32",
      repositoryRoot,
    })).resolves.toBe(0);
  });

  it("rejects a GitHub source SHA that differs from the checked-out candidate", async () => {
    const repositoryRoot = await fixtureRoot();
    await expect(runMediaResourcesGate("visual-windows", {
      arch: "x64",
      clock: sequenceClock([
        "2026-07-22T06:00:00.000Z",
        "2026-07-22T06:00:01.000Z",
      ]),
      env: {
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_JOB: "visual",
        GITHUB_REF: sourceRef,
        GITHUB_REPOSITORY: "OnePix-ai/onePix",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RUN_ID: "42",
        GITHUB_SHA: mismatchedSourceSha,
        GITHUB_WORKFLOW_REF:
          `OnePix-ai/onePix/.github/workflows/media-resources-visual-windows.yml@${workflowRevisionRef}`,
        GITHUB_WORKFLOW_SHA: workflowSha,
        ONEPIX_EVIDENCE_CANDIDATE: candidate,
        ONEPIX_EVIDENCE_JOB_NAME: "Windows visual comparison",
        RUNNER_ENVIRONMENT: "github-hosted",
      },
      execute: async () => {
        throw new Error("mismatched candidate must not execute");
      },
      git: git(),
      platform: "win32",
      repositoryRoot,
    })).rejects.toThrow(/GitHub Actions OIDC provenance.*mismatched/iu);
  });

  it("requires GitHub provenance for cross-platform gates", async () => {
    const repositoryRoot = await fixtureRoot();
    const execute = async (): Promise<{ exitCode: number; output: string }> => ({
      exitCode: 0,
      output: "not called\n",
    });
    await expect(
      runMediaResourcesGate("package-win32-x64", {
        arch: "x64",
        clock: sequenceClock([]),
        env: {},
        execute,
        git: git(),
        platform: "win32",
        repositoryRoot,
      }),
    ).rejects.toThrow(/GitHub Actions provenance/iu);
  });
});

function sequenceClock(values: readonly string[]): { now(): Date } {
  let index = 0;
  return {
    now() {
      const value = values[index];
      if (value === undefined) throw new Error("Unexpected clock read");
      index += 1;
      return new Date(value);
    },
  };
}
