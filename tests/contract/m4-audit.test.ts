import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";
import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { audit, createTrustedLaneRecord, loadTrustedM4Evidence, M4_TRUSTED_LANES, validateM3TrustedEvidence, verifyGitHubRunData } from "../../scripts/m4-audit.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import * as m4AuditModule from "../../scripts/m4-audit.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import { M3_AUDIT_GATES } from "../../scripts/m3-audit.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const candidate = "a".repeat(40);
const sourceSha = "b".repeat(40);
const workflowSha = "c".repeat(40);
const sourceRef = "refs/pull/2/merge";
const workflowRevisionRef = "refs/heads/main";
const startedAt = "2026-07-28T01:00:00.000Z";
const completedAt = "2026-07-28T01:10:00.000Z";
const now = new Date("2026-07-28T02:00:00.000Z");
const workflowPath = ".github/workflows/desktop-build.yml";
const roots: string[] = [];
const m4LaneCases = (M4_TRUSTED_LANES as readonly string[]).map(
  (lane) => [lane] as const,
);

const laneJobNames: Readonly<Record<string, string>> = {
  "m4-contract": "M4 contract",
  "m4-package-smoke-darwin-arm64": "M4 package smoke (macOS arm64)",
  "m4-package-smoke-darwin-x64": "M4 package smoke (macOS x64)",
  "m4-package-smoke-win32-x64": "M4 package smoke (Windows x64)",
  "m4-quick-create-darwin-arm64": "M4 Quick Create (macOS arm64)",
  "m4-quick-create-darwin-x64": "M4 Quick Create (macOS x64)",
  "m4-quick-create-win32-x64": "M4 Quick Create (Windows x64)",
  "m4-repeat": "M4 repeat",
};

const laneChecks: Readonly<Record<string, readonly string[]>> = {
  "m4-contract": [
    "Check",
    "M2",
    "M2 coverage",
    "M3",
    "M3 visual",
    "M4",
    "M4 coverage",
    "M4 canonical",
  ],
  "m4-repeat": ["M4 repeat"],
  "m4-quick-create-darwin-arm64": ["M4 Quick Create"],
  "m4-quick-create-darwin-x64": ["M4 Quick Create"],
  "m4-quick-create-win32-x64": ["M4 Quick Create"],
  "m4-package-smoke-darwin-arm64": ["Package", "M4 package smoke"],
  "m4-package-smoke-darwin-x64": ["Package", "M4 package smoke"],
  "m4-package-smoke-win32-x64": ["Package", "M4 package smoke"],
};

interface TrustedPayload {
  candidate: string;
  checks: readonly string[];
  completedAt: string;
  evidence: readonly { path: string; sha256: string }[];
  lane: string;
  provenance: Readonly<Record<string, unknown>>;
  repeat: null | {
    attempts: readonly {
      attempt: number;
      candidate: string;
      runId: string;
      status: string;
    }[];
    candidate: string;
    status: string;
  };
  schemaVersion: number;
  startedAt: string;
  status: string;
}

