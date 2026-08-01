import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-ignore Executable evidence policy intentionally has no declaration file.
import { createM5BCoverageRecord, createM5BGenerationRecord, createM5BRepeatRecord, parseM5BCoverageRecord, parseM5BRepeatRecord } from "../../scripts/m5b/evidence.mjs";
// @ts-ignore Executable audit runtime intentionally has no declaration file.
import { auditM5B, scanM5BProductionSources, validateM5BLocalEvidence } from "../../scripts/m5b-audit.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import { M5B_TESTS, verifyM5BWorkflowArtifacts } from "../../scripts/run-m5b-tests.runtime.mjs";
// @ts-expect-error Executable runner intentionally has no declaration file.
import { runM5BRepeat } from "../../scripts/run-m5b-repeat.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import { runM5BNodeCli } from "../../scripts/m5b/runner.mjs";
import {
  M5B_COVERAGE_INCLUDE,
  M5B_COVERAGE_TESTS,
  M5B_COVERAGE_THRESHOLDS,
} from "../../vitest.m5b-coverage.config.js";

const candidate = "a".repeat(40);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function coverage(overrides: Record<string, unknown> = {}) {
  return createM5BCoverageRecord({
    branches: 84.5,
    candidate,
    completedAt: "2026-08-01T00:00:00.000Z",
    externalConnections: 0,
    lines: 91.25,
    ...overrides,
  });
}

function repeat(overrides: Record<string, unknown> = {}) {
  return createM5BRepeatRecord({
    attempts: Array.from({ length: 20 }, (_value, index) => ({
      attempt: index + 1,
      external_connections: 0,
      scenarios: ["submit", "collect", "cancel", "ambiguous-submission"],
      status: "PASS",
    })),
    candidate,
    completedAt: "2026-08-01T00:01:00.000Z",
    ...overrides,
  });
}

function generation(status: "audited" | "coverage-passed" | "failed" | "repeat-passed" | "repeat-running") {
  return createM5BGenerationRecord({
    candidate,
    status,
    updatedAt: "2026-08-01T00:01:30.000Z",
  });
}

async function writeEvidence(root: string, name: string, value: unknown) {
  const path = join(root, "test-results", "m5b", candidate, "local", name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

describe("M5B local evidence", () => {
  it("exact-parses candidate-bound coverage and exactly 20 repeat attempts", () => {
    expect(parseM5BCoverageRecord(coverage())).toMatchObject({ candidate, status: "PASS" });
    expect(parseM5BRepeatRecord(repeat()).attempts).toHaveLength(20);
    expect(() => parseM5BCoverageRecord(coverage({ candidate: "b".repeat(40) }))).not.toThrow();
    expect(() => parseM5BRepeatRecord(repeat({ attempts: repeat().attempts.slice(0, 19) }))).toThrow(/20/iu);
  });

  it("rejects evidence not bound to the exact clean candidate", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-audit-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("repeat-passed"));
    await writeEvidence(root, "repeat-summary.json", repeat({ candidate: "b".repeat(40) }));
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root })).rejects.toThrow(/candidate/iu);
  });

  it("accepts complete local evidence while explicitly deferring trusted CI", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-audit-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("repeat-passed"));
    await writeEvidence(root, "repeat-summary.json", repeat());
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root })).resolves.toBe("pass");
    expect(auditM5B({ candidateClean: true, evidence: "pass", packageScan: "pass" })).toEqual({
      blockers: [],
      local_status: "LOCAL_PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
  });

  it("rejects stale repeat summaries after a failed generation", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-audit-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("failed"));
    await writeEvidence(root, "repeat-summary.json", repeat());
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root })).rejects.toThrow(/generation/iu);
  });

  it("fails closed for dirty candidates, missing evidence, or package failures", () => {
    expect(auditM5B({ candidateClean: false, evidence: "missing", packageScan: "invalid" })).toEqual({
      blockers: [
        "M5B_CANDIDATE_DIRTY_OR_CHANGED",
        "M5B_LOCAL_EVIDENCE_MISSING",
        "M5B_PACKAGE_SCAN_INVALID",
      ],
      local_status: "LOCAL_FAILED",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
  });
});

