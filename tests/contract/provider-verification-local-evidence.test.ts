import { describe, expect, it } from "vitest";

// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_GATE_PHASES, PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION, PROVIDER_VERIFICATION_REPEAT_ATTEMPTS, createProviderVerificationAttemptRecord, createProviderVerificationAuditRecord, createProviderVerificationCoverageRecord, createProviderVerificationFixtureMatrixRecord, createProviderVerificationGateRecord, createProviderVerificationGenerationRecord, createProviderVerificationPhaseRecord, createProviderVerificationRepeatRecord, parseProviderVerificationAttemptRecord, parseProviderVerificationAuditRecord, parseProviderVerificationCoverageRecord, parseProviderVerificationFixtureMatrixRecord, parseProviderVerificationGateRecord, parseProviderVerificationGenerationRecord, parseProviderVerificationPhaseRecord, parseProviderVerificationRepeatRecord, sameProviderVerificationIdentity } from "../../scripts/quality/provider-verification/local-evidence.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { canonicalJson, parseJsonExact, sha256 } from "../../scripts/quality/provider-core/evidence-schema.mjs";
// @ts-expect-error Executable repeat policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256, PROVIDER_VERIFICATION_REPEAT_SCENARIOS, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES } from "../../scripts/quality/provider-verification/repeat.mjs";
import { PROVIDER_VERIFICATION_COVERAGE_EXCLUDE, PROVIDER_VERIFICATION_COVERAGE_INCLUDE, PROVIDER_VERIFICATION_COVERAGE_TESTS, PROVIDER_VERIFICATION_COVERAGE_THRESHOLDS } from "../../vitest.provider-verification.coverage.config";

const candidate = "a".repeat(40);
const identity = Object.freeze({
  candidate,
  generationId: "provider-core-generation-11111111-1111-4111-8111-111111111111",
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});

function coverage(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationCoverageRecord({
    ...identity,
    branches: 80,
    completedAt: "2026-08-03T00:05:00.000Z",
    externalConnections: 0,
    functions: 70,
    lines: 85,
    paidOperations: 0,
    statements: 75,
    ...overrides,
  });
}

function matrix(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationFixtureMatrixRecord({
    ...identity,
    completedAt: "2026-08-03T00:04:00.000Z",
    externalConnections: 0,
    paidOperations: 0,
    reportPath: "fixture-matrix-result.json",
    reportSha256: "d".repeat(64),
    requirements: ["async.poll.running", "transport.auth.401"],
    ...overrides,
  });
}

function repeatAttempts() {
  return Array.from({ length: PROVIDER_VERIFICATION_REPEAT_ATTEMPTS }, (_value, index) => ({
    attempt: index + 1,
    external_connections: 0,
    paid_operations: 0,
    safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
    scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
    status: "PASS",
  }));
}

function repeat(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationRepeatRecord({
    ...identity,
    attempts: repeatAttempts(),
    completedAt: "2026-08-03T00:06:00.000Z",
    externalConnections: 0,
    paidOperations: 0,
    ...overrides,
  });
}

function phase(index = 1, overrides: Record<string, unknown> = {}) {
  return createProviderVerificationPhaseRecord({
    ...identity,
    completedAt: `2026-08-03T00:${String(index).padStart(2, "0")}:01.000Z`,
    details: { assertions: 1 },
    externalConnections: 0,
    index,
    outputSha256: "f".repeat(64),
    paidOperations: 0,
    startedAt: `2026-08-03T00:${String(index).padStart(2, "0")}:00.000Z`,
    ...overrides,
  });
}

function gate(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationGateRecord({
    ...identity,
    completedAt: "2026-08-03T00:12:00.000Z",
    phases: PROVIDER_VERIFICATION_GATE_PHASES.map((_name: string, index: number) => ({
      path: `phase-${String(index + 1).padStart(2, "0")}.json`,
      sha256: String(index + 1).padStart(64, "0"),
    })),
    startedAt: "2026-08-03T00:00:00.000Z",
    ...overrides,
  });
}