interface TrustedRecord {
  payload: TrustedPayload;
  payloadSha256: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function evidencePath(lane: string): string {
  const prefix = `test-results/m4/${candidate}`;
  if (lane === "m4-contract") return `${prefix}/local/canonical.json`;
  if (lane === "m4-repeat") return `${prefix}/local/repeat-summary.json`;
  return `${prefix}/ci/${lane}.json`;
}

function evidenceEntry(lane: string, contents = "valid-summary\n") {
  return {
    path: evidencePath(lane),
    sha256: sha256(contents),
  };
}

function m3JobName(id: string): string {
  if (id === "visual-windows") return "Windows visual comparison";
  if (id === "package-darwin-arm64") return "macOS arm64";
  if (id === "package-win32-x64") return "Windows x64";
  return "macOS x64";
}

function m3Record(
  gate: any,
  overrides: Readonly<Record<string, unknown>> = {},
) {
  const visual = gate.id === "visual-windows";
  const workflow = "desktop-build.yml";
  const outputText = `verified:${gate.id}\n`;
  return {
    candidate,
    command: gate.command,
    completedAt,
    exitCode: 0,
    id: gate.id,
    outputSha256: sha256(outputText),
    outputText,
    provenance: {
      eventName: "pull_request",
      job: visual ? "m3-visual-windows" : "package",
      jobName: m3JobName(gate.id),
      kind: "github-actions-oidc",
      repository: "OnePix-ai/onePix",
      runAttempt: "1",
      runId: "424242",
      runnerEnvironment: "github-hosted",
      sourceRef,
      sourceSha,
      workflowRef:
        `OnePix-ai/onePix/.github/workflows/${workflow}@${workflowRevisionRef}`,
      workflowSha,
    },
    schemaVersion: 1,
    startedAt,
    target: gate.target,
    ...overrides,
  };
}

async function m3EvidenceFiles(
  root: string,
  overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
) {
  const files = [];
  for (const gate of M3_AUDIT_GATES) {
    const path = join(root, "m3", `${gate.id}.json`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `${JSON.stringify(m3Record(gate, overrides[gate.id]))}\n`,
      "utf8",
    );
    files.push({ path, relativePath: `m3/${gate.id}.json` });
  }
  return files;
}

function repeatSummary(): NonNullable<TrustedPayload["repeat"]> {
  return {
    attempts: Array.from({ length: 20 }, (_, index) => ({
      attempt: index + 1,
      candidate,
      runId: `repeat-${String(index + 1).padStart(2, "0")}`,
      status: "PASS",
    })),
    candidate,
    status: "PASS",
  };
}

function trustedRecord(
  lane: string,
  overrides: Partial<TrustedPayload> = {},
): TrustedRecord {
  const payload: TrustedPayload = {
    candidate,
    checks: laneChecks[lane]!,
    completedAt,
    evidence: [evidenceEntry(lane)],
    lane,
    provenance: {
      eventName: "pull_request",
      job: lane.startsWith("m4-package-smoke")
        ? "m4-package-smoke"
        : lane.startsWith("m4-quick-create")
          ? "m4-quick-create"
          : lane,
      jobName: laneJobNames[lane],
      kind: "github-actions-oidc",
      repository: "OnePix-ai/onePix",
      runAttempt: "1",
      runId: "424242",
      runnerEnvironment: "github-hosted",
      sourceRef,
      sourceSha,
      workflowRef:
        `OnePix-ai/onePix/.github/workflows/desktop-build.yml@${workflowRevisionRef}`,
      workflowSha,
    },
    repeat: lane === "m4-repeat" ? repeatSummary() : null,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
    ...overrides,
  };
  return {
    payload,
    payloadSha256: sha256(JSON.stringify(payload)),
  };
}

async function writeRepeatEvidence(root: string) {
  const commandIds = [
    "python-characterization",
    "python-ruff",
    "m4-tests",
    "m4-coverage",
    "real-media",
    "quick-create-e2e",
  ];
  const files: Array<{ path: string; relativePath: string }> = [];
  const attempts = [];
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const runId = `repeat-${String(attempt).padStart(2, "0")}`;
    const commands = [];
    const evidence = [];
    const evidenceHashes = [];
    for (const [index, id] of commandIds.entries()) {
      const contents = `attempt ${attempt} command ${index + 1}\n`;
      const digest = sha256(contents);
      const relativePath =
        `test-results/m4/${candidate}/local/runs/${runId}/` +
        `command-${String(index + 1).padStart(2, "0")}.log`;
      const path = join(root, relativePath);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents, "utf8");
      files.push({ path, relativePath });
      commands.push({
        completedAt,
        exitCode: 0,
        id,
        ...(index >= 2
          ? { externalIoAttempts: 0, networkDenialReadyProcesses: 1 }
          : {}),
        outputSha256: digest,
        startedAt,
      });
      evidence.push({ path: relativePath, sha256: digest });
      evidenceHashes.push(digest);
    }
    const attemptRecord = {
      architecture: "x64",
      candidate,
      commands,
      completedAt,
      dirtyDevelopmentOverride: false,
      evidence,
      fixtureCatalogSha256: "d".repeat(64),
      goldenIndexSha256: "e".repeat(64),
      lane: "local",
      nodeVersion: "v24.0.0",
      packaged: false,
      platform: "darwin",
      pnpmVersion: "11.7.0",
      python: {
        commit: "848b054e4fae40dabc62ec58e960b573e83793ac",
        implementation: "python-0.3.0",
        snapshot: "fixture",
        sourceTreeSha256: "f".repeat(64),
        verifiedFiles: 1,
      },
      repeatAttempt: attempt,
      runId,
      schemaVersion: 1,
      startedAt,
      status: "PASS",
      trusted: false,
    };
    const attemptContents = JSON.stringify(attemptRecord);
    const attemptRelativePath =
      `test-results/m4/${candidate}/local/attempt-${String(attempt).padStart(2, "0")}.json`;
    const attemptPath = join(root, attemptRelativePath);
    await mkdir(dirname(attemptPath), { recursive: true });
    await writeFile(attemptPath, attemptContents, "utf8");
    files.push({ path: attemptPath, relativePath: attemptRelativePath });
    attempts.push({
      attempt,
      candidate,
      evidenceHashes,
      evidenceSha256: sha256(attemptContents),
      runId,
      status: "PASS",
    });
  }
  const summary = {
    attempts,
    candidate,
    completedAt,
    lane: "local",
    packaged: false,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
    trusted: false,
  };
  const summaryContents = JSON.stringify(summary);
  const relativePath = evidencePath("m4-repeat");
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, summaryContents, "utf8");
  files.push({ path, relativePath });
  return { files, summary, summaryContents };
}

function attestationCertificate(): Record<string, unknown> {
  const buildSignerURI =
    "https://github.com/OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main";
  return {
    buildSignerDigest: "c".repeat(40),
    buildSignerURI,
    buildTrigger: "pull_request",
    githubWorkflowRef: "refs/pull/2/merge",
    githubWorkflowName: "Desktop package evidence",
    githubWorkflowRepository: "OnePix-ai/onePix",
    githubWorkflowSHA: "b".repeat(40),
    githubWorkflowTrigger: "pull_request",
    issuer: "https://token.actions.githubusercontent.com",
    runInvocationURI:
      "https://github.com/OnePix-ai/onePix/actions/runs/424242/attempts/1",
    runnerEnvironment: "github-hosted",
    sourceRepositoryDigest: "b".repeat(40),
    sourceRepositoryRef: "refs/pull/2/merge",
    sourceRepositoryURI: "https://github.com/OnePix-ai/onePix",
    subjectAlternativeName: buildSignerURI,
  };
}