describe("M5B local gate runners", () => {
  it("bounded-scans the current production source trees without applying output-only rules", async () => {
    await expect(scanM5BProductionSources(process.cwd())).resolves.toBe("pass");
  });

  it("passes the frozen candidate environment into nested network sessions", async () => {
    const environment = Object.freeze({ PATH: "/captured/toolchain" });
    let observedEnvironment: unknown;
    await runM5BNodeCli({
      environment,
      nodeExecutable: process.execPath,
      repositoryRoot: process.cwd(),
    }, "vitest", "vitest", ["run"], {
      nodeCliInvocation: () => ({ args: ["/locked/vitest.mjs", "run"], executable: process.execPath }),
      phase: "test",
      runWithNetworkAudit: async (_run: unknown, options: { env?: unknown }) => {
        observedEnvironment = options.env;
        return {
          audit: { externalConnections: 0 },
          value: { code: 0, signal: null },
        };
      },
    });
    expect(observedEnvironment).toBe(environment);
  });

  it("covers only the workflow provider implementation at the required thresholds", () => {
    expect(M5B_COVERAGE_INCLUDE).toEqual([
      "packages/provider-adapters/src/workflow/**/*.ts",
      "packages/provider-adapters/src/comfyui/**/*.ts",
      "packages/provider-adapters/src/runninghub/**/*.ts",
    ]);
    expect(M5B_COVERAGE_THRESHOLDS).toEqual({ branches: 80, lines: 85 });
    expect(M5B_COVERAGE_TESTS).toEqual(expect.arrayContaining([
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/comfyui-workflow.test.ts",
      "packages/provider-adapters/test/runninghub-workflow.test.ts",
      "packages/provider-adapters/test/runninghub-policy.test.ts",
    ]));
  });

  it("includes the focused workflow suites and M5B contracts", () => {
    expect(M5B_TESTS).toEqual(expect.arrayContaining([
      "packages/provider-adapters/test/workflow-bundle.test.ts",
      "packages/provider-adapters/test/workflow-runtime.test.ts",
      "packages/provider-adapters/test/comfyui-workflow.test.ts",
      "packages/provider-adapters/test/runninghub-workflow.test.ts",
      "packages/provider-adapters/test/runninghub-policy.test.ts",
      "tests/contract/m5b-boundaries.contract.test.ts",
      "tests/contract/m5b-package.contract.test.ts",
      "tests/contract/m5b-audit.test.ts",
      "tests/smoke/workflow-providers.smoke.spec.ts",
    ]));
  });

  it("runs the hash-verified import and compiled catalog checks", async () => {
    await expect(verifyM5BWorkflowArtifacts(process.cwd())).resolves.toEqual({
      catalogEntries: 29,
      sourceEntries: 29,
    });
  });

  it("executes exactly 20 candidate-bound offline four-scenario attempts", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-repeat-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("coverage-passed"));
    const attempts: number[] = [];
    const summary = await runM5BRepeat({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      now: () => new Date("2026-08-01T00:02:00.000Z"),
      runAttempt: async (attempt: number) => {
        attempts.push(attempt);
        return { externalConnections: 0 };
      },
      snapshot: async () => ({
        candidate,
        dirty: false,
        safeSnapshotId: `m5a_safe_snapshot_${"c".repeat(64)}`,
        safeSnapshotSha256: "c".repeat(64),
      }),
    });
    expect(attempts).toEqual(Array.from({ length: 20 }, (_value, index) => index + 1));
    expect(summary.attempts.every((attempt: { scenarios: readonly string[] }) =>
      attempt.scenarios.join(",") === "submit,collect,cancel,ambiguous-submission"
    )).toBe(true);
  });

  it("rejects dirty tracked state before the first repeat attempt", async () => {
    const calls: number[] = [];
    await expect(runM5BRepeat({
      executionContext: { repositoryRoot: process.cwd() },
      runAttempt: async (attempt: number) => {
        calls.push(attempt);
        return { externalConnections: 0 };
      },
      snapshot: async () => ({
        candidate,
        dirty: true,
        safeSnapshotId: `m5a_safe_snapshot_${"c".repeat(64)}`,
        safeSnapshotSha256: "c".repeat(64),
      }),
    })).rejects.toThrow(/dirty tracked/iu);
    expect(calls).toEqual([]);
  });
});
