import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable Fixture matrix policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS, PROVIDER_VERIFICATION_FIXTURE_TEST_FILES } from "../../scripts/quality/provider-verification/fixture-matrix.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_GATE_PHASES, PROVIDER_VERIFICATION_REPEAT_ATTEMPTS } from "../../scripts/quality/provider-verification/local-evidence.mjs";
// @ts-expect-error Executable repeat policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256, PROVIDER_VERIFICATION_REPEAT_TEST_FILES, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES } from "../../scripts/quality/provider-verification/repeat.mjs";
// @ts-expect-error Executable audit runtime intentionally has no declaration file.
import { validateProviderVerificationLocalEvidence } from "../../scripts/quality/provider-verification/audit.runtime.mjs";
// @ts-expect-error Executable check runtime intentionally has no declaration file.
import { createProviderVerificationCheckEnvironment, runProviderVerificationCheckPreflight, validateProviderVerificationCheckPreflight } from "../../scripts/run-provider-verification-check.runtime.mjs";
// @ts-expect-error Executable gate runtime intentionally has no declaration file.
import { PROVIDER_VERIFICATION_PHASE_DEADLINE_MS, runProviderVerificationGate, runProviderVerificationPhase, runProviderVerificationRepeat, validateProviderVerificationProviderContractReport } from "../../scripts/run-provider-verification-tests.runtime.mjs";

const candidate = "a".repeat(40);
const generationId = "provider-core-generation-22222222-2222-4222-8222-222222222222";
const snapshot = Object.freeze({
  candidate,
  dirty: false,
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

function reportFor(
  files: readonly string[],
  names: readonly string[],
  namesByFile?: ReadonlyMap<string, readonly string[]>,
) {
  return Buffer.from(JSON.stringify({
    success: true,
    testResults: files.map((file) => ({
      assertionResults: (namesByFile?.get(file) ?? names).map((fullName) => ({
        fullName,
        status: "passed",
      })),
      name: `/workspace/onePix/${file}`,
      status: "passed",
    })),
  }));
}

function fixtureReport() {
  const byFile = new Map<string, string[]>();
  for (const file of PROVIDER_VERIFICATION_FIXTURE_TEST_FILES) byFile.set(file, []);
  for (const requirement of PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS) {
    byFile.get(requirement.test_file)?.push(requirement.test_name);
  }
  for (const [file, names] of byFile) {
    if (names.length === 0) names.push(`fixture selection sentinel: ${file}`);
  }
  return reportFor(PROVIDER_VERIFICATION_FIXTURE_TEST_FILES, [], byFile);
}

function repeatReport() {
  const byFile = new Map<string, string[]>();
  for (const file of PROVIDER_VERIFICATION_REPEAT_TEST_FILES) {
    byFile.set(file, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.filter((name: string) =>
      file.includes("comfyui")
        ? name.startsWith("ComfyUI")
        : file.includes("runninghub")
          ? name.startsWith("RunningHub")
          : file.includes("direct-media")
            ? name.startsWith("async direct media")
            : name.startsWith("Speech providers offline runtime")
    ));
  }
  return reportFor(PROVIDER_VERIFICATION_REPEAT_TEST_FILES, [], byFile);
}

function providerReport() {
  return fixtureReport();
}

function checkPreflight(report = providerReport()) {
  return {
    candidate,
    completedAt: "2026-08-03T00:00:02.000Z",
    externalConnections: 0,
    output: Buffer.from("check:PASS\n"),
    report,
    safeSnapshotId: snapshot.safeSnapshotId,
    safeSnapshotSha256: snapshot.safeSnapshotSha256,
    startedAt: "2026-08-03T00:00:00.000Z",
  };
}

function phaseOutcome(phase: string) {
  const repeat = repeatReport();
  const tests = PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name: string) => ({
    name,
    status: "passed",
  }));
  return {
    details: phase === "fixture-matrix"
      ? { report: fixtureReport() }
      : phase === "coverage"
        ? { branches: 80, functions: 90, lines: 85, statements: 90 }
        : phase === "repeat"
          ? {
              attempts: Array.from({ length: PROVIDER_VERIFICATION_REPEAT_ATTEMPTS }, (_value, index) => ({
                attempt: index + 1,
                externalConnections: 0,
                paidOperations: 0,
                report: repeat,
                safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
                tests,
              })),
            }
          : {},
    externalConnections: 0,
    output: Buffer.from(`${phase}:PASS\n`),
    paidOperations: 0,
  };
}