function attestationJson(
  certificates: readonly unknown[],
): string {
  return JSON.stringify(
    certificates.map((certificate) => ({
      attestation: {
        statement: {
          predicate: {
            buildDefinition: {
              externalParameters: {
                workflowRef: "attacker-controlled",
              },
            },
          },
        },
      },
      verificationResult: {
        signature: { certificate },
        statement: {
          predicate: {
            runId: "attacker-controlled",
          },
        },
        verifiedTimestamps: [],
      },
    })),
  );
}

function attested(
  record: TrustedRecord,
  overrides: Readonly<Record<string, boolean>> = {},
) {
  return {
    attestationVerified: true,
    evidenceVerified: true,
    record,
    runVerified: true,
    ...overrides,
  };
}

function allM4LanesPass() {
  return M4_TRUSTED_LANES.map((lane: string) => attested(trustedRecord(lane)));
}

function runAudit(
  m4Trusted: ReturnType<typeof allM4LanesPass>,
  m3Trusted: "missing" | "pass" = "pass",
) {
  return audit({
    candidate,
    local: "pass",
    m3Trusted,
    m4Trusted,
    now,
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("M4 provenance audit", () => {
  it("creates a digest-bound record from the fixed lane definition", () => {
    const reference = trustedRecord("m4-contract");
    const record = createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [evidenceEntry("m4-contract")],
      lane: "m4-contract",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    });

    expect(record.payload.checks).toEqual(laneChecks["m4-contract"]);
    expect(record.payload.repeat).toBeNull();
    expect(record.payloadSha256).toBe(sha256(JSON.stringify(record.payload)));
    expect(() => createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [evidenceEntry("m4-contract")],
      lane: "forged-lane",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    })).toThrow(/lane/iu);
    expect(() => createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [],
      lane: "m4-contract",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    })).toThrow(/evidence/iu);
  });

  it("keeps completion blocked when same-candidate M3 trusted evidence is missing", () => {
    expect(audit({
      m3Trusted: "missing",
      m4Trusted: allM4LanesPass(),
      now,
    })).toMatchObject({
      complete: false,
      blockers: ["M3_TRUSTED_EVIDENCE_MISSING"],
    });
  });

  it("accepts one fresh attested PASS record for every fixed lane", () => {
    expect(runAudit(allM4LanesPass())).toEqual({
      candidate,
      complete: true,
      local: "pass",
      trusted: "pass",
      blockers: [],
    });
  });

  it.each(m4LaneCases)(
    "rejects %s when its required evidence path is missing",
    (lane: string) => {
      const invalid = trustedRecord(lane, { evidence: [] });
      const lanes = allM4LanesPass().map((value: any) =>
        value.record.payload.lane === lane ? attested(invalid) : value
      );
      expect(runAudit(lanes).blockers).toContain(
        "M4_TRUSTED_EVIDENCE_INVALID",
      );
    },
  );

  it("rejects extra, duplicate, and wrong lane evidence paths", () => {
    for (const evidence of [
      [
        evidenceEntry("m4-contract"),
        {
          path: `test-results/m4/${candidate}/local/extra.json`,
          sha256: "f".repeat(64),
        },
      ],
      [
        evidenceEntry("m4-contract"),
        evidenceEntry("m4-contract"),
      ],
      [evidenceEntry("m4-repeat")],
    ]) {
      const invalid = trustedRecord("m4-contract", { evidence });
      expect(runAudit([
        attested(invalid),
        ...allM4LanesPass().slice(1),
      ]).blockers).toContain("M4_TRUSTED_EVIDENCE_INVALID");
    }
  });

  it.each(m4LaneCases)(
    "rejects a hash-valid but semantically invalid %s downloaded summary",
    async (lane: string) => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-m4-trusted-")),
      );
      roots.push(root);
      const summaryContents = "{}\n";
      const summaryPath = join(root, evidencePath(lane));
      const record = trustedRecord(lane, {
        evidence: [evidenceEntry(lane, summaryContents)],
      });
      const recordPath = join(root, `m4-trusted-${lane}.json`);
      await mkdir(dirname(summaryPath), { recursive: true });
      await writeFile(summaryPath, summaryContents, "utf8");
      await writeFile(recordPath, `${JSON.stringify(record)}\n`, "utf8");

      const [loaded] = await loadTrustedM4Evidence({
        files: [
          {
            path: recordPath,
            relativePath: `m4-trusted-${lane}.json`,
          },
          {
            path: summaryPath,
            relativePath: evidencePath(lane),
          },
        ],
        verifyAttestation: async () => true,
        verifyRun: async () => true,
      });

      expect(loaded).toMatchObject({ evidenceVerified: false });
    },
  );

  it("rejects missing and duplicate trusted lanes", () => {
    expect(runAudit(allM4LanesPass().slice(1)).blockers).toContain(
      "M4_TRUSTED_EVIDENCE_MISSING",
    );
    expect(runAudit([
      ...allM4LanesPass(),
      attested(trustedRecord("m4-contract")),
    ]).blockers).toContain("M4_TRUSTED_LANE_DUPLICATE");
  });

  it("rejects wrong-candidate and local-as-trusted evidence", () => {
    const wrongCandidateSha = "b".repeat(40);
    const wrongCandidate = trustedRecord("m4-contract", {
      candidate: wrongCandidateSha,
      evidence: [{
        path:
          `test-results/m4/${wrongCandidateSha}/local/canonical.json`,
        sha256: "f".repeat(64),
      }],
      provenance: trustedRecord("m4-contract").payload.provenance,
    });
    expect(runAudit([
      attested(wrongCandidate),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_CANDIDATE_MISMATCH");

    const local = trustedRecord("m4-contract", {
      provenance: {
        kind: "local",
        repository: "OnePix-ai/onePix",
      },
    });
    expect(runAudit([
      attested(local),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_PROVENANCE_INVALID");
  });

  it("rejects failed lanes and never maps capacity failures to PASS", () => {
    for (const status of ["FAIL", "CANCELLED", "CAPACITY_BLOCKED"]) {
      const failed = trustedRecord("m4-contract", { status });
      expect(runAudit([
        attested(failed),
        ...allM4LanesPass().slice(1),
      ]).blockers).toContain("M4_TRUSTED_LANE_FAILED");
    }
  });

  it.each(["FAIL", "CANCELLED", "CAPACITY_BLOCKED"])(
    "records %s without command evidence and audits the explicit lane failure",
    async (status) => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-m4-non-pass-")),
      );
      roots.push(root);
      const reference = trustedRecord("m4-repeat");
      const record = createTrustedLaneRecord({
        candidate,
        completedAt,
        evidence: [],
        lane: "m4-repeat",
        provenance: reference.payload.provenance,
        repeat: null,
        startedAt,
        status,
      });
      const recordPath = join(root, "m4-trusted-m4-repeat.json");
      await writeFile(recordPath, JSON.stringify(record), "utf8");
      const [loaded] = await loadTrustedM4Evidence({
        files: [{ path: recordPath, relativePath: "m4-trusted-m4-repeat.json" }],
        verifyAttestation: async () => true,
        verifyRun: async () => true,
      });
      const lanes = allM4LanesPass().map((value: any) =>
        value.record.payload.lane === "m4-repeat" ? loaded : value
      );

      expect(record.payload).toMatchObject({ evidence: [], repeat: null, status });
      expect(runAudit(lanes).blockers).toContain("M4_TRUSTED_LANE_FAILED");
      expect(runAudit(lanes).blockers).not.toContain("M4_TRUSTED_EVIDENCE_INVALID");
    },
  );

  it("rejects an attested repeat projection that differs from hash-verified evidence", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-m4-repeat-projection-")),
    );
    roots.push(root);
    const { files, summary, summaryContents } = await writeRepeatEvidence(root);
    const projected = repeatSummary();
    const forgedProjection = {
      ...projected,
      attempts: projected.attempts.map((attempt, index) =>
        index === 0 ? { ...attempt, runId: "forged-repeat-01" } : attempt
      ),
    };
    const record = trustedRecord("m4-repeat", {
      evidence: [evidenceEntry("m4-repeat", summaryContents)],
      repeat: forgedProjection,
    });
    const recordPath = join(root, "m4-trusted-m4-repeat.json");
    await writeFile(recordPath, JSON.stringify(record), "utf8");
    files.push({ path: recordPath, relativePath: "m4-trusted-m4-repeat.json" });

    expect(summary.attempts[0]?.runId).toBe("repeat-01");
    expect(record.payloadSha256).toBe(sha256(JSON.stringify(record.payload)));
    const [loaded] = await loadTrustedM4Evidence({
      files,
      verifyAttestation: async () => true,
      verifyRun: async () => true,
    });
    expect(loaded).toMatchObject({
      evidenceBlocker: "M4_TRUSTED_EVIDENCE_INVALID",
      evidenceVerified: false,
    });
  });

  it("rejects invalid payload hashes", () => {
    const forged = trustedRecord("m4-contract");
    forged.payloadSha256 = "0".repeat(64);
    expect(runAudit([
      attested(forged),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_HASH_INVALID");
  });

  it("rejects stale durations and expired evidence", () => {
    const stale = trustedRecord("m4-contract", {
      completedAt: "2026-07-28T00:59:59.000Z",
    });
    expect(runAudit([
      attested(stale),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_EVIDENCE_STALE");

    const expired = trustedRecord("m4-contract", {
      completedAt: "2026-07-26T01:10:00.000Z",
      startedAt: "2026-07-26T01:00:00.000Z",
    });
    expect(runAudit([
      attested(expired),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_EVIDENCE_EXPIRED");
  });

  it("requires both OIDC attestation and GitHub run verification", () => {
    expect(runAudit([
      attested(trustedRecord("m4-contract"), {
        attestationVerified: false,
      }),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_PROVENANCE_INVALID");

    expect(runAudit([
      attested(trustedRecord("m4-contract"), { runVerified: false }),
      ...allM4LanesPass().slice(1),
    ]).blockers).toContain("M4_TRUSTED_PROVENANCE_INVALID");
  });

  it("preserves distinct candidate, source, and workflow identities", () => {
    expect(trustedRecord("m4-contract").payload).toMatchObject({
      candidate,
      provenance: {
        sourceRef,
        sourceSha,
        workflowRef:
          `OnePix-ai/onePix/.github/workflows/desktop-build.yml@${workflowRevisionRef}`,
        workflowSha,
      },
    });
    for (const provenance of [
      {
        ...trustedRecord("m4-contract").payload.provenance,
        sourceSha: "not-a-sha",
      },
      {
        ...trustedRecord("m4-contract").payload.provenance,
        workflowSha: "not-a-sha",
      },
      {
        ...trustedRecord("m4-contract").payload.provenance,
        sourceRef: "heads/main",
      },
      {
        ...trustedRecord("m4-contract").payload.provenance,
        workflowRef:
          "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
      },
    ]) {
      const invalid = trustedRecord("m4-contract", { provenance });
      expect(runAudit([
        attested(invalid),
        ...allM4LanesPass().slice(1),
      ]).blockers).toContain("M4_TRUSTED_PROVENANCE_INVALID");
    }
  });

  it("requires exactly 20 ordered unique same-candidate repeat attempts", () => {
    const validRepeat = repeatSummary();
    const repeat = {
      ...validRepeat,
      attempts: validRepeat.attempts.map((attempt, index) =>
        index === 19 ? { ...attempt, runId: "repeat-01" } : attempt
      ),
    };
    const invalid = trustedRecord("m4-repeat", { repeat });
    expect(runAudit([
      allM4LanesPass()[0]!,
      attested(invalid),
      ...allM4LanesPass().slice(2),
    ]).blockers).toContain("M4_REPEAT_SUMMARY_INVALID");
  });

  it("requires OIDC attestation and run verification for every M3 gate", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-m3-trusted-")),
    );
    roots.push(root);
    const files = await m3EvidenceFiles(root);
    const attestedGates: string[] = [];
    const runVerifiedGates: string[] = [];
    expect(await validateM3TrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async ({ gate }: any) => {
        attestedGates.push(gate.id);
        return true;
      },
      verifyRun: async ({ record }: any) => {
        runVerifiedGates.push(record.id);
        return true;
      },
    })).toBe("pass");
    expect(attestedGates).toEqual(
      M3_AUDIT_GATES.map((gate: any) => gate.id),
    );
    expect(runVerifiedGates).toEqual(attestedGates);

    expect(await validateM3TrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async ({ gate }: any) => gate.id !== "test-m3",
      verifyRun: async () => true,
    })).toBe("invalid");
    expect(await validateM3TrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async () => true,
      verifyRun: async ({ record }: any) => record.id !== "visual-windows",
    })).toBe("invalid");
  });

  it("accepts exact same-run M3 producer state and rejects crossed run states", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-m3-same-run-")),
    );
    roots.push(root);
    const files = await m3EvidenceFiles(root);
    const run = {
      conclusion: null,
      event: "pull_request",
      head_repository: { full_name: "OnePix-ai/onePix" },
      head_sha: candidate,
      id: 424242,
      path: workflowPath,
      run_attempt: 1,
      status: "in_progress",
    };
    const verifyRun = (
      currentRun: Readonly<Record<string, unknown>>,
    ) => {
      return async ({ record, verify }: any) => verify({
        jobs: {
          jobs: [{
            completed_at: "2026-07-28T01:20:00.000Z",
            conclusion: "success",
            name: record.provenance.jobName,
            started_at: "2026-07-28T00:50:00.000Z",
            status: "completed",
            steps: [{
              completed_at: "2026-07-28T01:11:00.000Z",
              conclusion: "success",
              name: `M3 gate: ${record.id}`,
              started_at: "2026-07-28T00:59:00.000Z",
              status: "completed",
            }],
          }],
        },
        record,
        run: currentRun,
      });
    };

    expect(await validateM3TrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async () => true,
      verifyRun: verifyRun(run),
    })).toBe("pass");

    for (const [status, conclusion] of [
      ["in_progress", "success"],
      ["completed", null],
      ["completed", "failure"],
      ["queued", null],
    ]) {
      expect(await validateM3TrustedEvidence({
        candidate,
        files,
        now,
        verifyAttestation: async () => true,
        verifyRun: verifyRun({ ...run, conclusion, status }),
      })).toBe("invalid");
    }
  });

  it("rejects adversarial M3 provenance before attestation can confer trust", async () => {
    for (const override of [
      {
        provenance: {
          ...m3Record(M3_AUDIT_GATES[0]).provenance,
          kind: "github-actions",
        },
      },
      {
        provenance: {
          ...m3Record(M3_AUDIT_GATES[0]).provenance,
          runnerEnvironment: "self-hosted",
        },
      },
      {
        provenance: {
          ...m3Record(M3_AUDIT_GATES[0]).provenance,
          sourceSha: "not-a-sha",
        },
      },
      {
        provenance: {
          ...m3Record(M3_AUDIT_GATES[0]).provenance,
          workflowSha: "not-a-sha",
        },
      },
      {
        provenance: {
          ...m3Record(M3_AUDIT_GATES[0]).provenance,
          workflowRef:
            "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
        },
      },
      { candidate: "b".repeat(40) },
    ]) {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-m3-adversarial-")),
      );
      roots.push(root);
      const files = await m3EvidenceFiles(root, { check: override });
      expect(await validateM3TrustedEvidence({
        candidate,
        files,
        now,
        verifyAttestation: async () => true,
        verifyRun: async () => true,
      })).toBe("invalid");
    }
  });

  it("requires the fixed workflow, successful producing job, and every named step", () => {
    const record = trustedRecord("m4-contract");
    const run = {
      conclusion: null,
      event: "pull_request",
      head_repository: { full_name: "OnePix-ai/onePix" },
      head_sha: candidate,
      id: 424242,
      path: workflowPath,
      run_attempt: 1,
      status: "in_progress",
    };
    const jobs = {
      jobs: [{
        completed_at: "2026-07-28T01:20:00.000Z",
        conclusion: "success",
        name: laneJobNames["m4-contract"],
        started_at: "2026-07-28T00:50:00.000Z",
        status: "completed",
        steps: laneChecks["m4-contract"]!.map((name) => ({
          conclusion: "success",
          name,
          status: "completed",
        })),
      }],
    };

    expect(verifyGitHubRunData({ jobs, record, run })).toBe(true);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, conclusion: "success", status: "completed" },
    })).toBe(true);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, conclusion: "success" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, status: "completed" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, head_sha: sourceSha },
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, id: 999999 },
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs,
      record: trustedRecord("m4-contract", {
        provenance: {
          ...record.payload.provenance,
          workflowRef:
            "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
        },
      }),
      run,
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs,
      record,
      run: { ...run, path: ".github/workflows/forged.yml" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs: {
        jobs: [{
          ...jobs.jobs[0],
          steps: jobs.jobs[0]!.steps.slice(1),
        }],
      },
      record,
      run,
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs: {
        jobs: [{ ...jobs.jobs[0], conclusion: "failure" }],
      },
      record,
      run,
    })).toBe(false);
    expect(verifyGitHubRunData({
      jobs: {
        jobs: [{
          ...jobs.jobs[0],
          started_at: "2026-07-28T01:30:00.000Z",
        }],
      },
      record,
      run,
    })).toBe(false);
  });

  it("cross-binds one immutable M4 certificate to every provenance identity", async () => {
    const verifyM4GitHubAttestation =
      (m4AuditModule as any).verifyGitHubAttestation;
    expect(typeof verifyM4GitHubAttestation).toBe("function");
    const calls: string[][] = [];
    const record = trustedRecord("m4-contract");
    const certificate = attestationCertificate();
    const execute = async (_executable: string, args: string[]) => {
      calls.push(args);
      const value = (flag: string) => args[args.indexOf(flag) + 1];
      if (
        value("--signer-digest") !== workflowSha ||
        value("--source-digest") !== sourceSha ||
        value("--source-ref") !== sourceRef
      ) {
        throw new Error("attestation policy mismatch");
      }
      return { stdout: attestationJson([certificate]) };
    };
    expect(await verifyM4GitHubAttestation(
      "/trusted/m4-contract.json",
      record,
      { execute },
    )).toBe(true);
    expect(calls[0]).toEqual(expect.arrayContaining([
      "--signer-digest",
      workflowSha,
      "--source-digest",
      sourceSha,
      "--source-ref",
      sourceRef,
    ]));

    for (const provenance of [
      { ...record.payload.provenance, sourceSha: candidate },
      { ...record.payload.provenance, workflowSha: sourceSha },
      {
        ...record.payload.provenance,
        sourceRef: workflowRevisionRef,
      },
    ]) {
      expect(await verifyM4GitHubAttestation(
        "/trusted/m4-contract.json",
        trustedRecord("m4-contract", { provenance }),
        { execute },
      )).toBe(false);
    }
  });

  it("rejects M4 attestation identities not cross-bound in one certificate", async () => {
    const verifyM4GitHubAttestation =
      (m4AuditModule as any).verifyGitHubAttestation;
    const record = trustedRecord("m4-contract");
    const certificate = attestationCertificate();
    const verify = (
      currentRecord: TrustedRecord,
      certificates: readonly unknown[] = [certificate],
    ) =>
      verifyM4GitHubAttestation(
        "/trusted/m4-contract.json",
        currentRecord,
        {
          execute: async () => ({ stdout: attestationJson(certificates) }),
        },
      );

    for (const provenance of [
      {
        ...record.payload.provenance,
        workflowRef:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/release",
      },
      { ...record.payload.provenance, runId: "989898" },
      { ...record.payload.provenance, runAttempt: "2" },
      {
        ...record.payload.provenance,
        eventName: "push",
        sourceRef: "refs/heads/main",
      },
    ]) {
      expect(await verify(trustedRecord("m4-contract", {
        provenance,
      }))).toBe(false);
    }

    const duplicateClaimAttacks: readonly (readonly [string, string])[] = [
      ["subjectAlternativeName", "https://github.com/forged/workflow.yml"],
      ["issuer", "https://issuer.example"],
      ["githubWorkflowTrigger", "push"],
      ["githubWorkflowSHA", candidate],
      ["githubWorkflowName", "Forged workflow"],
      ["githubWorkflowRepository", "fork/onePix"],
      ["githubWorkflowRef", "refs/heads/main"],
    ];
    for (const [field, value] of duplicateClaimAttacks) {
      expect(await verify(record, [{
        ...certificate,
        [field]: value,
      }])).toBe(false);
    }

    expect(await verify(record, [
      {
        ...certificate,
        runInvocationURI:
          "https://github.com/OnePix-ai/onePix/actions/runs/989898/attempts/1",
      },
      {
        ...certificate,
        buildSignerURI:
          "https://github.com/OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/release",
        subjectAlternativeName:
          "https://github.com/OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/release",
      },
    ])).toBe(false);
  });

  it("rejects malformed or missing M4 verification certificates", async () => {
    const verifyM4GitHubAttestation =
      (m4AuditModule as any).verifyGitHubAttestation;
    const record = trustedRecord("m4-contract");
    for (const stdout of [
      "{}",
      "[]",
      "[{}]",
      JSON.stringify([{ verificationResult: {} }]),
      JSON.stringify([{
        verificationResult: {
          signature: { certificate: null },
        },
      }]),
      JSON.stringify([{
        verificationResult: {
          signature: { certificate: "forged" },
        },
      }]),
    ]) {
      expect(await verifyM4GitHubAttestation(
        "/trusted/m4-contract.json",
        record,
        { execute: async () => ({ stdout }) },
      )).toBe(false);
    }
  });
});

