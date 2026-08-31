import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { SPEECH_PROVIDERS_GATE_PHASES, SPEECH_PROVIDERS_REPEAT_ATTEMPTS, SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256, SPEECH_PROVIDERS_REPEAT_SCENARIOS, SPEECH_PROVIDERS_REPEAT_TEST_NAMES, createSpeechProvidersCoverageRecord, createSpeechProvidersRepeatRecord, parseSpeechProvidersCoverageRecord, parseSpeechProvidersGateRecord, parseSpeechProvidersPhaseRecord, parseSpeechProvidersRepeatRecord } from "../../scripts/quality/speech-providers/evidence.mjs";
// @ts-expect-error Executable audit runtime intentionally has no declaration file.
import { assertFreshSpeechProvidersEvidence, auditSpeechProviders, validateSpeechProvidersLocalEvidence } from "../../scripts/quality/speech-providers/audit.runtime.mjs";
// @ts-expect-error Executable runner intentionally has no declaration file.
import { SPEECH_PROVIDERS_COVERAGE_ARGS, createSpeechProvidersCheckEnvironment, runSpeechProvidersGate, runSpeechProvidersPhase, runSpeechProvidersRepeat, validateSpeechProvidersCheckPreflight } from "../../scripts/run-speech-providers-tests.runtime.mjs";

const candidate = "a".repeat(40);
const identity = Object.freeze({
  candidate,
  generationId: "provider-core-generation-11111111-1111-4111-8111-111111111111",
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});
const snapshot = Object.freeze({
  candidate,
  dirty: false,
  safeSnapshotId: identity.safeSnapshotId,
  safeSnapshotSha256: identity.safeSnapshotSha256,
});
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

function coverage(overrides: Record<string, unknown> = {}) {
  return createSpeechProvidersCoverageRecord({
    ...identity,
    branches: 80,
    completedAt: "2026-08-03T00:04:00.000Z",
    externalConnections: 0,
    functions: 85,
    lines: 85,
    statements: 85,
    ...overrides,
  });
}

function repeat(overrides: Record<string, unknown> = {}) {
  return createSpeechProvidersRepeatRecord({
    ...identity,
    attempts: Array.from({ length: SPEECH_PROVIDERS_REPEAT_ATTEMPTS }, (_value, index) => ({
      attempt: index + 1,
      external_connections: 0,
      paid_operations: 0,
      safe_result_sha256: SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
      scenarios: SPEECH_PROVIDERS_REPEAT_SCENARIOS,
      status: "PASS",
    })),
    completedAt: "2026-08-03T00:05:00.000Z",
    ...overrides,
  });
}

function machineReport(): Buffer {
  return Buffer.from(JSON.stringify({
    success: true,
    testResults: [{
      assertionResults: SPEECH_PROVIDERS_REPEAT_TEST_NAMES.map((fullName: string) => ({
        fullName,
        status: "passed",
      })),
    }],
  }));
}

async function validGateRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-speech-providers-gate-"));
  roots.push(root);
  let tick = 0;
  const report = machineReport();
  const tests = SPEECH_PROVIDERS_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" }));
  await runSpeechProvidersGate({
    evidenceRoot: root,
    executionContext: { repositoryRoot: root },
    generationId: "provider-core-generation-22222222-2222-4222-8222-222222222222",
    now: () => new Date(Date.parse("2026-08-03T00:00:00.000Z") + tick++ * 1_000),
    runPhase: async (phase: string) => ({
      details: phase === "coverage"
        ? { branches: 80, functions: 85, lines: 85, statements: 85 }
        : phase === "repeat"
          ? {
              attempts: Array.from({ length: 20 }, (_value, index) => ({
                attempt: index + 1,
                externalConnections: 0,
                paidOperations: 0,
                report,
                safeResultSha256: SPEECH_PROVIDERS_REPEAT_SAFE_RESULT_SHA256,
                tests,
              })),
            }
          : {},
      externalConnections: phase === "check" ? null : 0,
      output: Buffer.from(`${phase}:PASS\n`),
    }),
    scanProduction: async () => "pass",
    snapshot: async () => snapshot,
  });
  return root;
}

