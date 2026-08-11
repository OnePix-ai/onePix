import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error Executable audit runtime intentionally has no declaration file.
import { PROVIDER_VERIFICATION_MAX_EVIDENCE_AGE_MS, assertFreshProviderVerificationEvidence, auditProviderVerification, parseProviderVerificationAuditArgs, runProviderVerificationAudit, validateProviderVerificationLocalEvidence, validateProviderVerificationTrustedEvidence } from "../../scripts/quality/provider-verification/audit.runtime.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_GATE_PHASES, PROVIDER_VERIFICATION_REPEAT_ATTEMPTS, createProviderVerificationAttemptRecord, createProviderVerificationAuditRecord, createProviderVerificationCoverageRecord, createProviderVerificationFixtureMatrixRecord, createProviderVerificationGateRecord, createProviderVerificationGenerationRecord, createProviderVerificationPhaseRecord, createProviderVerificationRepeatRecord } from "../../scripts/quality/provider-verification/local-evidence.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { canonicalJson, sha256 } from "../../scripts/quality/provider-core/evidence-schema.mjs";
// @ts-expect-error Executable repeat policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256, PROVIDER_VERIFICATION_REPEAT_SCENARIOS, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES } from "../../scripts/quality/provider-verification/repeat.mjs";
// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { PROVIDER_VERIFICATION_MEDIA_PHASES, createProviderVerificationMediaSubject } from "../../scripts/quality/provider-verification/media-evidence.mjs";

const candidate = "a".repeat(40);
const identity = Object.freeze({
  candidate,
  generationId: "provider-core-generation-22222222-2222-4222-8222-222222222222",
  safeSnapshotId: `provider-core_safe_snapshot_${"c".repeat(64)}`,
  safeSnapshotSha256: "c".repeat(64),
});
const requirements = Object.freeze(["async.poll.running", "transport.auth.401"]);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

function recordBytes(value: unknown) {
  return Buffer.from(`${canonicalJson(value)}\n`);
}

async function writeRecord(path: string, value: unknown) {
  const bytes = recordBytes(value);
  await writeFile(path, bytes);
  return bytes;
}