describe("M4 CI contract", () => {
  it("registers the bounded audit command", async () => {
    const packageJson = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(packageJson.scripts["m4:audit"]).toBe("node scripts/m4-audit.mjs");
  });

  it("binds every trusted artifact upload and audit download to this run attempt", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    const uploadName = (job: string, step: string) =>
      workflow.jobs[job].steps.find((value: any) => value.name === step)?.with?.name;
    expect(uploadName("package", "Upload text evidence")).toBe(
      "onepix-evidence-${{ matrix.runner }}-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("m3-visual-windows", "Upload M3 visual-windows evidence")).toBe(
      "onepix-m3-visual-windows-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("m4-contract", "Upload trusted M4 evidence")).toBe(
      "onepix-m4-evidence-contract-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("m4-repeat", "Upload trusted M4 evidence")).toBe(
      "onepix-m4-evidence-repeat-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("m4-quick-create", "Upload trusted M4 evidence")).toBe(
      "onepix-m4-evidence-quick-create-${{ matrix.runtime-target }}-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("m4-package-smoke", "Upload trusted M4 evidence")).toBe(
      "onepix-m4-evidence-package-smoke-${{ matrix.runtime-target }}-${{ github.run_id }}-${{ github.run_attempt }}",
    );

    const patterns = Object.fromEntries(
      workflow.jobs["m4-audit"].steps
        .filter((step: any) => step.name?.startsWith("Download "))
        .map((step: any) => [step.name, step.with.pattern]),
    );
    expect(patterns).toEqual({
      "Download M3 evidence":
        "onepix-evidence-*-${{ github.run_id }}-${{ github.run_attempt }}",
      "Download M3 visual-windows evidence":
        "onepix-m3-visual-windows-${{ github.run_id }}-${{ github.run_attempt }}",
      "Download M4 evidence":
        "onepix-m4-evidence-*-${{ github.run_id }}-${{ github.run_attempt }}",
    });
    expect(Object.values(patterns)).not.toContain("onepix-evidence-*");
    expect(Object.values(patterns)).not.toContain("onepix-m3-visual-windows-*");
    expect(Object.values(patterns)).not.toContain("onepix-m4-evidence-*");

    const windowsWorkflow = parse(
      await readFile(
        join(repositoryRoot, ".github/workflows/m3-visual-windows.yml"),
        "utf8",
      ),
    ) as any;
    expect(
      windowsWorkflow.jobs.visual.steps.find(
        (step: any) => step.name === "Upload Windows visual evidence",
      )?.with?.name,
    ).toBe(
      "onepix-windows-visual-evidence-${{ github.run_id }}-${{ github.run_attempt }}",
    );
  });

  it("makes Windows M3 evidence discoverable in the final audit run", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    const producer = workflow.jobs["m3-visual-windows"];
    expect(producer).toMatchObject({
      name: "Windows visual comparison",
      permissions: {
        attestations: "write",
        contents: "read",
        "id-token": "write",
      },
      "runs-on": "windows-2025",
    });
    expect(producer.steps).toContainEqual(expect.objectContaining({
      name: "M3 gate: visual-windows",
      run: "pnpm m3:gate -- visual-windows",
    }));
    expect(producer.steps).toContainEqual({
      if: "always() && hashFiles('test-results/m3/visual-windows.json') != ''",
      name: "Attest M3 visual-windows evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: {
        "subject-path": "test-results/m3/visual-windows.json",
      },
    });
    expect(producer.steps).toContainEqual({
      if: "always()",
      name: "Upload M3 visual-windows evidence",
      uses: "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      with: {
        "if-no-files-found": "error",
        name:
          "onepix-m3-visual-windows-${{ github.run_id }}-${{ github.run_attempt }}",
        path: "test-results/m3/visual-windows.json",
        "retention-days": 1,
      },
    });

    const finalAudit = workflow.jobs["m4-audit"];
    expect(finalAudit.needs).toContain("m3-visual-windows");
    const download = finalAudit.steps.find(
      (step: any) => step.name === "Download M3 visual-windows evidence",
    );
    expect(download).toEqual({
      "continue-on-error": true,
      name: "Download M3 visual-windows evidence",
      uses: "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093",
      with: {
        "merge-multiple": true,
        path: "trusted-evidence",
        pattern:
          "onepix-m3-visual-windows-${{ github.run_id }}-${{ github.run_attempt }}",
      },
    });
    expect(download.with).not.toHaveProperty("run-id");
    expect(download.with).not.toHaveProperty("github-token");
    expect(download.with).not.toHaveProperty("repository");
  });

  it("defines fixed candidate-bound M4 jobs and a download-only final audit", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    const windowsWorkflow = parse(
      await readFile(
        join(repositoryRoot, ".github/workflows/m3-visual-windows.yml"),
        "utf8",
      ),
    ) as any;
    expect(workflow.jobs.package.permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(workflow.jobs.package.steps).toContainEqual(expect.objectContaining({
      name: "Attest M3 evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: {
        "subject-path": "test-results/m3/*.json",
      },
    }));
    expect(windowsWorkflow.jobs.visual.permissions).toEqual(
      workflow.jobs.package.permissions,
    );
    expect(windowsWorkflow.jobs.visual.steps).toContainEqual(
      expect.objectContaining({
        name: "Attest M3 evidence",
        uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
        with: {
          "subject-path": "test-results/m3/*.json",
        },
      }),
    );
    expect(Object.keys(workflow.jobs)).toEqual(expect.arrayContaining([
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
      "m4-audit",
    ]));
    for (const jobName of [
      "m3-visual-windows",
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
      "m4-audit",
    ]) {
      const steps = workflow.jobs[jobName].steps;
      const pnpmIndex = steps.findIndex(
        (step: any) => step.uses === "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
      );
      const setupNodeIndex = steps.findIndex(
        (step: any) => step.uses === "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      );
      const installIndex = steps.findIndex(
        (step: any) => step.name === "Install dependencies",
      );
      expect(steps[pnpmIndex]).toEqual({
        uses: "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
        with: {
          run_install: false,
          version: "11.7.0",
        },
      });
      expect(pnpmIndex).toBeGreaterThanOrEqual(1);
      expect(setupNodeIndex).toBe(pnpmIndex + 1);
      expect(installIndex).toBeGreaterThan(setupNodeIndex);
      expect(steps[setupNodeIndex]?.with).toEqual({
        cache: "pnpm",
        "cache-dependency-path": "pnpm-lock.yaml",
        "node-version": "24",
      });
      expect(
        steps.some((step: any) =>
          step.name === "Enable pnpm" || String(step.run).includes("corepack")
        ),
      ).toBe(false);
    }
    expect(workflow.jobs["m4-contract"].permissions).toEqual({
      attestations: "write",
      contents: "read",
      "id-token": "write",
    });
    expect(workflow.jobs["m4-repeat"].permissions).toEqual(
      workflow.jobs["m4-contract"].permissions,
    );
    expect(workflow.jobs["m4-quick-create"].strategy.matrix.include).toEqual([
      {
        architecture: "x64",
        name: "macOS x64",
        runner: "macos-15-intel",
        "runtime-target": "darwin-x64",
      },
      {
        architecture: "arm64",
        name: "macOS arm64",
        runner: "macos-15",
        "runtime-target": "darwin-arm64",
      },
      {
        architecture: "x64",
        name: "Windows x64",
        runner: "windows-2025",
        "runtime-target": "win32-x64",
      },
    ]);
    expect(workflow.jobs["m4-package-smoke"].strategy.matrix.include).toEqual([
      {
        name: "macOS x64",
        "package-script": "package:mac:x64",
        runner: "macos-15-intel",
        "runtime-target": "darwin-x64",
      },
      {
        name: "macOS arm64",
        "package-script": "package:mac:arm64",
        runner: "macos-15",
        "runtime-target": "darwin-arm64",
      },
      {
        name: "Windows x64",
        "package-script": "package:win:x64",
        runner: "windows-2025",
        "runtime-target": "win32-x64",
      },
    ]);

    const contractSteps = workflow.jobs["m4-contract"].steps;
    for (const [name, run] of [
      ["Check", "pnpm check"],
      ["M2", "pnpm test:m2"],
      ["M2 coverage", "pnpm test:m2:coverage"],
      ["M3", "pnpm test:m3"],
      ["M3 visual", "pnpm test:m3:visual"],
      ["M4", "pnpm test:m4"],
      ["M4 coverage", "pnpm test:m4:coverage"],
      ["M4 canonical", "pnpm test:m4:canonical"],
    ]) {
      expect(contractSteps.find((step: any) => step.name === name)?.run).toBe(run);
    }
    expect(
      workflow.jobs["m4-repeat"].steps.find(
        (step: any) => step.name === "M4 repeat",
      )?.run,
    ).toBe("pnpm test:m4:repeat");
    expect(
      workflow.jobs["m4-quick-create"].steps.find(
        (step: any) => step.name === "M4 Quick Create",
      ),
    ).toMatchObject({
      env: { ONEPIX_M4_FIXTURE_CAPABILITIES: "1" },
      run:
        "pnpm m4:audit -- --ci-run quick-create --lane m4-quick-create-${{ matrix.runtime-target }}",
    });
    expect(
      workflow.jobs["m4-package-smoke"].steps.find(
        (step: any) => step.name === "M4 package smoke",
      )?.run,
    ).toBe(
      "pnpm m4:audit -- --ci-run package-smoke --lane m4-package-smoke-${{ matrix.runtime-target }}",
    );

    for (const jobName of [
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
    ]) {
      const serialized = JSON.stringify(workflow.jobs[jobName]);
      expect(serialized).toContain("actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35");
      expect(serialized).toContain("actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02");
      expect(serialized).toContain("retention-days");
      expect(serialized).not.toMatch(/secrets\./u);
    }

    const finalAudit = workflow.jobs["m4-audit"];
    expect(finalAudit.if).toBe("always()");
    expect(finalAudit.needs).toEqual([
      "package",
      "m3-visual-windows",
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
    ]);
    expect(JSON.stringify(finalAudit)).toContain("actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093");
    const downloads = finalAudit.steps.filter(
      (step: any) => step.uses === "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093",
    );
    expect(downloads).toHaveLength(3);
    expect(
      downloads.every((step: any) => step["continue-on-error"] === true),
    ).toBe(true);
    expect(JSON.stringify(finalAudit)).not.toContain("Record trusted M4 evidence");
    expect(JSON.stringify(finalAudit)).not.toContain("actions/attest@");
    expect(
      finalAudit.steps.find((step: any) => step.name === "Audit downloaded evidence")
        ?.run,
    ).toBe(
      "pnpm m4:audit -- --trusted trusted-evidence --require-complete",
    );
  });
});
