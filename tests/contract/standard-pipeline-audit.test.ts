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
import { audit, createTrustedLaneRecord, loadTrustedStandardPipelineEvidence, STANDARD_PIPELINE_TRUSTED_LANES, validateLocalStandardPipelineEvidence, validateMediaResourcesTrustedEvidence, verifyGitHubRunData } from "../../scripts/quality/standard-pipeline/audit.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import * as standardPipelineAuditModule from "../../scripts/quality/standard-pipeline/audit.mjs";
// @ts-expect-error The executable Node script intentionally has no declaration file.
import { MEDIA_RESOURCES_AUDIT_GATES } from "../../scripts/quality/media-resources/audit.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const candidate = "a".repeat(40);
const evidenceCompatibility = Object.freeze({
  manifestSha256: "d".repeat(64),
  scenarioCount: 17,
  schemaVersion: 1,
});
const actualCompatibility = Object.freeze({
  manifestSha256: "c".repeat(64),
  scenarioCount: 17,
  schemaVersion: 1,
});
type CompatibilityIdentity = Readonly<{
  manifestSha256: string;
  scenarioCount: number;
  schemaVersion: number;
}>;
const sourceSha = "b".repeat(40);
const workflowSha = "c".repeat(40);
const sourceRef = "refs/pull/2/merge";
const workflowRevisionRef = "refs/heads/main";
const startedAt = "2026-07-28T01:00:00.000Z";
const completedAt = "2026-07-28T01:10:00.000Z";
const now = new Date("2026-07-28T02:00:00.000Z");
const workflowPath = ".github/workflows/desktop-build.yml";
const roots: string[] = [];
const standardPipelineLaneCases = (STANDARD_PIPELINE_TRUSTED_LANES as readonly string[]).map(
  (lane) => [lane] as const,
);

const laneJobNames: Readonly<Record<string, string>> = {
  "standard-pipeline-contract": "Standard pipeline contract",
  "standard-pipeline-package-smoke-darwin-arm64": "Standard pipeline package smoke (macOS arm64)",
  "standard-pipeline-package-smoke-darwin-x64": "Standard pipeline package smoke (macOS x64)",
  "standard-pipeline-package-smoke-win32-x64": "Standard pipeline package smoke (Windows x64)",
  "standard-pipeline-quick-create-darwin-arm64": "Standard pipeline Quick Create (macOS arm64)",
  "standard-pipeline-quick-create-darwin-x64": "Standard pipeline Quick Create (macOS x64)",
  "standard-pipeline-quick-create-win32-x64": "Standard pipeline Quick Create (Windows x64)",
  "standard-pipeline-repeat": "Standard pipeline repeat",
};

const laneChecks: Readonly<Record<string, readonly string[]>> = {
  "standard-pipeline-contract": [
    "Check",
    "Deterministic core",
    "Deterministic core coverage",
    "Media resources",
    "Media resources visual",
    "Standard pipeline",
    "Standard pipeline coverage",
    "Standard pipeline canonical",
  ],
  "standard-pipeline-repeat": ["Standard pipeline repeat"],
  "standard-pipeline-quick-create-darwin-arm64": ["Standard pipeline Quick Create"],
  "standard-pipeline-quick-create-darwin-x64": ["Standard pipeline Quick Create"],
  "standard-pipeline-quick-create-win32-x64": ["Standard pipeline Quick Create"],
  "standard-pipeline-package-smoke-darwin-arm64": ["Package", "Standard pipeline package smoke"],
  "standard-pipeline-package-smoke-darwin-x64": ["Package", "Standard pipeline package smoke"],
  "standard-pipeline-package-smoke-win32-x64": ["Package", "Standard pipeline package smoke"],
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
  const prefix = `test-results/standard-pipeline/${candidate}`;
  if (lane === "standard-pipeline-contract") return `${prefix}/local/canonical.json`;
  if (lane === "standard-pipeline-repeat") return `${prefix}/local/repeat-summary.json`;
  return `${prefix}/ci/${lane}.json`;
}

function evidenceEntry(lane: string, contents = "valid-summary\n") {
  return {
    path: evidencePath(lane),
    sha256: sha256(contents),
  };
}

function mediaResourcesJobName(id: string): string {
  if (id === "visual-windows") return "Windows visual comparison";
  if (id === "package-darwin-arm64") return "macOS arm64";
  if (id === "package-win32-x64") return "Windows x64";
  return "macOS x64";
}

