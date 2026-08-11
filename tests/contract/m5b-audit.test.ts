import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-ignore Executable evidence policy intentionally has no declaration file.
import { canonicalJson } from "../../scripts/quality/provider-core/evidence-schema.mjs";

// @ts-ignore Executable evidence policy intentionally has no declaration file.
import { createM5BCoverageRecord, createM5BGenerationRecord, createM5BRepeatRecord, parseM5BAttemptRecord, parseM5BCoverageRecord, parseM5BPhaseRecord, parseM5BRepeatRecord } from "../../scripts/m5b/evidence.mjs";
// @ts-ignore Executable audit runtime intentionally has no declaration file.
import { auditM5B, scanM5BProductionSources, validateM5BLocalEvidence } from "../../scripts/m5b-audit.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import { M5B_TESTS, verifyM5BWorkflowArtifacts } from "../../scripts/run-m5b-tests.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import * as m5bTestsModule from "../../scripts/run-m5b-tests.runtime.mjs";
// @ts-expect-error Executable runner intentionally has no declaration file.
import { M5B_REPEAT_TEST_NAMES, runM5BRepeat } from "../../scripts/run-m5b-repeat.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import { runM5BBoundedNodeCli, runM5BNodeCli } from "../../scripts/m5b/runner.mjs";
import {
  M5B_COVERAGE_INCLUDE,
  M5B_COVERAGE_TESTS,
  M5B_COVERAGE_THRESHOLDS,
} from "../../vitest.m5b-coverage.config.js";