describe("ProviderVerification strict local evidence", () => {
  it("covers every Provider Adapter source with only the reviewed barrel exclusion", () => {
    expect(PROVIDER_VERIFICATION_COVERAGE_INCLUDE).toEqual([
      "packages/provider-adapters/src/**/*.ts",
    ]);
    expect(PROVIDER_VERIFICATION_COVERAGE_EXCLUDE).toEqual(["**/index.ts"]);
    expect(PROVIDER_VERIFICATION_COVERAGE_THRESHOLDS).toEqual({ branches: 80, lines: 85 });
    expect(PROVIDER_VERIFICATION_COVERAGE_TESTS).toEqual([
      "packages/provider-adapters/test/**/*.test.ts",
    ]);
    expect(PROVIDER_VERIFICATION_COVERAGE_EXCLUDE.some((pattern: string) =>
      /vendor|provider|adapter|node/iu.test(pattern)
    )).toBe(false);
  });

  it("fixes the schema, phase order, repeat count, and aggregate thresholds", () => {
    expect(PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION).toBe(1);
    expect(PROVIDER_VERIFICATION_REPEAT_ATTEMPTS).toBe(20);
    expect(PROVIDER_VERIFICATION_GATE_PHASES).toEqual([
      "check",
      "provider-compatibility",
      "provider-contracts",
      "fixture-matrix",
      "coverage",
      "repeat",
      "e2e",
      "desktop-build",
      "package-verification",
      "native-smoke",
      "production-scan",
    ]);
    expect(Object.isFrozen(PROVIDER_VERIFICATION_GATE_PHASES)).toBe(true);

    expect(parseProviderVerificationCoverageRecord(coverage())).toMatchObject({
      branches: 80,
      functions: 70,
      lines: 85,
      statements: 75,
    });
    expect(() => parseProviderVerificationCoverageRecord({ ...coverage(), branches: 79.99 }))
      .toThrow(/coverage/iu);
    expect(() => parseProviderVerificationCoverageRecord({ ...coverage(), lines: 84.99 }))
      .toThrow(/coverage/iu);
  });

  it("parses and freezes every exact local record shape", () => {
    const fixtures = matrix();
    const repeated = repeat();
    const generated = createProviderVerificationGenerationRecord({
      ...identity,
      status: "gate-running",
      updatedAt: "2026-08-03T00:00:00.000Z",
    });
    const firstPhase = phase();
    const completeGate = gate();
    const gateBytes = Buffer.from(`${canonicalJson(completeGate)}\n`);
    const audit = createProviderVerificationAuditRecord({
      ...identity,
      completedAt: "2026-08-03T00:13:00.000Z",
      gateSha256: sha256(gateBytes),
    });
    const attempt = createProviderVerificationAttemptRecord({
      ...identity,
      attempt: 1,
      externalConnections: 0,
      outputSha256: "1".repeat(64),
      paidOperations: 0,
      safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
      tests: PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" })),
    });

    for (const record of [
      fixtures,
      repeated,
      generated,
      firstPhase,
      completeGate,
      audit,
      attempt,
    ]) expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(fixtures.requirements)).toBe(true);
    expect(Object.isFrozen(repeated.attempts)).toBe(true);
    expect(Object.isFrozen(firstPhase.details)).toBe(true);
    expect(Object.isFrozen(completeGate.phases)).toBe(true);
    expect(Object.isFrozen(attempt.tests)).toBe(true);

    expect(parseProviderVerificationFixtureMatrixRecord(fixtures)).toEqual(fixtures);
    expect(parseProviderVerificationRepeatRecord(repeated)).toEqual(repeated);
    expect(parseProviderVerificationGenerationRecord(generated)).toEqual(generated);
    expect(parseProviderVerificationPhaseRecord(firstPhase)).toEqual(firstPhase);
    expect(parseProviderVerificationGateRecord(completeGate)).toEqual(completeGate);
    expect(parseProviderVerificationAuditRecord(audit)).toEqual(audit);
    expect(parseProviderVerificationAttemptRecord(attempt)).toEqual(attempt);
  });

  it("rejects unknown, stale, reordered, nonzero-cost, and malformed records", () => {
    expect(() => parseProviderVerificationCoverageRecord({ ...coverage(), unknown: true }))
      .toThrow(/coverage/iu);
    expect(() => parseProviderVerificationCoverageRecord({ ...coverage(), paid_operations: 1 }))
      .toThrow(/coverage/iu);
    expect(() => parseProviderVerificationFixtureMatrixRecord({
      ...matrix(),
      requirements: ["transport.auth.401", "async.poll.running"],
    })).toThrow(/fixture matrix/iu);
    expect(() => parseProviderVerificationRepeatRecord({
      ...repeat(),
      attempts: repeat().attempts.slice(0, 19),
    })).toThrow(/20/iu);
    expect(() => parseProviderVerificationRepeatRecord({
      ...repeat(),
      attempts: repeat().attempts.map((attempt: Record<string, unknown>, index: number) =>
        index === 0 ? { ...attempt, external_connections: 1 } : attempt
      ),
    })).toThrow(/repeat|attempt/iu);
    expect(() => parseProviderVerificationPhaseRecord({ ...phase(), external_connections: 1 }))
      .toThrow(/phase/iu);
    expect(() => parseProviderVerificationPhaseRecord({ ...phase(), paid_operations: 1 }))
      .toThrow(/phase/iu);
    expect(() => parseProviderVerificationGateRecord({ ...gate(), phases: gate().phases.slice(1) }))
      .toThrow(/gate|phase/iu);
    expect(() => parseProviderVerificationGateRecord({
      ...gate(),
      phases: [gate().phases[1], gate().phases[0], ...gate().phases.slice(2)],
    })).toThrow(/gate|phase/iu);
    expect(() => parseProviderVerificationAuditRecord({
      ...createProviderVerificationAuditRecord({
        ...identity,
        completedAt: "2026-08-03T00:13:00.000Z",
        gateSha256: "2".repeat(64),
      }),
      trusted_ci_status: "DEFERRED_NOT_RUN",
    })).toThrow(/audit/iu);
  });

  it("rejects hostile JavaScript values before reading accessors", () => {
    let getterReads = 0;
    const accessor = { ...coverage() };
    Object.defineProperty(accessor, "lines", {
      enumerable: true,
      get() {
        getterReads += 1;
        return 85;
      },
    });

    expect(() => parseProviderVerificationCoverageRecord(new Proxy({ ...coverage() }, {})))
      .toThrow(/coverage/iu);
    expect(() => parseProviderVerificationCoverageRecord(accessor)).toThrow(/coverage/iu);
    expect(getterReads).toBe(0);
    const attempts = repeatAttempts();
    Object.defineProperty(attempts, "0", {
      enumerable: true,
      get() {
        getterReads += 1;
        return repeatAttempts()[0];
      },
    });
    expect(() => parseProviderVerificationRepeatRecord({ ...repeat(), attempts })).toThrow(/repeat/iu);
    expect(getterReads).toBe(0);
    expect(() => parseProviderVerificationCoverageRecord([])).toThrow(/coverage/iu);
    expect(() => parseProviderVerificationCoverageRecord({ ...coverage(), lines: Number.NaN }))
      .toThrow(/coverage/iu);
    expect(() => parseProviderVerificationPhaseRecord({ ...phase(), index: Number.MAX_SAFE_INTEGER + 1 }))
      .toThrow(/phase/iu);
  });

  it("binds phase time, bounds, identity, and canonical JSON digests", () => {
    expect(() => parseProviderVerificationPhaseRecord({
      ...phase(),
      completed_at: "2026-08-03T00:00:00.000Z",
      started_at: "2026-08-03T00:00:01.000Z",
    })).toThrow(/phase/iu);
    expect(() => parseProviderVerificationPhaseRecord({
      ...phase(),
      index: PROVIDER_VERIFICATION_GATE_PHASES.length + 1,
      name: "outside",
      output_path: "phase-12.log",
    })).toThrow(/phase/iu);
    expect(sameProviderVerificationIdentity(
      {
        candidate,
        generation_id: identity.generationId,
        safe_snapshot_id: identity.safeSnapshotId,
        safe_snapshot_sha256: identity.safeSnapshotSha256,
      },
      {
        candidate,
        generation_id: identity.generationId,
        safe_snapshot_id: identity.safeSnapshotId,
        safe_snapshot_sha256: identity.safeSnapshotSha256,
      },
    )).toBe(true);
    expect(sameProviderVerificationIdentity(
      {
        candidate,
        generation_id: identity.generationId,
        safe_snapshot_id: identity.safeSnapshotId,
        safe_snapshot_sha256: identity.safeSnapshotSha256,
      },
      {
        candidate: "b".repeat(40),
        generation_id: identity.generationId,
        safe_snapshot_id: identity.safeSnapshotId,
        safe_snapshot_sha256: identity.safeSnapshotSha256,
      },
    )).toBe(false);
    expect(() => parseJsonExact(Buffer.from('{"status":"PASS","status":"FAIL"}')))
      .toThrow(/evidence JSON/iu);
  });
});