function mediaResourcesRecord(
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
      job: visual ? "media-resources-visual-windows" : "package",
      jobName: mediaResourcesJobName(gate.id),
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

async function mediaResourcesEvidenceFiles(
  root: string,
  overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
) {
  const files = [];
  for (const gate of MEDIA_RESOURCES_AUDIT_GATES) {
    const path = join(root, "media-resources", `${gate.id}.json`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `${JSON.stringify(mediaResourcesRecord(gate, overrides[gate.id]))}\n`,
      "utf8",
    );
    files.push({ path, relativePath: `media-resources/${gate.id}.json` });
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
      job: lane.startsWith("standard-pipeline-package-smoke")
        ? "standard-pipeline-package-smoke"
        : lane.startsWith("standard-pipeline-quick-create")
          ? "standard-pipeline-quick-create"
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
    repeat: lane === "standard-pipeline-repeat" ? repeatSummary() : null,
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

async function writeRepeatEvidence(root: string, options: {
  readonly compatibility?: CompatibilityIdentity;
  readonly compatibilityForAttempt?: (
    attempt: number,
  ) => CompatibilityIdentity;
} = {}) {
  const compatibility = options.compatibility ?? evidenceCompatibility;
  const commandIds = [
    "compatibility-contracts",
    "standard-pipeline-tests",
    "standard-pipeline-coverage",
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
        `test-results/standard-pipeline/${candidate}/local/runs/${runId}/` +
        `command-${String(index + 1).padStart(2, "0")}.log`;
      const path = join(root, relativePath);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents, "utf8");
      files.push({ path, relativePath });
      commands.push({
        completedAt,
        exitCode: 0,
        id,
        externalIoAttempts: 0,
        networkDenialReadyProcesses: 1,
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
      compatibility: options.compatibilityForAttempt?.(attempt) ?? compatibility,
      lane: "local",
      nodeVersion: "v24.0.0",
      packaged: false,
      platform: "darwin",
      pnpmVersion: "11.7.0",
      repeatAttempt: attempt,
      runId,
      schemaVersion: 2,
      startedAt,
      status: "PASS",
      trusted: false,
    };
    const attemptContents = JSON.stringify(attemptRecord);
    const attemptRelativePath =
      `test-results/standard-pipeline/${candidate}/local/attempt-${String(attempt).padStart(2, "0")}.json`;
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
    compatibility,
    lane: "local",
    packaged: false,
    schemaVersion: 2,
    startedAt,
    status: "PASS",
    trusted: false,
  };
  const summaryContents = JSON.stringify(summary);
  const relativePath = evidencePath("standard-pipeline-repeat");
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, summaryContents, "utf8");
  files.push({ path, relativePath });
  return { files, summary, summaryContents };
}

async function writeCanonicalEvidence(
  root: string,
  files: Array<{ path: string; relativePath: string }>,
  compatibility: CompatibilityIdentity = evidenceCompatibility,
) {
  const runId = "canonical-run-01";
  const commands = [];
  const evidence = [];
  for (const [index, id] of [
    "compatibility-contracts",
    "standard-pipeline-tests",
    "standard-pipeline-coverage",
    "real-media",
    "quick-create-e2e",
  ].entries()) {
    const contents = `canonical command ${index + 1}\n`;
    const digest = sha256(contents);
    const relativePath =
      `test-results/standard-pipeline/${candidate}/local/runs/${runId}/` +
      `command-${String(index + 1).padStart(2, "0")}.log`;
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, "utf8");
    files.push({ path, relativePath });
    commands.push({
      completedAt,
      exitCode: 0,
      externalIoAttempts: 0,
      id,
      networkDenialReadyProcesses: 1,
      outputSha256: digest,
      startedAt,
    });
    evidence.push({ path: relativePath, sha256: digest });
  }
  const record = {
    architecture: "x64",
    candidate,
    commands,
    compatibility,
    completedAt,
    dirtyDevelopmentOverride: false,
    evidence,
    lane: "local",
    nodeVersion: "v24.0.0",
    packaged: false,
    platform: "darwin",
    pnpmVersion: "11.7.0",
    runId,
    schemaVersion: 2,
    startedAt,
    status: "PASS",
    trusted: false,
  };
  const relativePath = evidencePath("standard-pipeline-contract");
  const path = join(root, relativePath);
  const contents = JSON.stringify(record);
  await writeFile(path, contents, "utf8");
  files.push({ path, relativePath });
  return { contents, path, record, relativePath };
}

async function writeTrustedRecordFile(
  root: string,
  files: Array<{ path: string; relativePath: string }>,
  lane: string,
  record: TrustedRecord,
) {
  const relativePath = `standard-pipeline-trusted-${lane}.json`;
  const path = join(root, relativePath);
  await writeFile(path, JSON.stringify(record), "utf8");
  files.push({ path, relativePath });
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

function allStandardPipelineLanesPass() {
  return STANDARD_PIPELINE_TRUSTED_LANES.map((lane: string) => attested(trustedRecord(lane)));
}

function runAudit(
  standardPipelineTrusted: ReturnType<typeof allStandardPipelineLanesPass>,
  mediaResourcesTrusted: "missing" | "pass" = "pass",
) {
  return audit({
    candidate,
    local: "pass",
    mediaResourcesTrusted,
    standardPipelineTrusted,
    now,
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("Standard pipeline local compatibility audit", () => {
  it("rejects canonical and repeat evidence not bound to the actual frozen identity", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-local-identity-")),
    );
    roots.push(root);
    const { files } = await writeRepeatEvidence(root);
    await writeCanonicalEvidence(root, files);

    await expect(validateLocalStandardPipelineEvidence({
      candidate,
      compatibilityIdentity: async () => ({
        manifestSha256: "c".repeat(64),
        scenarioCount: 17,
        schemaVersion: 1,
      }),
      files,
      now,
      repositoryRoot: root,
    })).resolves.toBe("invalid");
  });

  it("accepts canonical and all repeat evidence bound to one actual identity", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-local-bound-")),
    );
    roots.push(root);
    const compatibility = {
      manifestSha256: "c".repeat(64),
      scenarioCount: 17,
      schemaVersion: 1,
    } as const;
    const { files } = await writeRepeatEvidence(root, { compatibility });
    await writeCanonicalEvidence(root, files, compatibility);

    await expect(validateLocalStandardPipelineEvidence({
      candidate,
      compatibilityIdentity: async () => compatibility,
      files,
      now,
      repositoryRoot: root,
    })).resolves.toBe("pass");
  });

  it("rejects one repeat attempt that differs from the actual identity", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-local-attempt-")),
    );
    roots.push(root);
    const compatibility = {
      manifestSha256: "c".repeat(64),
      scenarioCount: 17,
      schemaVersion: 1,
    } as const;
    const { files } = await writeRepeatEvidence(root, {
      compatibility,
      compatibilityForAttempt: (attempt) => attempt === 20
        ? evidenceCompatibility
        : compatibility,
    });
    await writeCanonicalEvidence(root, files, compatibility);

    await expect(validateLocalStandardPipelineEvidence({
      candidate,
      compatibilityIdentity: async () => compatibility,
      files,
      now,
      repositoryRoot: root,
    })).resolves.toBe("invalid");
  });
});

