import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-ignore Executable evidence policy intentionally has no declaration file.
import { DIRECT_MEDIA_PROVIDERS_GATE_PHASES, DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS, createDirectMediaProvidersCoverageRecord, createDirectMediaProvidersRepeatRecord, parseDirectMediaProvidersCoverageRecord, parseDirectMediaProvidersGateRecord, parseDirectMediaProvidersPhaseRecord, parseDirectMediaProvidersRepeatRecord } from "../../scripts/quality/direct-media-providers/evidence.mjs";
// @ts-ignore Executable audit runtime intentionally has no declaration file.
import { auditDirectMediaProviders, assertFreshDirectMediaProvidersEvidence } from "../../scripts/quality/direct-media-providers/audit.runtime.mjs";
// @ts-ignore Executable audit runtime intentionally has no declaration file.
import * as directMediaProvidersAuditModule from "../../scripts/quality/direct-media-providers/audit.runtime.mjs";
// @ts-ignore Executable runner intentionally has no declaration file.
import * as directMediaProvidersTestsModule from "../../scripts/run-direct-media-providers-tests.runtime.mjs";

const candidate = "a".repeat(40);
const identity = Object.freeze({
  candidate,
  generationId: "provider-core-generation-11111111-1111-4111-8111-111111111111",
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});
const roots: string[] = [];
const snapshot = Object.freeze({
  candidate,
  dirty: false,
  safeSnapshotId: identity.safeSnapshotId,
  safeSnapshotSha256: identity.safeSnapshotSha256,
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function coverage(overrides: Record<string, unknown> = {}) {
  return createDirectMediaProvidersCoverageRecord({
    ...identity,
    branches: 80,
    completedAt: "2026-08-03T00:00:00.000Z",
    externalConnections: 0,
    lines: 85,
    ...overrides,
  });
}

function repeat(overrides: Record<string, unknown> = {}) {
  return createDirectMediaProvidersRepeatRecord({
    ...identity,
    attempts: Array.from({ length: DIRECT_MEDIA_PROVIDERS_REPEAT_ATTEMPTS }, (_value, index) => ({
      attempt: index + 1,
      external_connections: 0,
      scenarios: ["submit", "recover", "poll", "cancel"],
      status: "PASS",
    })),
    completedAt: "2026-08-03T00:01:00.000Z",
    ...overrides,
  });
}

describe("DirectMediaProviders candidate-bound local evidence", () => {
  it("uses the semantic direct-media coverage config path", () => {
    expect((directMediaProvidersTestsModule as {
      DIRECT_MEDIA_PROVIDERS_COVERAGE_ARGS?: readonly string[];
    }).DIRECT_MEDIA_PROVIDERS_COVERAGE_ARGS).toEqual([
      "run",
      "--config",
      "vitest.direct-media-providers.coverage.config.ts",
    ]);
  });

  it("requires all eleven phase-isolated local gates in their exact order", () => {
    expect(DIRECT_MEDIA_PROVIDERS_GATE_PHASES).toEqual([
      "check",
      "provider-compatibility",
      "provider-contracts",
      "focused-tests",
      "coverage",
      "repeat",
      "e2e",
      "desktop-build",
      "package-verification",
      "native-smoke",
      "production-scan",
    ]);
    const gate = {
      candidate,
      completed_at: "2026-08-03T00:12:00.000Z",
      generation_id: identity.generationId,
      kind: "gate",
      phases: DIRECT_MEDIA_PROVIDERS_GATE_PHASES.map((_phase: string, index: number) => ({
        path: `phase-${String(index + 1).padStart(2, "0")}.json`,
        sha256: "d".repeat(64),
      })),
      safe_snapshot_id: identity.safeSnapshotId,
      safe_snapshot_sha256: identity.safeSnapshotSha256,
      schema_version: 1,
      started_at: "2026-08-03T00:00:00.000Z",
      status: "PASS",
      trust_scope: "local-controlled-checkout-v1",
    };
    expect(parseDirectMediaProvidersGateRecord(gate).phases).toHaveLength(11);
    expect(() => parseDirectMediaProvidersGateRecord({ ...gate, phases: gate.phases.slice(0, 10) }))
      .toThrow(/full gate|phase/iu);
  });

  it("runs the exact frozen provider compatibility suite through the bounded network-audited runner", async () => {
    const runDirectMediaProvidersPhase = (directMediaProvidersTestsModule as {
      runDirectMediaProvidersPhase?: (
        phase: string,
        session: Record<string, unknown>,
        dependencies: Record<string, unknown>,
      ) => Promise<{
        externalConnections: number;
        output: Buffer;
      }>;
    }).runDirectMediaProvidersPhase;
    expect(typeof runDirectMediaProvidersPhase).toBe("function");

    const expectedArgv = [
      "run",
      "tests/contract/provider-legacy-compatibility.contract.test.ts",
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/dashscope-video.test.ts",
      "packages/provider-adapters/test/dashscope-vision.test.ts",
      "packages/provider-adapters/test/kling-video.test.ts",
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/openai-image.test.ts",
      "packages/provider-adapters/test/seedance-video.test.ts",
      "packages/provider-adapters/test/seedream-image.test.ts",
    ];
    const boundedResult = Object.freeze({
      code: 0,
      signal: null,
      stderr: Buffer.alloc(0),
      stdout: Buffer.from("provider-compatibility:PASS\n"),
    });
    const observed: Record<string, unknown> = {};
    const result = await runDirectMediaProvidersPhase!("provider-compatibility", {
      context: {
        environment: Object.freeze({}),
        nodeExecutable: process.execPath,
        repositoryRoot: process.cwd(),
      },
    }, {
      nodeCliInvocation: (packageName: string, binName: string, args: readonly string[]) => {
        observed.packageName = packageName;
        observed.binName = binName;
        return { args, executable: "vitest" };
      },
      phaseClock: () => 0,
      runBoundedProcess: async (
        executable: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => {
        observed.executable = executable;
        observed.args = args;
        observed.processOptions = options;
        return boundedResult;
      },
      runWithNetworkAudit: async (
        execute: (environment: Readonly<Record<string, string>>) => Promise<unknown>,
        options: Record<string, unknown>,
      ) => {
        observed.auditOptions = options;
        return {
          audit: { externalConnections: 0 },
          value: await execute(Object.freeze({})),
        };
      },
    });

    expect(observed).toMatchObject({
      args: expectedArgv,
      auditOptions: { phase: "provider-compatibility" },
      binName: "vitest",
      executable: "vitest",
      packageName: "vitest",
      processOptions: {
        maxStderrBytes: 32 * 1024 * 1024,
        maxStdoutBytes: 64 * 1024 * 1024,
        maxTotalBytes: 64 * 1024 * 1024,
        timeoutMs: 600_000,
      },
    });
    expect(result).toEqual({
      details: {},
      externalConnections: 0,
      output: boundedResult.stdout,
    });
  });

  it("rejects wrong-SHA and expired phase evidence", () => {
    const phase = {
      candidate,
      completed_at: "2026-08-03T00:01:00.000Z",
      details: {},
      external_connections: null,
      generation_id: identity.generationId,
      index: 1,
      kind: "phase",
      name: "check",
      output_path: "phase-01.log",
      output_sha256: "d".repeat(64),
      safe_snapshot_id: identity.safeSnapshotId,
      safe_snapshot_sha256: identity.safeSnapshotSha256,
      schema_version: 1,
      started_at: "2026-08-03T00:00:00.000Z",
      status: "PASS",
      trust_scope: "local-controlled-checkout-v1",
    };
    expect(parseDirectMediaProvidersPhaseRecord(phase).candidate).toBe(candidate);
    expect(() => assertFreshDirectMediaProvidersEvidence(
      phase.completed_at,
      new Date("2026-08-04T00:01:00.001Z"),
    )).toThrow(/expired/iu);
    expect(auditDirectMediaProviders({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: "b".repeat(40),
      packageScan: "pass",
    }).blockers).toContain("DIRECT_MEDIA_PROVIDERS_EVIDENCE_CANDIDATE_MISMATCH");
  });

  it("enforces at least 85 percent lines and 80 percent branches", () => {
    expect(parseDirectMediaProvidersCoverageRecord(coverage())).toMatchObject({
      branches: 80,
      lines: 85,
      status: "PASS",
    });
    expect(() => parseDirectMediaProvidersCoverageRecord(coverage({ lines: 84.99 }))).toThrow(/coverage/iu);
    expect(() => parseDirectMediaProvidersCoverageRecord(coverage({ branches: 79.99 }))).toThrow(/coverage/iu);
  });

  it("requires exactly twenty complete async lifecycle attempts", () => {
    expect(parseDirectMediaProvidersRepeatRecord(repeat()).attempts).toHaveLength(20);
    expect(() => parseDirectMediaProvidersRepeatRecord(repeat({
      attempts: repeat().attempts.slice(0, 19),
    }))).toThrow(/20/iu);
  });

  it("reports local pass without claiming deferred trusted CI", () => {
    expect(auditDirectMediaProviders({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: candidate,
      packageScan: "pass",
    })).toEqual({
      blockers: [],
      local_status: "LOCAL_PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
  });

  it("writes and revalidates one exact clean full-gate lifecycle", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-direct-media-providers-gate-"));
    roots.push(root);
    await mkdir(join(root, "test-results"), { recursive: true });
    const phases: string[] = [];
    const runDirectMediaProvidersGate = (directMediaProvidersTestsModule as {
      runDirectMediaProvidersGate?: (dependencies: Record<string, unknown>) => Promise<unknown>;
    }).runDirectMediaProvidersGate;
    const validateDirectMediaProvidersLocalEvidence = (directMediaProvidersAuditModule as {
      validateDirectMediaProvidersLocalEvidence?: (options: Record<string, unknown>) => Promise<unknown>;
    }).validateDirectMediaProvidersLocalEvidence;
    expect(typeof runDirectMediaProvidersGate).toBe("function");
    expect(typeof validateDirectMediaProvidersLocalEvidence).toBe("function");

    const repeatReport = Buffer.from(JSON.stringify({
      success: true,
      testResults: [{
        assertionResults: [
          "async direct media runtime submits once, persists the accepted task, then materializes a terminal result",
          "async direct media runtime restarts from the persisted recovery envelope without submitting again",
          "async direct media runtime retries transient polling but never the accepted submission",
          "async direct media runtime cancels an owned queued task and completes only after a durable safe failure",
        ].map((fullName) => ({ fullName, status: "passed" })),
      }],
    }));
    const tests = JSON.parse(repeatReport.toString("utf8"))
      .testResults[0].assertionResults.map(({ fullName, status }: Record<string, string>) => ({
        name: fullName,
        status,
      }));
    let tick = 0;
    const result = await runDirectMediaProvidersGate!({
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      generationId: "provider-core-generation-22222222-2222-4222-8222-222222222222",
      now: () => new Date(Date.parse("2026-08-03T00:00:00.000Z") + tick++ * 1_000),
      runPhase: async (phase: string) => {
        phases.push(phase);
        return {
          details: phase === "coverage"
            ? { branches: 80, lines: 85 }
            : phase === "repeat"
              ? {
                  attempts: Array.from({ length: 20 }, (_value, index) => ({
                    attempt: index + 1,
                    externalConnections: 0,
                    report: repeatReport,
                    tests,
                  })),
                }
              : {},
          externalConnections: phase === "check" ? null : 0,
          output: Buffer.from(`${phase}:PASS\n`),
        };
      },
      scanProduction: async () => "pass",
      snapshot: async () => snapshot,
    });
    expect(phases).toEqual(DIRECT_MEDIA_PROVIDERS_GATE_PHASES);
    expect(result).toMatchObject({
      local_status: "LOCAL_PASS",
      trusted_ci_status: "DEFERRED_NOT_RUN",
    });
    await expect(validateDirectMediaProvidersLocalEvidence!({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).resolves.toBe("pass");
    const names = await readdir(join(root, "test-results", "direct-media-providers", candidate, "local"));
    expect(names).toEqual(expect.arrayContaining([
      "audit.json",
      "coverage.json",
      "gate.json",
      "generation.json",
      "repeat-summary.json",
      "attempt-01.json",
      "attempt-20.json",
      "phase-01.json",
      "phase-11.json",
    ]));
    await expect(validateDirectMediaProvidersLocalEvidence!({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-04T00:00:12.001Z"),
    })).rejects.toThrow(/expired/iu);
  });

  it("fails the standalone repeat runner closed on external connections", async () => {
    const runDirectMediaProvidersRepeat = (directMediaProvidersTestsModule as {
      runDirectMediaProvidersRepeat?: (dependencies: Record<string, unknown>) => Promise<unknown>;
    }).runDirectMediaProvidersRepeat;
    expect(typeof runDirectMediaProvidersRepeat).toBe("function");
    let attempts = 0;
    await expect(runDirectMediaProvidersRepeat!({
      executionContext: { repositoryRoot: process.cwd() },
      runAttempt: async () => {
        attempts += 1;
        return {
          externalConnections: 1,
          report: Buffer.from("{}"),
          tests: [],
        };
      },
      snapshot: async () => snapshot,
    })).rejects.toThrow(/external|network/iu);
    expect(attempts).toBe(1);
  });
});