function timestamp(minute: number, second = 0) {
  return `2026-08-03T00:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
}

async function validEvidenceRoot() {
  const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-audit-"));
  roots.push(root);
  const localRoot = join(root, "test-results", "provider-verification", candidate, "local");
  await mkdir(localRoot, { recursive: true });

  const fixtureReport = Buffer.from('{"requirements":2,"success":true}\n');
  await writeFile(join(localRoot, "fixture-matrix-result.json"), fixtureReport);
  const matrix = createProviderVerificationFixtureMatrixRecord({
    ...identity,
    completedAt: timestamp(4, 1),
    externalConnections: 0,
    paidOperations: 0,
    reportPath: "fixture-matrix-result.json",
    reportSha256: sha256(fixtureReport),
    requirements,
  });
  await writeRecord(join(localRoot, "fixture-matrix.json"), matrix);

  const coverage = createProviderVerificationCoverageRecord({
    ...identity,
    branches: 80,
    completedAt: timestamp(5, 1),
    externalConnections: 0,
    functions: 90,
    lines: 85,
    paidOperations: 0,
    statements: 90,
  });
  await writeRecord(join(localRoot, "coverage.json"), coverage);

  const repeatAttempts = [];
  for (let index = 0; index < PROVIDER_VERIFICATION_REPEAT_ATTEMPTS; index += 1) {
    const attempt = index + 1;
    const tests = PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.map((name: string) => ({ name, status: "passed" }));
    const report = Buffer.from(`${JSON.stringify({ success: true, tests })}\n`);
    const attemptRecord = createProviderVerificationAttemptRecord({
      ...identity,
      attempt,
      externalConnections: 0,
      outputSha256: sha256(report),
      paidOperations: 0,
      safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
      tests,
    });
    const number = String(attempt).padStart(2, "0");
    await writeFile(join(localRoot, `attempt-${number}-result.json`), report);
    await writeRecord(join(localRoot, `attempt-${number}.json`), attemptRecord);
    repeatAttempts.push({
      attempt,
      external_connections: 0,
      paid_operations: 0,
      safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
      status: "PASS",
    });
  }
  const repeat = createProviderVerificationRepeatRecord({
    ...identity,
    attempts: repeatAttempts,
    completedAt: timestamp(6, 1),
    externalConnections: 0,
    paidOperations: 0,
  });
  await writeRecord(join(localRoot, "repeat-summary.json"), repeat);

  const phaseReferences = [];
  for (let index = 0; index < PROVIDER_VERIFICATION_GATE_PHASES.length; index += 1) {
    const phaseNumber = index + 1;
    const number = String(phaseNumber).padStart(2, "0");
    const output = Buffer.from(`${PROVIDER_VERIFICATION_GATE_PHASES[index]}:PASS\n`);
    await writeFile(join(localRoot, `phase-${number}.log`), output);
    const details = PROVIDER_VERIFICATION_GATE_PHASES[index] === "fixture-matrix"
      ? {
          report_path: matrix.report_path,
          report_sha256: matrix.report_sha256,
          requirement_count: matrix.requirements.length,
        }
      : PROVIDER_VERIFICATION_GATE_PHASES[index] === "coverage"
        ? {
            branches: coverage.branches,
            functions: coverage.functions,
            lines: coverage.lines,
            statements: coverage.statements,
          }
        : PROVIDER_VERIFICATION_GATE_PHASES[index] === "repeat"
          ? {
              attempts: PROVIDER_VERIFICATION_REPEAT_ATTEMPTS,
              paid_operations: 0,
              safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
              scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
            }
          : {};
    const phase = createProviderVerificationPhaseRecord({
      ...identity,
      completedAt: timestamp(phaseNumber, 1),
      details,
      externalConnections: 0,
      index: phaseNumber,
      outputSha256: sha256(output),
      paidOperations: 0,
      startedAt: timestamp(phaseNumber),
    });
    const phaseBytes = await writeRecord(join(localRoot, `phase-${number}.json`), phase);
    phaseReferences.push({ path: `phase-${number}.json`, sha256: sha256(phaseBytes) });
  }

  const gate = createProviderVerificationGateRecord({
    ...identity,
    completedAt: timestamp(11, 1),
    phases: phaseReferences,
    startedAt: timestamp(1),
  });
  const gateBytes = await writeRecord(join(localRoot, "gate.json"), gate);
  const audit = createProviderVerificationAuditRecord({
    ...identity,
    completedAt: timestamp(12),
    gateSha256: sha256(gateBytes),
  });
  await writeRecord(join(localRoot, "audit.json"), audit);
  const generation = createProviderVerificationGenerationRecord({
    ...identity,
    status: "audited",
    updatedAt: timestamp(12),
  });
  await writeRecord(join(localRoot, "generation.json"), generation);
  return { localRoot, root };
}

function mediaPhases(statuses: readonly string[]) {
  return PROVIDER_VERIFICATION_MEDIA_PHASES.map((name: string, index: number) => ({
    elapsed_ms: statuses[index] === "NOT_RUN" ? 0 : index + 1,
    name,
    status: statuses[index],
  }));
}

function passedMediaSubject(overrides: Record<string, unknown> = {}) {
  return createProviderVerificationMediaSubject({
    candidate,
    completedAt: "2026-08-03T00:14:02.000Z",
    externalConnections: 5,
    output: {
      bytes: 2_183,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      duration_ms: 1_000,
      height: 720,
      mime_type: "video/mp4",
      sha256: "b".repeat(64),
      video_codec: "h264",
      width: 1_280,
    },
    paidOperations: 1,
    phases: mediaPhases(Array(7).fill("PASSED")),
    safeReason: null,
    startedAt: "2026-08-03T00:14:00.000Z",
    terminalStatus: "PASSED",
    ...overrides,
  });
}

function trustedWrapper(lane: "local-gate" | "media-rc", subjectSha256: string) {
  return {
    candidate,
    created_at: "2026-08-03T00:15:00.000Z",
    invocation_id: "https://github.com/OnePix-ai/onePix/actions/runs/123/attempts/1",
    job: lane === "local-gate" ? "provider-verification-local" : "provider-verification-media-rc",
    lane,
    producer_result: "success",
    repository: "OnePix-ai/onePix",
    run_attempt: "1",
    run_id: "123",
    schema_version: 1,
    source_digest: candidate,
    status: "PASS",
    subject_path: lane === "local-gate"
      ? "provider-verification-local-gate.json"
      : "provider-verification-media-subject.json",
    subject_sha256: subjectSha256,
    trust_scope: "github-actions-attested-v1",
    workflow_ref: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
    workflow_sha: candidate,
  };
}

async function validTrustedRoot() {
  const local = await validEvidenceRoot();
  const trustedRoot = join(local.root, "test-results", "provider-verification", "trusted");
  await mkdir(trustedRoot, { recursive: true });
  const localSubject = await readFile(join(local.localRoot, "audit.json"));
  const mediaSubject = recordBytes(passedMediaSubject());
  await writeFile(join(trustedRoot, "provider-verification-local-gate.json"), localSubject);
  await writeFile(join(trustedRoot, "provider-verification-media-subject.json"), mediaSubject);
  await writeRecord(
    join(trustedRoot, "local-gate.json"),
    trustedWrapper("local-gate", sha256(localSubject)),
  );
  await writeRecord(
    join(trustedRoot, "media-rc.json"),
    trustedWrapper("media-rc", sha256(mediaSubject)),
  );
  return { ...local, trustedRoot };
}

function trustedOptions(
  root: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    candidate,
    now: new Date("2026-08-03T01:00:00.000Z"),
    producerResults: {
      contract: "success",
      localGate: "success",
      mediaRc: "success",
      package: "success",
    },
    repository: "OnePix-ai/onePix",
    runAttempt: "1",
    runId: "123",
    trustedRoot: root,
    validateProviderCoreTrustedEvidence: vi.fn(async () => "pass"),
    verifyAttestation: vi.fn(async () => true),
    workflowRef: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
    workflowSha: candidate,
    ...overrides,
  };
}

async function replaceMediaSubject(root: string, mediaSubject: unknown) {
  const trustedRoot = join(root, "test-results", "provider-verification", "trusted");
  const bytes = recordBytes(mediaSubject);
  await writeFile(join(trustedRoot, "provider-verification-media-subject.json"), bytes);
  await writeRecord(
    join(trustedRoot, "media-rc.json"),
    trustedWrapper("media-rc", sha256(bytes)),
  );
}

async function rewritePhaseAndChain(
  localRoot: string,
  index: number,
  mutate: (phase: Record<string, unknown>) => Record<string, unknown>,
) {
  const number = String(index).padStart(2, "0");
  const phasePath = join(localRoot, `phase-${number}.json`);
  const phase = JSON.parse(await readFile(phasePath, "utf8"));
  const phaseBytes = await writeRecord(phasePath, mutate(phase));
  const gatePath = join(localRoot, "gate.json");
  const gate = JSON.parse(await readFile(gatePath, "utf8"));
  gate.phases[index - 1].sha256 = sha256(phaseBytes);
  const gateBytes = await writeRecord(gatePath, gate);
  const auditPath = join(localRoot, "audit.json");
  const audit = JSON.parse(await readFile(auditPath, "utf8"));
  audit.gate_sha256 = sha256(gateBytes);
  await writeRecord(auditPath, audit);
}

describe("ProviderVerification local evidence audit", () => {
  it("validates the exact complete audit-to-output digest chain", async () => {
    const { root } = await validEvidenceRoot();
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).resolves.toBe("pass");
  });

  it("returns missing only for an absent root and rejects a partial tree", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-missing-"));
    roots.push(root);
    await expect(validateProviderVerificationLocalEvidence({ candidate, evidenceRoot: root }))
      .resolves.toBe("missing");

    const valid = await validEvidenceRoot();
    await unlink(join(valid.localRoot, "phase-11.log"));
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: valid.root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).rejects.toThrow(/missing|unexpected/iu);
  });

  it("rejects extra files, symlinks, and hard-link aliases", async () => {
    const extra = await validEvidenceRoot();
    await writeFile(join(extra.localRoot, "unexpected.json"), "{}\n");
    await expect(validateProviderVerificationLocalEvidence({ candidate, evidenceRoot: extra.root }))
      .rejects.toThrow(/unexpected/iu);

    const symbolic = await validEvidenceRoot();
    await symlink(join(symbolic.localRoot, "gate.json"), join(symbolic.localRoot, "linked.json"));
    await expect(validateProviderVerificationLocalEvidence({ candidate, evidenceRoot: symbolic.root }))
      .rejects.toThrow(/symbolic|symlink/iu);

    const hard = await validEvidenceRoot();
    await link(join(hard.localRoot, "gate.json"), join(hard.root, "gate-alias.json"));
    await expect(validateProviderVerificationLocalEvidence({ candidate, evidenceRoot: hard.root }))
      .rejects.toThrow(/hard.?link/iu);
  });

  it("rejects wrong output hashes and reordered phase time", async () => {
    const wrongHash = await validEvidenceRoot();
    await writeFile(join(wrongHash.localRoot, "phase-10.log"), "tampered\n");
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: wrongHash.root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).rejects.toThrow(/hash/iu);

    const reordered = await validEvidenceRoot();
    await rewritePhaseAndChain(reordered.localRoot, 2, (phase) => ({
      ...phase,
      completed_at: timestamp(1, 30),
      started_at: timestamp(1),
    }));
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: reordered.root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).rejects.toThrow(/order|time/iu);
  });

  it("rejects stale, future, wrong-identity, and wrong-gate audit evidence", async () => {
    const stale = await validEvidenceRoot();
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: stale.root,
      now: new Date(Date.parse(timestamp(12)) + PROVIDER_VERIFICATION_MAX_EVIDENCE_AGE_MS + 1),
    })).rejects.toThrow(/expired/iu);

    const future = await validEvidenceRoot();
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: future.root,
      now: new Date("2026-08-03T00:11:59.999Z"),
    })).rejects.toThrow(/expired|future/iu);

    const identityMismatch = await validEvidenceRoot();
    const coveragePath = join(identityMismatch.localRoot, "coverage.json");
    const coverage = JSON.parse(await readFile(coveragePath, "utf8"));
    coverage.safe_snapshot_sha256 = "e".repeat(64);
    await writeRecord(coveragePath, coverage);
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: identityMismatch.root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).rejects.toThrow(/identity|binding/iu);

    const wrongGate = await validEvidenceRoot();
    const auditPath = join(wrongGate.localRoot, "audit.json");
    const audit = JSON.parse(await readFile(auditPath, "utf8"));
    audit.gate_sha256 = "f".repeat(64);
    await writeRecord(auditPath, audit);
    await expect(validateProviderVerificationLocalEvidence({
      candidate,
      evidenceRoot: wrongGate.root,
      now: new Date("2026-08-03T01:00:00.000Z"),
    })).rejects.toThrow(/audit|gate|hash/iu);
  });

  it("keeps local and trusted completion dimensions honest", () => {
    expect(auditProviderVerification({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: candidate,
      trusted: "missing",
    })).toEqual({
      blockers: ["PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_MISSING"],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
    });
    expect(auditProviderVerification({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: candidate,
      trusted: "pass",
    })).toEqual({
      blockers: [],
      local_status: "LOCAL_PASS",
      trusted_evidence_status: "TRUSTED_EVIDENCE_PASS",
    });
    expect(auditProviderVerification({
      candidate,
      candidateClean: false,
      evidence: "pass",
      evidenceCandidate: candidate,
      trusted: "pass",
    })).toMatchObject({ local_status: "LOCAL_FAILED" });
    expect(auditProviderVerification({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: candidate,
      trusted: "expired",
    }).blockers).toContain("PROVIDER_VERIFICATION_TRUSTED_EVIDENCE_EXPIRED");
    expect(auditProviderVerification({
      candidate,
      candidateClean: true,
      evidence: "pass",
      evidenceCandidate: candidate,
      trusted: "attestation-invalid",
    }).blockers).toContain("PROVIDER_VERIFICATION_TRUSTED_ATTESTATION_INVALID");
  });

  it("rejects stale timestamps and ambiguous CLI arguments", () => {
    expect(() => assertFreshProviderVerificationEvidence(
      "2026-08-03T00:00:00.000Z",
      new Date("2026-08-04T00:00:00.001Z"),
    )).toThrow(/expired/iu);
    expect(parseProviderVerificationAuditArgs([])).toEqual({ requireTrusted: false });
    expect(parseProviderVerificationAuditArgs([
      "--evidence", "/tmp/local",
      "--require-trusted",
      "--trusted", "/tmp/evidence",
    ])).toEqual({
      evidenceRoot: "/tmp/local",
      requireTrusted: true,
      trustedRoot: "/tmp/evidence",
    });
    for (const args of [
      ["--require-trusted", "--require-trusted"],
      ["--trusted"],
      ["--trusted", "a", "--trusted", "b"],
      ["--evidence", "a", "--evidence", "b"],
      ["--unknown"],
    ]) expect(() => parseProviderVerificationAuditArgs(args)).toThrow(/arguments/iu);
  });

  it("validates the complete PROVIDER_CORE and ProviderVerification trusted evidence set", async () => {
    const evidence = await validTrustedRoot();
    const options = trustedOptions(evidence.root);

    await expect(validateProviderVerificationTrustedEvidence(options)).resolves.toBe("pass");
    expect(options.validateProviderCoreTrustedEvidence).toHaveBeenCalledWith(expect.objectContaining({
      candidate,
      producerResults: { contract: "success", package: "success" },
      trustedRoot: evidence.root,
    }));
    expect(options.verifyAttestation).toHaveBeenCalledTimes(4);
  });

  it("audits downloaded trusted evidence through the public runtime path", async () => {
    const evidence = await validTrustedRoot();
    const validateProviderCore = vi.fn(async () => "pass");
    const verifyAttestation = vi.fn(async () => true);
    const previousExitCode = process.exitCode;
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(runProviderVerificationAudit({
        executionContext: Object.freeze({
          environment: Object.freeze({}),
          gitEnvironment: Object.freeze({ LANG: "C", LC_ALL: "C" }),
          gitExecutable: "/captured/git",
          repositoryRoot: evidence.root,
        }),
        git: async (args: readonly string[]) => {
          if (args[0] === "rev-parse") return candidate;
          if (args[0] === "status") return "";
          return "100644 1111111111111111111111111111111111111111 0\tpackage.json\0";
        },
        now: new Date("2026-08-03T01:00:00.000Z"),
        producerResults: {
          contract: "success",
          localGate: "success",
          mediaRc: "success",
          package: "success",
        },
        repository: "OnePix-ai/onePix",
        requireTrusted: true,
        runAttempt: "1",
        runId: "123",
        trustedRoot: evidence.root,
        validateProviderCoreTrustedEvidence: validateProviderCore,
        verifyAttestation,
        workflowRef: "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/codex/m2-deterministic-core",
        workflowSha: candidate,
      })).resolves.toEqual({
        blockers: [],
        local_status: "LOCAL_PASS",
        trusted_evidence_status: "TRUSTED_EVIDENCE_PASS",
      });
    } finally {
      process.exitCode = previousExitCode;
      consoleSpy.mockRestore();
    }
    expect(validateProviderCore).toHaveBeenCalledOnce();
    expect(verifyAttestation).toHaveBeenCalledTimes(4);
  });

  it("rejects unknown trusted files and wrong wrapper provenance", async () => {
    const extra = await validTrustedRoot();
    await writeFile(join(extra.trustedRoot, "unexpected.json"), "{}\n");
    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(extra.root)))
      .resolves.toBe("invalid");

    for (const mutation of [
      { job: "package" },
      { run_id: "999" },
      { workflow_sha: "b".repeat(40) },
      { workflow_ref: "OnePix-ai/onePix/.github/workflows/other.yml@main" },
      { trust_scope: "local-controlled-checkout-v1" },
    ]) {
      const evidence = await validTrustedRoot();
      const path = join(evidence.trustedRoot, "media-rc.json");
      const wrapper = JSON.parse(await readFile(path, "utf8"));
      await writeRecord(path, { ...wrapper, ...mutation });
      await expect(validateProviderVerificationTrustedEvidence(trustedOptions(evidence.root)))
        .resolves.toBe("invalid");
    }
  });

  it.each([
    ["SKIPPED", "skipped"],
    ["BUDGET_BLOCKED", "budget-blocked"],
    ["FAILED", "invalid"],
  ] as const)("maps media %s to trusted status %s", async (terminal, expected) => {
    const evidence = await validTrustedRoot();
    const media = terminal === "SKIPPED" || terminal === "BUDGET_BLOCKED"
      ? createProviderVerificationMediaSubject({
          candidate,
          completedAt: "2026-08-03T00:14:00.001Z",
          externalConnections: 0,
          output: null,
          paidOperations: 0,
          phases: mediaPhases([
            "PASSED", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN",
          ]),
          safeReason: terminal === "SKIPPED"
            ? "credential-unavailable"
            : "budget-not-approved",
          startedAt: "2026-08-03T00:14:00.000Z",
          terminalStatus: terminal,
        })
      : createProviderVerificationMediaSubject({
          candidate,
          completedAt: "2026-08-03T00:14:00.002Z",
          externalConnections: 1,
          output: null,
          paidOperations: 0,
          phases: mediaPhases([
            "PASSED", "FAILED", "NOT_RUN", "NOT_RUN", "NOT_RUN", "NOT_RUN", "PASSED",
          ]),
          safeReason: "phase-failed",
          startedAt: "2026-08-03T00:14:00.000Z",
          terminalStatus: terminal,
        });
    await replaceMediaSubject(evidence.root, media);

    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(evidence.root)))
      .resolves.toBe(expected);
  });

  it("distinguishes expired and unattested trusted evidence", async () => {
    const expired = await validTrustedRoot();
    await replaceMediaSubject(expired.root, passedMediaSubject({
      completedAt: "2026-08-01T00:00:02.000Z",
      startedAt: "2026-08-01T00:00:00.000Z",
    }));
    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(expired.root)))
      .resolves.toBe("expired");

    const unattested = await validTrustedRoot();
    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(unattested.root, {
      verifyAttestation: vi.fn(async () => false),
    }))).resolves.toBe("attestation-invalid");
  });

  it("rejects a wrapper created before its subject completed", async () => {
    const evidence = await validTrustedRoot();
    const path = join(evidence.trustedRoot, "media-rc.json");
    const wrapper = JSON.parse(await readFile(path, "utf8"));
    await writeRecord(path, {
      ...wrapper,
      created_at: "2026-08-03T00:14:01.000Z",
    });

    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(evidence.root)))
      .resolves.toBe("invalid");
  });

  it.each([
    ["missing", "missing"],
    ["invalid", "invalid"],
    ["attestation-invalid", "attestation-invalid"],
  ] as const)("propagates PROVIDER_CORE trusted status %s", async (providerCoreStatus, expected) => {
    const evidence = await validTrustedRoot();
    await expect(validateProviderVerificationTrustedEvidence(trustedOptions(evidence.root, {
      validateProviderCoreTrustedEvidence: vi.fn(async () => providerCoreStatus),
    }))).resolves.toBe(expected);
  });
});