describe("Standard pipeline trusted compatibility audit", () => {
  it.each([
    ["manifest hash", { ...actualCompatibility, manifestSha256: "d".repeat(64) }],
    ["scenario count", { ...actualCompatibility, scenarioCount: 16 }],
    ["schema version", { ...actualCompatibility, schemaVersion: 2 }],
  ])("rejects trusted canonical evidence with the wrong %s", async (_label, compatibility) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-trusted-identity-")),
    );
    roots.push(root);
    const files: Array<{ path: string; relativePath: string }> = [];
    const canonical = await writeCanonicalEvidence(root, files, compatibility);
    const record = trustedRecord("standard-pipeline-contract", {
      evidence: [evidenceEntry("standard-pipeline-contract", canonical.contents)],
    });
    await writeTrustedRecordFile(root, files, "standard-pipeline-contract", record);

    const [loaded] = await loadTrustedStandardPipelineEvidence({
      compatibilityIdentity: async () => actualCompatibility,
      files,
      repositoryRoot: root,
      verifyAttestation: async () => true,
      verifyRun: async () => true,
    });

    expect(loaded).toMatchObject({
      evidenceBlocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      evidenceVerified: false,
    });
  });

  it("rejects one trusted repeat attempt with a mismatching identity", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-trusted-repeat-identity-")),
    );
    roots.push(root);
    const { files, summaryContents } = await writeRepeatEvidence(root, {
      compatibility: actualCompatibility,
      compatibilityForAttempt: (attempt) => attempt === 20
        ? evidenceCompatibility
        : actualCompatibility,
    });
    const record = trustedRecord("standard-pipeline-repeat", {
      evidence: [evidenceEntry("standard-pipeline-repeat", summaryContents)],
      repeat: repeatSummary(),
    });
    await writeTrustedRecordFile(root, files, "standard-pipeline-repeat", record);

    const [loaded] = await loadTrustedStandardPipelineEvidence({
      compatibilityIdentity: async () => actualCompatibility,
      files,
      repositoryRoot: root,
      verifyAttestation: async () => true,
      verifyRun: async () => true,
    });

    expect(loaded).toMatchObject({
      evidenceBlocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      evidenceVerified: false,
    });
  });

  it("accepts trusted canonical and repeat evidence with one actual identity read", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-trusted-bound-")),
    );
    roots.push(root);
    const repeated = await writeRepeatEvidence(root, {
      compatibility: actualCompatibility,
    });
    const canonical = await writeCanonicalEvidence(
      root,
      repeated.files,
      actualCompatibility,
    );
    await writeTrustedRecordFile(
      root,
      repeated.files,
      "standard-pipeline-contract",
      trustedRecord("standard-pipeline-contract", {
        evidence: [evidenceEntry("standard-pipeline-contract", canonical.contents)],
      }),
    );
    await writeTrustedRecordFile(
      root,
      repeated.files,
      "standard-pipeline-repeat",
      trustedRecord("standard-pipeline-repeat", {
        evidence: [evidenceEntry("standard-pipeline-repeat", repeated.summaryContents)],
        repeat: repeatSummary(),
      }),
    );
    let identityReads = 0;

    const loaded = await loadTrustedStandardPipelineEvidence({
      compatibilityIdentity: async () => {
        identityReads += 1;
        return actualCompatibility;
      },
      files: repeated.files,
      repositoryRoot: root,
      verifyAttestation: async () => true,
      verifyRun: async () => true,
    });

    expect(identityReads).toBe(1);
    expect(loaded).toHaveLength(2);
    expect(loaded.every(({ evidenceVerified }: { evidenceVerified: boolean }) => evidenceVerified)).toBe(true);
  });
});