describe("SpeechProviders candidate-bound local evidence", () => {
  it("uses the semantic speech coverage config path", () => {
    expect(SPEECH_PROVIDERS_COVERAGE_ARGS).toEqual([
      "run",
      "--config",
      "vitest.speech-providers.coverage.config.ts",
    ]);
  });

  it("removes only the inherited PROVIDER_CORE preload controls from the full check", () => {
    const source = Object.freeze({
      NODE_OPTIONS: "--import=file:///locked/provider-core/network-guard.mjs",
      ONEPIX_E2E_TEST_MODE: "1",
      ONEPIX_PROVIDER_CORE_NETWORK_AUDIT_FILE: "/private/tmp/audit.jsonl",
      ONEPIX_PROVIDER_CORE_NETWORK_AUTH: "a".repeat(64),
      ONEPIX_PROVIDER_CORE_NETWORK_SESSION: "provider-core-session",
      PATH: "/captured/toolchain",
    });

    const clean = createSpeechProvidersCheckEnvironment(source);

    expect(clean).toEqual({
      ONEPIX_E2E_TEST_MODE: "1",
      PATH: "/captured/toolchain",
    });
    expect(Object.isFrozen(clean)).toBe(true);
    expect(source.NODE_OPTIONS).toContain("provider-core/network-guard.mjs");
  });

  it("consumes only a same-candidate bounded pre-guard check result", async () => {
    const preflight = {
      candidate,
      completedAt: "2026-08-03T00:01:00.000Z",
      externalConnections: null,
      output: Buffer.from("check:PASS\n"),
      safeSnapshotId: identity.safeSnapshotId,
      safeSnapshotSha256: identity.safeSnapshotSha256,
      startedAt: "2026-08-03T00:00:00.000Z",
    };
    expect(validateSpeechProvidersCheckPreflight(preflight, snapshot)).toMatchObject({
      candidate,
      externalConnections: null,
    });
    expect(() => validateSpeechProvidersCheckPreflight(
      { ...preflight, candidate: "b".repeat(40) },
      snapshot,
    )).toThrow(/preflight|candidate/iu);
    expect(() => validateSpeechProvidersCheckPreflight(
      { ...preflight, output: Buffer.alloc(64 * 1024 * 1024 + 1) },
      snapshot,
    )).toThrow(/preflight|output/iu);

    const outcome = await runSpeechProvidersPhase("check", {
      context: { environment: Object.freeze({}) },
      identity: {
        candidate,
        generation_id: identity.generationId,
        safe_snapshot_id: identity.safeSnapshotId,
        safe_snapshot_sha256: identity.safeSnapshotSha256,
      },
    }, { checkPreflight: preflight });
    expect(outcome).toMatchObject({ externalConnections: null });
    expect(outcome.output).toEqual(Buffer.from("check:PASS\n"));
  });

  it("requires the exact ten phase order and full coverage thresholds", () => {
    expect(SPEECH_PROVIDERS_GATE_PHASES).toEqual([
      "check",
      "speech-contracts",
      "focused-tests",
      "coverage",
      "repeat",
      "e2e",
      "desktop-build",
      "package-verification",
      "native-smoke",
      "production-scan",
    ]);
    expect(parseSpeechProvidersCoverageRecord(coverage())).toMatchObject({
      branches: 80,
      functions: 85,
      lines: 85,
      statements: 85,
    });
    for (const [field, value] of [
      ["branches", 79.99],
      ["functions", 84.99],
      ["lines", 84.99],
      ["statements", 84.99],
    ] as const) {
      expect(() => parseSpeechProvidersCoverageRecord(coverage({ [field]: value })))
        .toThrow(/coverage/iu);
    }
  });

  it("requires twenty zero-cost attempts with one exact safe result", () => {
    expect(parseSpeechProvidersRepeatRecord(repeat()).attempts).toHaveLength(20);
    expect(() => parseSpeechProvidersRepeatRecord(repeat({
      attempts: repeat().attempts.slice(0, 19),
    }))).toThrow(/20/iu);
    for (const mutation of [
      { external_connections: 1 },
      { paid_operations: 1 },
      { safe_result_sha256: "f".repeat(64) },
    ]) {
      const attempts = repeat().attempts.map((attempt: Record<string, unknown>, index: number) =>
        index === 0 ? { ...attempt, ...mutation } : attempt
      );
      expect(() => parseSpeechProvidersRepeatRecord(repeat({ attempts }))).toThrow(/repeat|attempt/iu);
    }
  });

  it("rejects dirty, wrong-commit, and stale candidate evidence", () => {
    expect(auditSpeechProviders({
      candidate,
      candidateClean: false,
      evidence: "pass",
      evidenceCandidate: candidate,
      packageScan: "pass",
    }).blockers).toContain("SPEECH_PROVIDERS_CANDIDATE_DIRTY_OR_CHANGED");
    expect(auditSpeechProviders({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: "b".repeat(40),
      packageScan: "pass",
    }).blockers).toContain("SPEECH_PROVIDERS_EVIDENCE_CANDIDATE_MISMATCH");
    expect(() => assertFreshSpeechProvidersEvidence(
      "2026-08-03T00:00:00.000Z",
      new Date("2026-08-04T00:00:00.001Z"),
    )).toThrow(/expired/iu);
  });

  it("writes and revalidates the exact complete gate lifecycle", async () => {
    const root = await validGateRoot();
    await expect(validateSpeechProvidersLocalEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).resolves.toBe("pass");
    const names = await readdir(join(root, "test-results", "speech-providers", candidate, "local"));
    expect(names).toEqual(expect.arrayContaining([
      "audit.json",
      "coverage.json",
      "gate.json",
      "generation.json",
      "repeat-summary.json",
      "attempt-01.json",
      "attempt-20.json",
      "phase-01.json",
      "phase-10.json",
    ]));
  }, 15_000);

  it("rejects missing, extra, symlinked, wrong-hash, and pre-package-only evidence", async () => {
    const mutations = [
      async (localRoot: string) => rm(join(localRoot, "phase-10.json")),
      async (localRoot: string) => writeFile(join(localRoot, "unexpected.json"), "{}\n"),
      async (localRoot: string) => {
        const outside = join(localRoot, "..", "outside.json");
        await writeFile(outside, "{}\n");
        await symlink(outside, join(localRoot, "linked.json"));
      },
      async (localRoot: string) => writeFile(join(localRoot, "phase-09.log"), "tampered\n"),
      async (localRoot: string) => {
        const coveragePath = join(localRoot, "coverage.json");
        const coverageRecord = JSON.parse(await readFile(coveragePath, "utf8"));
        coverageRecord.safe_snapshot_sha256 = "f".repeat(64);
        await writeFile(coveragePath, JSON.stringify(coverageRecord));
      },
      async (localRoot: string) => {
        const gatePath = join(localRoot, "gate.json");
        const gate = JSON.parse(await readFile(gatePath, "utf8"));
        gate.phases = gate.phases.slice(0, 8);
        await writeFile(gatePath, JSON.stringify(gate));
      },
    ];
    for (const mutate of mutations) {
      const root = await validGateRoot();
      const localRoot = join(root, "test-results", "speech-providers", candidate, "local");
      await mutate(localRoot);
      await expect(validateSpeechProvidersLocalEvidence({
        candidate,
        evidenceRoot: root,
        now: new Date("2026-08-03T01:00:00.000Z"),
      })).rejects.toThrow(/evidence|file|gate|hash|phase|symbolic/iu);
    }
  }, 30_000);

  it("fails the standalone repeat runner closed on network or paid operations", async () => {
    for (const outcome of [
      { externalConnections: 1, paidOperations: 0 },
      { externalConnections: 0, paidOperations: 1 },
    ]) {
      let attempts = 0;
      await expect(runSpeechProvidersRepeat({
        executionContext: { repositoryRoot: process.cwd() },
        runAttempt: async () => {
          attempts += 1;
          return { ...outcome, report: Buffer.from("{}"), tests: [] };
        },
        snapshot: async () => snapshot,
      })).rejects.toThrow(/external|network|paid/iu);
      expect(attempts).toBe(1);
    }
  });

  it("rejects wrong phase generation and safe-snapshot identity", () => {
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
    expect(parseSpeechProvidersPhaseRecord(phase).candidate).toBe(candidate);
    expect(() => parseSpeechProvidersPhaseRecord({ ...phase, generation_id: "wrong" }))
      .toThrow(/phase/iu);
    const gate = {
      candidate,
      completed_at: "2026-08-03T00:12:00.000Z",
      generation_id: identity.generationId,
      kind: "gate",
      phases: SPEECH_PROVIDERS_GATE_PHASES.map((_phase: string, index: number) => ({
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
    expect(parseSpeechProvidersGateRecord(gate).phases).toHaveLength(10);
    expect(() => parseSpeechProvidersGateRecord({ ...gate, phases: gate.phases.reverse() }))
      .toThrow(/gate|phase/iu);
  });
});