describe("ProviderVerification consolidated local gate", () => {
  it("keeps the pre-guard check candidate-bound and machine-readable", () => {
    const source = Object.freeze({
      NODE_OPTIONS: "--import=file:///locked/provider-core/network-guard.mjs",
      ONEPIX_PROVIDER_CORE_NETWORK_AUTH: "a".repeat(64),
      ONEPIX_PROVIDER_CORE_NETWORK_SESSION: "provider-core-session",
      PATH: "/captured/toolchain",
    });
    expect(createProviderVerificationCheckEnvironment(source)).toEqual({
      PATH: "/captured/toolchain",
    });
    expect(validateProviderVerificationCheckPreflight(checkPreflight(), snapshot)).toMatchObject({
      candidate,
      externalConnections: 0,
    });
    expect(() => validateProviderVerificationCheckPreflight({
      ...checkPreflight(),
      candidate: "b".repeat(40),
    }, snapshot)).toThrow(/preflight|candidate/iu);
    expect(() => validateProviderVerificationCheckPreflight({
      ...checkPreflight(),
      report: Buffer.alloc(128 * 1024 * 1024 + 1),
    }, snapshot)).toThrow(/preflight|report/iu);
  });

  it("runs full TypeScript checks exactly once before the root guard", async () => {
    const calls: Array<{ args: readonly string[]; bin: string }> = [];
    let snapshots = 0;
    let tick = 0;
    const preflight = await runProviderVerificationCheckPreflight({
      executionContext: {
        environment: Object.freeze({ PATH: "/captured/toolchain" }),
        repositoryRoot: process.cwd(),
      },
      now: () => new Date(Date.parse("2026-08-03T00:00:00.000Z") + tick++),
      phaseClock: () => tick,
      runLocalNodeCli: async (
        _context: unknown,
        _package: string,
        bin: string,
        args: readonly string[],
      ) => {
        calls.push({ args, bin });
        const output = args.find((value) => value.startsWith("--outputFile="));
        if (output !== undefined) {
          await writeFile(output.slice("--outputFile=".length), providerReport());
        }
        return {
          result: {
            stderr: Buffer.alloc(0),
            stdout: Buffer.from(`${bin}:PASS\n`),
          },
        };
      },
      snapshot: async () => {
        snapshots += 1;
        return snapshot;
      },
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ bin: "tsc" });
    expect(calls[1]).toMatchObject({ bin: "vitest" });
    expect(calls[1]?.args).toEqual(expect.arrayContaining([
      "run",
      "--testTimeout=20000",
      "--reporter=json",
    ]));
    expect(snapshots).toBe(2);
    expect(validateProviderVerificationProviderContractReport(preflight.report).tests)
      .toHaveLength(PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.length);
  });

  it("validates provider contracts from the full-suite report without rerunning Vitest", async () => {
    const report = providerReport();
    expect(validateProviderVerificationProviderContractReport(report)).toMatchObject({
      test_files: expect.arrayContaining([
        "packages/provider-adapters/test/comfyui-workflow.test.ts",
        "packages/provider-adapters/test/direct-media-async-runtime.test.ts",
        "packages/provider-adapters/test/runninghub-workflow.test.ts",
      ]),
    });
    const runNode = vi.fn();
    const result = await runProviderVerificationPhase("provider-contracts", {
      context: { environment: Object.freeze({}) },
      identity: {
        candidate,
        generation_id: generationId,
        safe_snapshot_id: snapshot.safeSnapshotId,
        safe_snapshot_sha256: snapshot.safeSnapshotSha256,
      },
    }, {
      checkPreflight: checkPreflight(report),
      runNodeCli: runNode,
    });
    expect(result).toMatchObject({ externalConnections: 0, paidOperations: 0 });
    expect(runNode).not.toHaveBeenCalled();
  });

  it("fixes exact phase order and bounded deadlines", () => {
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
    expect(Object.keys(PROVIDER_VERIFICATION_PHASE_DEADLINE_MS).sort())
      .toEqual([...PROVIDER_VERIFICATION_GATE_PHASES].sort());
    expect(PROVIDER_VERIFICATION_GATE_PHASES).toContain("provider-compatibility");
    expect(PROVIDER_VERIFICATION_GATE_PHASES).not.toContain("python-characterization");
    expect(PROVIDER_VERIFICATION_PHASE_DEADLINE_MS["provider-compatibility"]).toBe(600_000);
    expect((Object.values(PROVIDER_VERIFICATION_PHASE_DEADLINE_MS) as number[]).every((value) =>
      Number.isSafeInteger(value) && value >= 60_000 && value <= 1_800_000
    )).toBe(true);
  });

  it("runs the frozen provider compatibility suite through the local Vitest policy", async () => {
    const runNodeCli = vi.fn(async () => ({
      externalConnections: 0,
      result: { stderr: Buffer.alloc(0), stdout: Buffer.from("provider-compatibility:PASS\n") },
    }));
    const result = await runProviderVerificationPhase("provider-compatibility", {
      context: { environment: Object.freeze({}), repositoryRoot: process.cwd() },
      identity: {
        candidate,
        generation_id: generationId,
        safe_snapshot_id: snapshot.safeSnapshotId,
        safe_snapshot_sha256: snapshot.safeSnapshotSha256,
      },
    }, {
      phaseClock: () => 0,
      runNodeCli,
    });

    expect(runNodeCli).toHaveBeenCalledWith(expect.anything(), "vitest", "vitest", [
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
    ], expect.objectContaining({ phase: "provider-compatibility", timeoutMs: 600_000 }));
    expect(result).toMatchObject({
      externalConnections: 0,
      output: Buffer.from("provider-compatibility:PASS\n"),
      paidOperations: 0,
    });
  });

  it("writes the exact digest-bound tree, audits it, and releases the claim", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-gate-"));
    roots.push(root);
    const observedPhases: string[] = [];
    let snapshots = 0;
    let tick = 0;
    const release = vi.fn(async () => undefined);
    const result = await runProviderVerificationGate({
      acquireClaim: async () => ({ release }),
      checkPreflight: checkPreflight(),
      evidenceRoot: root,
      executionContext: { repositoryRoot: root },
      generationId,
      now: () => new Date(Date.parse("2026-08-03T00:00:00.000Z") + tick++ * 1_000),
      runPhase: async (phase: string) => {
        observedPhases.push(phase);
        return phaseOutcome(phase);
      },
      snapshot: async () => {
        snapshots += 1;
        return snapshot;
      },
    });

    expect(observedPhases).toEqual(PROVIDER_VERIFICATION_GATE_PHASES);
    expect(snapshots).toBeGreaterThanOrEqual(2 * PROVIDER_VERIFICATION_GATE_PHASES.length + 3);
    expect(release).toHaveBeenCalledOnce();
    expect(result).toEqual({
      blockers: ["PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_MISSING"],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).resolves.toBe("pass");

    const localRoot = join(root, "test-results", "provider-verification", candidate, "local");
    const names = (await readdir(localRoot)).sort();
    expect(names).toHaveLength(69);
    expect(names).toContain("audit.json");
    expect(names).toContain("fixture-matrix-result.json");
    expect(names).toContain("repeat-summary.json");
    const audit = JSON.parse(await readFile(join(localRoot, "audit.json"), "utf8"));
    expect(audit).toMatchObject({
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
  });

  it("fails repeat closed on the first network or paid operation", async () => {
    for (const outcome of [
      { externalConnections: 1, paidOperations: 0 },
      { externalConnections: 0, paidOperations: 1 },
    ]) {
      let attempts = 0;
      await expect(runProviderVerificationRepeat({
        executionContext: { repositoryRoot: process.cwd() },
        runAttempt: async () => {
          attempts += 1;
          return {
            ...outcome,
            report: repeatReport(),
            safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
            tests: PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name: string) => ({
              name,
              status: "passed",
            })),
          };
        },
        snapshot: async () => snapshot,
      })).rejects.toThrow(/external|network|paid/iu);
      expect(attempts).toBe(1);
    }
  });

  it("runs exactly twenty successful repeats with 220 passed assertions", async () => {
    let calls = 0;
    const log = vi.fn();
    const report = repeatReport();
    const tests = PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name: string) => ({
      name,
      status: "passed",
    }));
    const attempts = await runProviderVerificationRepeat({
      executionContext: { repositoryRoot: process.cwd() },
      log,
      runAttempt: async () => {
        calls += 1;
        return {
          externalConnections: 0,
          paidOperations: 0,
          report,
          safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
          tests,
        };
      },
      snapshot: async () => snapshot,
    });

    expect(calls).toBe(PROVIDER_VERIFICATION_REPEAT_ATTEMPTS);
    expect(attempts).toHaveLength(PROVIDER_VERIFICATION_REPEAT_ATTEMPTS);
    expect(attempts.reduce(
      (total: number, attempt: { tests: readonly unknown[] }) =>
        total + attempt.tests.length,
      0,
    )).toBe(220);
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      assertions: 220,
      attempts: 20,
      external_connections: 0,
      paid_operations: 0,
      status: "PASS",
    }));
  });
});