const candidate = "a".repeat(40);
const roots: string[] = [];
const evidenceGenerationId = "provider-core-generation-11111111-1111-4111-8111-111111111111";
const snapshot = Object.freeze({
  candidate,
  dirty: false,
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function coverage(overrides: Record<string, unknown> = {}) {
  return createM5BCoverageRecord({
    generationId: evidenceGenerationId,
    branches: 84.5,
    candidate,
    completedAt: "2026-08-01T00:00:00.000Z",
    externalConnections: 0,
    lines: 91.25,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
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
    generationId: evidenceGenerationId,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    ...overrides,
  });
}

function generation(status: "audited" | "coverage-passed" | "failed" | "repeat-passed" | "repeat-running") {
  return createM5BGenerationRecord({
    candidate,
    generationId: evidenceGenerationId,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    status,
    updatedAt: "2026-08-01T00:01:30.000Z",
  });
}

function gate(overrides: Record<string, unknown> = {}) {
  return {
    candidate,
    completed_at: "2026-08-01T00:03:00.000Z",
    generation_id: evidenceGenerationId,
    kind: "gate",
    phases: Array.from({ length: 8 }, (_value, index) => ({
      path: `phase-${String(index + 1).padStart(2, "0")}.json`,
      sha256: "d".repeat(64),
    })),
    safe_snapshot_id: `provider-core_safe_snapshot_${"c".repeat(64)}`,
    safe_snapshot_sha256: "c".repeat(64),
    schema_version: 2,
    started_at: "2026-08-01T00:00:00.000Z",
    status: "PASS",
    trust_scope: "local-controlled-checkout-v1",
    ...overrides,
  };
}

function repeatReport() {
  return Buffer.from(JSON.stringify({
    success: true,
    testResults: [{
      assertionResults: M5B_REPEAT_TEST_NAMES.map((fullName: string) => ({
        fullName,
        status: "passed",
      })),
    }],
  }));
}

function gatePhaseOutcome(phase: string) {
  return {
    details: phase === "coverage"
      ? { branches: 84.5, lines: 91.25 }
      : phase === "repeat"
        ? {
            attempts: Array.from({ length: 20 }, (_value, index) => ({
              attempt: index + 1,
              externalConnections: 0,
              report: repeatReport(),
              tests: M5B_REPEAT_TEST_NAMES.map((name: string) => ({
                name,
                status: "passed",
              })),
            })),
          }
        : phase === "workflow-checks"
          ? { catalogEntries: 29, sourceEntries: 29 }
          : {},
    externalConnections: phase === "check" ? null : 0,
    output: Buffer.from(`${phase}:PASS\n`),
  };
}

async function writeEvidence(root: string, name: string, value: unknown) {
  const path = join(root, "test-results", "m5b", candidate, "local", name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${canonicalJson(value)}\n`, "utf8");
}

describe("M5B local evidence", () => {
  it("records the full regression honestly without claiming network evidence", () => {
    const phase = {
      candidate,
      completed_at: "2026-08-01T00:00:01.000Z",
      details: {},
      external_connections: null,
      generation_id: evidenceGenerationId,
      index: 1,
      kind: "phase",
      name: "check",
      output_path: "phase-01.log",
      output_sha256: "d".repeat(64),
      safe_snapshot_id: snapshot.safeSnapshotId,
      safe_snapshot_sha256: snapshot.safeSnapshotSha256,
      schema_version: 2,
      started_at: "2026-08-01T00:00:00.000Z",
      status: "PASS",
      trust_scope: "local-controlled-checkout-v1",
    };
    expect(parseM5BPhaseRecord(phase)).toMatchObject({
      external_connections: null,
      name: "check",
    });
    expect(() => parseM5BPhaseRecord({
      ...phase,
      index: 3,
      name: "focused-tests",
      output_path: "phase-03.log",
    })).toThrow(/phase|network|evidence/iu);
  });

  it("exact-parses candidate-bound coverage and exactly 20 repeat attempts", () => {
    expect(parseM5BCoverageRecord(coverage())).toMatchObject({ candidate, status: "PASS" });
    expect(parseM5BRepeatRecord(repeat()).attempts).toHaveLength(20);
    expect(() => parseM5BCoverageRecord(coverage({ candidate: "b".repeat(40) }))).not.toThrow();
    expect(() => parseM5BRepeatRecord(repeat({ attempts: repeat().attempts.slice(0, 19) }))).toThrow(/20/iu);
    expect(() => parseM5BAttemptRecord({
      attempt: 1,
      candidate,
      external_connections: 0,
      generation_id: evidenceGenerationId,
      output_path: "attempt-01-result.json",
      output_sha256: "d".repeat(64),
      safe_snapshot_id: snapshot.safeSnapshotId,
      safe_snapshot_sha256: snapshot.safeSnapshotSha256,
      scenarios: ["submit", "collect", "cancel"],
      status: "PASS",
      tests: M5B_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" })),
    })).toThrow(/attempt/iu);
  });

  it("rejects evidence not bound to the exact clean candidate", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-audit-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "gate.json", gate());
    await writeEvidence(root, "generation.json", generation("repeat-passed"));
    await writeEvidence(root, "repeat-summary.json", repeat({ candidate: "b".repeat(40) }));
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root })).rejects.toThrow(/candidate/iu);
  });

  it("maps validated complete local evidence while explicitly deferring trusted CI", () => {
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
    await writeEvidence(root, "gate.json", gate());
    await writeEvidence(root, "generation.json", generation("failed"));
    await writeEvidence(root, "repeat-summary.json", repeat());
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root })).rejects.toThrow(/generation/iu);
  });

  it("rejects same-candidate prepackage evidence without a completed full gate", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-prepackage-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("repeat-passed"));
    await writeEvidence(root, "repeat-summary.json", repeat());

    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/gate|package|phase/iu);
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
  it("owns one exact claimed lifecycle through package and native smoke", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-full-gate-"));
    roots.push(root);
    await writeEvidence(root, "stale-same-head.json", { candidate });
    const phases: string[] = [];
    const validationBeforePackage: string[] = [];
    let productionScans = 0;
    const generationId = "provider-core-generation-22222222-2222-4222-8222-222222222222";
    const runM5BGate = (m5bTestsModule as {
      runM5BGate?: (dependencies: Record<string, unknown>) => Promise<unknown>;
    }).runM5BGate;

    expect(typeof runM5BGate).toBe("function");
    const result = await runM5BGate!({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      generationId,
      now: (() => {
        let tick = 0;
        return () => new Date(Date.parse("2026-08-01T00:00:00.000Z") + tick++ * 1_000);
      })(),
      runPhase: async (phase: string) => {
        phases.push(phase);
        if (phase === "package-native-smoke") {
          try {
            await validateM5BLocalEvidence({ candidate, evidenceRoot: root });
          } catch (error) {
            validationBeforePackage.push(String(error));
          }
        }
        return gatePhaseOutcome(phase);
      },
      scanProduction: async () => {
        productionScans += 1;
        return "pass";
      },
      snapshot: async () => snapshot,
    });

    expect(phases).toEqual([
      "check",
      "workflow-checks",
      "focused-tests",
      "coverage",
      "repeat",
      "e2e",
      "desktop-build",
      "package-native-smoke",
    ]);
    expect(validationBeforePackage).toHaveLength(1);
    expect(productionScans).toBe(1);
    expect(result).toMatchObject({ local_status: "LOCAL_PASS" });
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .resolves.toBe("pass");
    const localRoot = join(root, "test-results", "m5b", candidate, "local");
    const names = await readdir(localRoot);
    expect(names).not.toContain("stale-same-head.json");
    expect(names).toEqual(expect.arrayContaining([
      "audit.json",
      "coverage.json",
      "gate.json",
      "generation.json",
      "repeat-summary.json",
      "attempt-01.json",
      "attempt-01-result.json",
      "attempt-20.json",
      "attempt-20-result.json",
      "phase-01.json",
      "phase-08.json",
    ]));
    const parse = async (name: string) => JSON.parse(
      await readFile(join(localRoot, name), "utf8"),
    ) as Record<string, any>;
    const expectedIdentity = {
      candidate,
      generation_id: generationId,
      safe_snapshot_id: snapshot.safeSnapshotId,
      safe_snapshot_sha256: snapshot.safeSnapshotSha256,
    };
    await expect(parse("generation.json")).resolves.toMatchObject(expectedIdentity);
    await expect(parse("coverage.json")).resolves.toMatchObject(expectedIdentity);
    await expect(parse("repeat-summary.json")).resolves.toMatchObject(expectedIdentity);
    const firstPhase = await parse("phase-01.json");
    expect(firstPhase).toMatchObject(expectedIdentity);
    expect(firstPhase.output_sha256).toBe(createHash("sha256")
      .update(await readFile(join(localRoot, firstPhase.output_path)))
      .digest("hex"));
    const firstAttempt = await parse("attempt-01.json");
    expect(firstAttempt).toMatchObject(expectedIdentity);
    expect(firstAttempt.tests).toEqual(M5B_REPEAT_TEST_NAMES.map((name: string) => ({
      name,
      status: "passed",
    })));
    expect(firstAttempt.output_sha256).toBe(createHash("sha256")
      .update(await readFile(join(localRoot, firstAttempt.output_path)))
      .digest("hex"));
    const gateRecord = await parse("gate.json");
    expect(gateRecord.phases).toEqual(Array.from({ length: 8 }, (_value, index) => ({
      path: `phase-${String(index + 1).padStart(2, "0")}.json`,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    })));

    const originalCoverage = await readFile(join(localRoot, "coverage.json"));
    const originalCoverageRecord = JSON.parse(originalCoverage.toString("utf8"));
    await writeEvidence(root, "coverage.json", {
      ...originalCoverageRecord,
      lines: 90,
    });
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/coverage|phase|binding/iu);
    await writeFile(join(localRoot, "coverage.json"), originalCoverage);

    await writeEvidence(root, "coverage.json", {
      ...originalCoverageRecord,
      completed_at: "2026-08-01T00:02:30.000Z",
    });
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/coverage|phase|time|binding/iu);
    await writeFile(join(localRoot, "coverage.json"), originalCoverage);

    const originalRepeat = await readFile(join(localRoot, "repeat-summary.json"));
    const originalRepeatRecord = JSON.parse(originalRepeat.toString("utf8"));
    await writeEvidence(root, "repeat-summary.json", {
      ...originalRepeatRecord,
      completed_at: "2026-08-01T00:02:30.000Z",
    });
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/repeat|phase|time|binding/iu);
    await writeFile(join(localRoot, "repeat-summary.json"), originalRepeat);

    await writeFile(join(localRoot, "unexpected.json"), "{}\n", "utf8");
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/extra|unexpected|evidence set/iu);
    await rm(join(localRoot, "unexpected.json"));

    const originalAttemptResult = await readFile(join(localRoot, "attempt-01-result.json"));
    const originalAttemptRecord = await readFile(join(localRoot, "attempt-01.json"));
    const fabricatedReport = Buffer.from(JSON.stringify({ success: true, testResults: [] }));
    await writeFile(join(localRoot, "attempt-01-result.json"), fabricatedReport);
    await writeFile(join(localRoot, "attempt-01.json"), `${canonicalJson({
      ...firstAttempt,
      output_sha256: createHash("sha256").update(fabricatedReport).digest("hex"),
    })}\n`);
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/repeat|four exact|JSON result/iu);
    await writeFile(join(localRoot, "attempt-01-result.json"), originalAttemptResult);
    await writeFile(join(localRoot, "attempt-01.json"), originalAttemptRecord);

    await symlink(join(localRoot, "gate.json"), join(localRoot, "alias.json"));
    await expect(validateM5BLocalEvidence({ candidate, evidenceRoot: root }))
      .rejects.toThrow(/symbolic|symlink|evidence set/iu);
  });

  it("allows only one full-gate generation claim for a candidate", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-gate-claim-"));
    roots.push(root);
    let unblockFirst: (() => void) | undefined;
    let firstPhaseStarted: (() => void) | undefined;
    const phaseStarted = new Promise<void>((resolve) => {
      firstPhaseStarted = resolve;
    });
    const phaseUnblocked = new Promise<void>((resolve) => {
      unblockFirst = resolve;
    });
    const runM5BGate = (m5bTestsModule as {
      runM5BGate: (dependencies: Record<string, unknown>) => Promise<unknown>;
    }).runM5BGate;
    const first = runM5BGate({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      generationId: "provider-core-generation-33333333-3333-4333-8333-333333333333",
      runPhase: async (phase: string) => {
        if (phase === "check") {
          firstPhaseStarted?.();
          await phaseUnblocked;
        }
        return gatePhaseOutcome(phase);
      },
      scanProduction: async () => "pass",
      snapshot: async () => snapshot,
    });
    await phaseStarted;

    await expect(runM5BGate({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      generationId: "provider-core-generation-44444444-4444-4444-8444-444444444444",
      runPhase: async (phase: string) => gatePhaseOutcome(phase),
      scanProduction: async () => "pass",
      snapshot: async () => snapshot,
    })).rejects.toThrow(/already claimed/iu);

    unblockFirst?.();
    await expect(first).resolves.toMatchObject({ local_status: "LOCAL_PASS" });
  });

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

  it("runs the full regression with a bounded child and no network claim", async () => {
    const environment = Object.freeze({ PATH: "/captured/toolchain" });
    let observedOptions: Record<string, unknown> | undefined;
    const result = await runM5BBoundedNodeCli({
      environment,
      nodeExecutable: process.execPath,
      repositoryRoot: process.cwd(),
    }, "vitest", "vitest", ["run"], {
      nodeCliInvocation: () => ({
        args: ["/locked/vitest.mjs", "run"],
        executable: process.execPath,
      }),
      runBoundedProcess: async (
        _executable: string,
        _args: readonly string[],
        options: Record<string, unknown>,
      ) => {
        observedOptions = options;
        return {
          code: 0,
          signal: null,
          stderr: Buffer.alloc(0),
          stdout: Buffer.from("passed\n"),
        };
      },
    });
    expect(observedOptions).toMatchObject({
      cwd: process.cwd(),
      env: environment,
      timeoutMs: 300_000,
    });
    expect(result).toMatchObject({ networkEvidence: "NOT_MEASURED" });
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

  it("assigns explicit bounded deadlines to every full-gate phase", () => {
    expect((m5bTestsModule as { M5B_PHASE_DEADLINE_MS?: unknown }).M5B_PHASE_DEADLINE_MS)
      .toEqual({
        "check": 900_000,
        "coverage": 300_000,
        "desktop-build": 300_000,
        "e2e": 180_000,
        "focused-tests": 300_000,
        "package-native-smoke": 900_000,
        "repeat": 180_000,
        "workflow-checks": 60_000,
      });
  });

  it("spends one shared repeat-phase deadline across all 20 attempts", async () => {
    const runM5BPhase = (m5bTestsModule as {
      runM5BPhase?: (
        phase: string,
        session: Record<string, unknown>,
        dependencies: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
    }).runM5BPhase;
    expect(typeof runM5BPhase).toBe("function");
    let elapsedMs = 0;
    const observedTimeouts: number[] = [];
    const result = await runM5BPhase!("repeat", {
      context: { repositoryRoot: process.cwd() },
    }, {
      phaseClock: () => elapsedMs,
      runRepeatAttempt: async (
        _attempt: number,
        _context: unknown,
        options: { timeoutMs: number },
      ) => {
        observedTimeouts.push(options.timeoutMs);
        elapsedMs += 1_000;
        return {
          externalConnections: 0,
          report: repeatReport(),
          tests: M5B_REPEAT_TEST_NAMES.map((name: string) => ({
            name,
            status: "passed",
          })),
        };
      },
    });
    expect(observedTimeouts).toHaveLength(20);
    expect(observedTimeouts[0]).toBe(180_000);
    expect(observedTimeouts[19]).toBe(161_000);
    expect(result).toMatchObject({ externalConnections: 0 });
  });

  it("rejects an in-process workflow phase at its shared deadline", async () => {
    vi.useFakeTimers();
    try {
      const runM5BPhase = (m5bTestsModule as {
        runM5BPhase?: (
          phase: string,
          session: Record<string, unknown>,
          dependencies: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      }).runM5BPhase;
      expect(typeof runM5BPhase).toBe("function");
      const pending = runM5BPhase!("workflow-checks", {
        context: { repositoryRoot: process.cwd() },
      }, {
        verifyWorkflowArtifacts: () => new Promise(() => {}),
      });
      const rejection = expect(pending).rejects.toThrow(/workflow-checks.*deadline/iu);
      await vi.advanceTimersByTimeAsync(60_000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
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

  it("runs workflow artifact checks from the owned fixture without a legacy inventory", async () => {
    const ownedInventory = await lstat(join(
      process.cwd(),
      "tests/fixtures/compatibility/workflows/expected-inventory.json",
    ));
    expect(ownedInventory.isFile()).toBe(true);
    await expect(lstat(join(
      process.cwd(),
      "reference/python/tests/fixtures/workflows/expected-inventory.json",
    ))).rejects.toMatchObject({ code: "ENOENT" });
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
        return {
          externalConnections: 0,
          report: repeatReport(),
          tests: M5B_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" })),
        };
      },
      snapshot: async () => ({
        candidate,
        dirty: false,
        safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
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
        safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
        safeSnapshotSha256: "c".repeat(64),
      }),
    })).rejects.toThrow(/dirty tracked/iu);
    expect(calls).toEqual([]);
  });

  it("rejects a repeat attempt unless all four exact scenarios pass once", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-repeat-result-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("coverage-passed"));

    await expect(runM5BRepeat({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      runAttempt: async () => ({
        externalConnections: 0,
        report: repeatReport(),
        tests: [
          { name: "submit", status: "passed" },
          { name: "collect", status: "passed" },
          { name: "cancel", status: "passed" },
        ],
      }),
      snapshot: async () => ({
        candidate,
        dirty: false,
        safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
        safeSnapshotSha256: "c".repeat(64),
      }),
    })).rejects.toThrow(/four exact|scenario/iu);
  });

  it("rejects repeat claims whose machine report disagrees with declared tests", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-repeat-mismatch-"));
    roots.push(root);
    await writeEvidence(root, "coverage.json", coverage());
    await writeEvidence(root, "generation.json", generation("coverage-passed"));

    await expect(runM5BRepeat({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      runAttempt: async () => ({
        externalConnections: 0,
        report: Buffer.from(JSON.stringify({ success: true, testResults: [] })),
        tests: M5B_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" })),
      }),
      snapshot: async () => snapshot,
    })).rejects.toThrow(/four exact|JSON result|disagree/iu);
  });
});