describe("Standard pipeline provenance audit", () => {
  it("creates a digest-bound record from the fixed lane definition", () => {
    const reference = trustedRecord("standard-pipeline-contract");
    const record = createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [evidenceEntry("standard-pipeline-contract")],
      lane: "standard-pipeline-contract",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    });

    expect(record.payload.checks).toEqual(laneChecks["standard-pipeline-contract"]);
    expect(record.payload.repeat).toBeNull();
    expect(record.payloadSha256).toBe(sha256(JSON.stringify(record.payload)));
    expect(() => createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [evidenceEntry("standard-pipeline-contract")],
      lane: "forged-lane",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    })).toThrow(/lane/iu);
    expect(() => createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [],
      lane: "standard-pipeline-contract",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    })).toThrow(/evidence/iu);
  });

  it("keeps completion blocked when same-candidate Media resources trusted evidence is missing", () => {
    expect(audit({
      mediaResourcesTrusted: "missing",
      standardPipelineTrusted: allStandardPipelineLanesPass(),
      now,
    })).toMatchObject({
      complete: false,
      blockers: ["MEDIA_RESOURCES_TRUSTED_EVIDENCE_MISSING"],
    });
  });

  it("accepts one fresh attested PASS record for every fixed lane", () => {
    expect(runAudit(allStandardPipelineLanesPass())).toEqual({
      candidate,
      complete: true,
      local: "pass",
      trusted: "pass",
      blockers: [],
    });
  });

  it.each(standardPipelineLaneCases)(
    "rejects %s when its required evidence path is missing",
    (lane: string) => {
      const invalid = trustedRecord(lane, { evidence: [] });
      const lanes = allStandardPipelineLanesPass().map((value: any) =>
        value.record.payload.lane === lane ? attested(invalid) : value
      );
      expect(runAudit(lanes).blockers).toContain(
        "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      );
    },
  );

  it("rejects extra, duplicate, and wrong lane evidence paths", () => {
    for (const evidence of [
      [
        evidenceEntry("standard-pipeline-contract"),
        {
          path: `test-results/standard-pipeline/${candidate}/local/extra.json`,
          sha256: "f".repeat(64),
        },
      ],
      [
        evidenceEntry("standard-pipeline-contract"),
        evidenceEntry("standard-pipeline-contract"),
      ],
      [evidenceEntry("standard-pipeline-repeat")],
    ]) {
      const invalid = trustedRecord("standard-pipeline-contract", { evidence });
      expect(runAudit([
        attested(invalid),
        ...allStandardPipelineLanesPass().slice(1),
      ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID");
    }
  });

  it.each(standardPipelineLaneCases)(
    "rejects a hash-valid but semantically invalid %s downloaded summary",
    async (lane: string) => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-trusted-")),
      );
      roots.push(root);
      const summaryContents = "{}\n";
      const summaryPath = join(root, evidencePath(lane));
      const record = trustedRecord(lane, {
        evidence: [evidenceEntry(lane, summaryContents)],
      });
      const recordPath = join(root, `standard-pipeline-trusted-${lane}.json`);
      await mkdir(dirname(summaryPath), { recursive: true });
      await writeFile(summaryPath, summaryContents, "utf8");
      await writeFile(recordPath, `${JSON.stringify(record)}\n`, "utf8");

      const [loaded] = await loadTrustedStandardPipelineEvidence({
        files: [
          {
            path: recordPath,
            relativePath: `standard-pipeline-trusted-${lane}.json`,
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
    expect(runAudit(allStandardPipelineLanesPass().slice(1)).blockers).toContain(
      "STANDARD_PIPELINE_TRUSTED_EVIDENCE_MISSING",
    );
    expect(runAudit([
      ...allStandardPipelineLanesPass(),
      attested(trustedRecord("standard-pipeline-contract")),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_LANE_DUPLICATE");
  });

  it("rejects wrong-candidate and local-as-trusted evidence", () => {
    const wrongCandidateSha = "b".repeat(40);
    const wrongCandidate = trustedRecord("standard-pipeline-contract", {
      candidate: wrongCandidateSha,
      evidence: [{
        path:
          `test-results/standard-pipeline/${wrongCandidateSha}/local/canonical.json`,
        sha256: "f".repeat(64),
      }],
      provenance: trustedRecord("standard-pipeline-contract").payload.provenance,
    });
    expect(runAudit([
      attested(wrongCandidate),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_CANDIDATE_MISMATCH");

    const local = trustedRecord("standard-pipeline-contract", {
      provenance: {
        kind: "local",
        repository: "OnePix-ai/onePix",
      },
    });
    expect(runAudit([
      attested(local),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");
  });

  it("rejects failed lanes and never maps capacity failures to PASS", () => {
    for (const status of ["FAIL", "CANCELLED", "CAPACITY_BLOCKED"]) {
      const failed = trustedRecord("standard-pipeline-contract", { status });
      expect(runAudit([
        attested(failed),
        ...allStandardPipelineLanesPass().slice(1),
      ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_LANE_FAILED");
    }
  });

  it.each(["FAIL", "CANCELLED", "CAPACITY_BLOCKED"])(
    "records %s without command evidence and audits the explicit lane failure",
    async (status) => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-non-pass-")),
      );
      roots.push(root);
      const reference = trustedRecord("standard-pipeline-repeat");
      const record = createTrustedLaneRecord({
        candidate,
        completedAt,
        evidence: [],
        lane: "standard-pipeline-repeat",
        provenance: reference.payload.provenance,
        repeat: null,
        startedAt,
        status,
      });
      const recordPath = join(root, "standard-pipeline-trusted-standard-pipeline-repeat.json");
      await writeFile(recordPath, JSON.stringify(record), "utf8");
      const [loaded] = await loadTrustedStandardPipelineEvidence({
        files: [{ path: recordPath, relativePath: "standard-pipeline-trusted-standard-pipeline-repeat.json" }],
        verifyAttestation: async () => true,
        verifyRun: async () => true,
      });
      const lanes = allStandardPipelineLanesPass().map((value: any) =>
        value.record.payload.lane === "standard-pipeline-repeat" ? loaded : value
      );

      expect(record.payload).toMatchObject({ evidence: [], repeat: null, status });
      expect(runAudit(lanes).blockers).toContain("STANDARD_PIPELINE_TRUSTED_LANE_FAILED");
      expect(runAudit(lanes).blockers).not.toContain("STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID");
    },
  );

  it("rejects an attested repeat projection that differs from hash-verified evidence", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-standard-pipeline-repeat-projection-")),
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
    const record = trustedRecord("standard-pipeline-repeat", {
      evidence: [evidenceEntry("standard-pipeline-repeat", summaryContents)],
      repeat: forgedProjection,
    });
    const recordPath = join(root, "standard-pipeline-trusted-standard-pipeline-repeat.json");
    await writeFile(recordPath, JSON.stringify(record), "utf8");
    files.push({ path: recordPath, relativePath: "standard-pipeline-trusted-standard-pipeline-repeat.json" });

    expect(summary.attempts[0]?.runId).toBe("repeat-01");
    expect(record.payloadSha256).toBe(sha256(JSON.stringify(record.payload)));
    const [loaded] = await loadTrustedStandardPipelineEvidence({
      files,
      verifyAttestation: async () => true,
      verifyRun: async () => true,
    });
    expect(loaded).toMatchObject({
      evidenceBlocker: "STANDARD_PIPELINE_TRUSTED_EVIDENCE_INVALID",
      evidenceVerified: false,
    });
  });

  it("rejects invalid payload hashes", () => {
    const forged = trustedRecord("standard-pipeline-contract");
    forged.payloadSha256 = "0".repeat(64);
    expect(runAudit([
      attested(forged),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_HASH_INVALID");
  });

  it("rejects stale durations and expired evidence", () => {
    const stale = trustedRecord("standard-pipeline-contract", {
      completedAt: "2026-07-28T00:59:59.000Z",
    });
    expect(runAudit([
      attested(stale),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_EVIDENCE_STALE");

    const expired = trustedRecord("standard-pipeline-contract", {
      completedAt: "2026-07-26T01:10:00.000Z",
      startedAt: "2026-07-26T01:00:00.000Z",
    });
    expect(runAudit([
      attested(expired),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_EVIDENCE_EXPIRED");
  });

  it("requires both OIDC attestation and GitHub run verification", () => {
    expect(runAudit([
      attested(trustedRecord("standard-pipeline-contract"), {
        attestationVerified: false,
      }),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");

    expect(runAudit([
      attested(trustedRecord("standard-pipeline-contract"), { runVerified: false }),
      ...allStandardPipelineLanesPass().slice(1),
    ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");
  });

  it("preserves distinct candidate, source, and workflow identities", () => {
    expect(trustedRecord("standard-pipeline-contract").payload).toMatchObject({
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
        ...trustedRecord("standard-pipeline-contract").payload.provenance,
        sourceSha: "not-a-sha",
      },
      {
        ...trustedRecord("standard-pipeline-contract").payload.provenance,
        workflowSha: "not-a-sha",
      },
      {
        ...trustedRecord("standard-pipeline-contract").payload.provenance,
        sourceRef: "heads/main",
      },
      {
        ...trustedRecord("standard-pipeline-contract").payload.provenance,
        workflowRef:
          "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
      },
    ]) {
      const invalid = trustedRecord("standard-pipeline-contract", { provenance });
      expect(runAudit([
        attested(invalid),
        ...allStandardPipelineLanesPass().slice(1),
      ]).blockers).toContain("STANDARD_PIPELINE_TRUSTED_PROVENANCE_INVALID");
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
    const invalid = trustedRecord("standard-pipeline-repeat", { repeat });
    expect(runAudit([
      allStandardPipelineLanesPass()[0]!,
      attested(invalid),
      ...allStandardPipelineLanesPass().slice(2),
    ]).blockers).toContain("STANDARD_PIPELINE_REPEAT_SUMMARY_INVALID");
  });

  it("requires OIDC attestation and run verification for every Media resources gate", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-media-resources-trusted-")),
    );
    roots.push(root);
    const files = await mediaResourcesEvidenceFiles(root);
    const attestedGates: string[] = [];
    const runVerifiedGates: string[] = [];
    expect(await validateMediaResourcesTrustedEvidence({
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
      MEDIA_RESOURCES_AUDIT_GATES.map((gate: any) => gate.id),
    );
    expect(runVerifiedGates).toEqual(attestedGates);

    expect(await validateMediaResourcesTrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async ({ gate }: any) => gate.id !== "test-media-resources",
      verifyRun: async () => true,
    })).toBe("invalid");
    expect(await validateMediaResourcesTrustedEvidence({
      candidate,
      files,
      now,
      verifyAttestation: async () => true,
      verifyRun: async ({ record }: any) => record.id !== "visual-windows",
    })).toBe("invalid");
  });

  it("accepts exact same-run Media resources producer state and rejects crossed run states", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "onepix-media-resources-same-run-")),
    );
    roots.push(root);
    const files = await mediaResourcesEvidenceFiles(root);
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
              name: `Media resources gate: ${record.id}`,
              started_at: "2026-07-28T00:59:00.000Z",
              status: "completed",
            }],
          }],
        },
        record,
        run: currentRun,
      });
    };

    expect(await validateMediaResourcesTrustedEvidence({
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
      expect(await validateMediaResourcesTrustedEvidence({
        candidate,
        files,
        now,
        verifyAttestation: async () => true,
        verifyRun: verifyRun({ ...run, conclusion, status }),
      })).toBe("invalid");
    }
  });

  it("rejects adversarial Media resources provenance before attestation can confer trust", async () => {
    for (const override of [
      {
        provenance: {
          ...mediaResourcesRecord(MEDIA_RESOURCES_AUDIT_GATES[0]).provenance,
          kind: "github-actions",
        },
      },
      {
        provenance: {
          ...mediaResourcesRecord(MEDIA_RESOURCES_AUDIT_GATES[0]).provenance,
          runnerEnvironment: "self-hosted",
        },
      },
      {
        provenance: {
          ...mediaResourcesRecord(MEDIA_RESOURCES_AUDIT_GATES[0]).provenance,
          sourceSha: "not-a-sha",
        },
      },
      {
        provenance: {
          ...mediaResourcesRecord(MEDIA_RESOURCES_AUDIT_GATES[0]).provenance,
          workflowSha: "not-a-sha",
        },
      },
      {
        provenance: {
          ...mediaResourcesRecord(MEDIA_RESOURCES_AUDIT_GATES[0]).provenance,
          workflowRef:
            "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
        },
      },
      { candidate: "b".repeat(40) },
    ]) {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "onepix-media-resources-adversarial-")),
      );
      roots.push(root);
      const files = await mediaResourcesEvidenceFiles(root, { check: override });
      expect(await validateMediaResourcesTrustedEvidence({
        candidate,
        files,
        now,
        verifyAttestation: async () => true,
        verifyRun: async () => true,
      })).toBe("invalid");
    }
  });

  it("requires the fixed workflow, successful producing job, and every named step", () => {
    const record = trustedRecord("standard-pipeline-contract");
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
        name: laneJobNames["standard-pipeline-contract"],
        started_at: "2026-07-28T00:50:00.000Z",
        status: "completed",
        steps: laneChecks["standard-pipeline-contract"]!.map((name) => ({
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
      record: trustedRecord("standard-pipeline-contract", {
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

  it("cross-binds one immutable Standard pipeline certificate to every provenance identity", async () => {
    const verifyStandardPipelineGitHubAttestation =
      (standardPipelineAuditModule as any).verifyGitHubAttestation;
    expect(typeof verifyStandardPipelineGitHubAttestation).toBe("function");
    const calls: string[][] = [];
    const record = trustedRecord("standard-pipeline-contract");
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
    expect(await verifyStandardPipelineGitHubAttestation(
      "/trusted/standard-pipeline-contract.json",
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
      expect(await verifyStandardPipelineGitHubAttestation(
        "/trusted/standard-pipeline-contract.json",
        trustedRecord("standard-pipeline-contract", { provenance }),
        { execute },
      )).toBe(false);
    }
  });

  it("rejects Standard pipeline attestation identities not cross-bound in one certificate", async () => {
    const verifyStandardPipelineGitHubAttestation =
      (standardPipelineAuditModule as any).verifyGitHubAttestation;
    const record = trustedRecord("standard-pipeline-contract");
    const certificate = attestationCertificate();
    const verify = (
      currentRecord: TrustedRecord,
      certificates: readonly unknown[] = [certificate],
    ) =>
      verifyStandardPipelineGitHubAttestation(
        "/trusted/standard-pipeline-contract.json",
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
      expect(await verify(trustedRecord("standard-pipeline-contract", {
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

  it("rejects malformed or missing Standard pipeline verification certificates", async () => {
    const verifyStandardPipelineGitHubAttestation =
      (standardPipelineAuditModule as any).verifyGitHubAttestation;
    const record = trustedRecord("standard-pipeline-contract");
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
      expect(await verifyStandardPipelineGitHubAttestation(
        "/trusted/standard-pipeline-contract.json",
        record,
        { execute: async () => ({ stdout }) },
      )).toBe(false);
    }
  });
});

describe("Standard pipeline CI contract", () => {
  it("registers the bounded audit command", async () => {
    const packageJson = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(packageJson.scripts["standard-pipeline:audit"]).toBe("node scripts/quality/standard-pipeline/audit.mjs");
  });

  it("binds protected release artifacts and their downloads to this run attempt", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    const uploadName = (job: string, step: string) =>
      workflow.jobs[job].steps.find((value: any) => value.name === step)?.with?.name;
    expect(uploadName("local-audit", "Upload local audit evidence")).toBe(
      "onepix-local-audit-${{ github.run_id }}-${{ github.run_attempt }}",
    );
    expect(uploadName("package-target", "Upload target evidence")).toBe(
      "onepix-target-${{ matrix.runtime_target }}-${{ github.run_id }}-${{ github.run_attempt }}",
    );

    for (const job of ["aggregate-audit", "publish"]) {
      expect(workflow.jobs[job].steps.find(
        (step: any) => step.uses === "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093",
      )?.with?.pattern).toBe(
        "onepix-target-*-${{ github.run_id }}-${{ github.run_attempt }}",
      );
    }
  });

  it("requires attested target evidence before aggregation", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    const producer = workflow.jobs["package-target"];
    expect(producer).toMatchObject({
      permissions: {
        attestations: "write",
        contents: "read",
        "id-token": "write",
      },
    });
    expect(producer.steps).toContainEqual(expect.objectContaining({
      name: "Attest target checksums",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: { "subject-checksums": "trusted/${{ matrix.runtime_target }}/subjects.sha256" },
    }));
    expect(producer.steps).toContainEqual(expect.objectContaining({
      name: "Attest target evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: { "subject-path": "trusted/${{ matrix.runtime_target }}/target.json" },
    }));

    expect(workflow.jobs["aggregate-audit"].needs).toEqual([
      "local-audit",
      "package-target",
      "real-media",
    ]);
    expect(workflow.jobs["aggregate-audit"].steps).toContainEqual(expect.objectContaining({
      name: "Verify attestations and create aggregate",
      run: expect.stringContaining("gh attestation verify downloaded-targets"),
    }));
  });

  it("defines the protected ReleaseHardening target, aggregation, and publication chain", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    expect(Object.keys(workflow.jobs)).toEqual(expect.arrayContaining([
      "local-audit",
      "package-target",
      "aggregate-audit",
      "publish",
    ]));
    expect(workflow.jobs["package-target"].environment).toBe("onepix-release-approval");
    expect(workflow.jobs["package-target"].strategy.matrix.include.map(
      (entry: any) => entry.runtime_target,
    )).toEqual(["darwin-x64", "darwin-arm64", "win32-x64", "linux-x64"]);
    expect(workflow.jobs["aggregate-audit"]).toMatchObject({
      environment: "onepix-release-approval",
      if: "${{ always() }}",
      needs: ["local-audit", "package-target", "real-media"],
    });
    expect(workflow.jobs["aggregate-audit"].steps).toContainEqual(expect.objectContaining({
      name: "Attest aggregate evidence",
      uses: "actions/attest@36051bcae73b7c2a8a6945a48cbf80953c6baa35",
      with: { "subject-path": "trusted/aggregate.json" },
    }));
    expect(workflow.jobs.publish).toMatchObject({
      environment: "onepix-release-approval",
      if: "${{ needs.aggregate-audit.result == 'success' }}",
      needs: ["package-target", "aggregate-audit"],
    });
    expect(workflow.jobs.publish.steps).toContainEqual(expect.objectContaining({
      name: "Verify and publish",
      run: expect.stringContaining("verify-publication"),
    }));
  });
});
