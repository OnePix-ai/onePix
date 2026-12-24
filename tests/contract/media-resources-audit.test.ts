import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { reviewedBuildScripts } from "../support/workspace-builds.js";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { generateMediaResourcesAudit, MEDIA_RESOURCES_AUDIT_GATES, verifyGitHubAttestation as verifyMediaResourcesGitHubAttestation, verifyGitHubRunData } from "../../scripts/quality/media-resources/audit.mjs";

const candidate = "f".repeat(40);
const sourceSha = "a".repeat(40);
const workflowSha = "b".repeat(40);
const sourceRef = "refs/pull/2/merge";
const workflowRevisionRef = "refs/heads/main";
const completedAt = "2026-07-22T06:00:01.000Z";
const startedAt = "2026-07-22T06:00:00.000Z";
const auditNow = new Date("2026-07-22T07:00:00.000Z");
const roots: string[] = [];
const auditGates = MEDIA_RESOURCES_AUDIT_GATES as readonly {
  readonly command: string;
  readonly dod: string;
  readonly id: string;
  readonly target: string;
}[];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function repositoryFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-media-resources-audit-"));
  roots.push(root);
  await writeFile(
    join(root, "pnpm-workspace.yaml"),
    JSON.stringify({ allowBuilds: reviewedBuildScripts }),
    "utf8",
  );
  return root;
}

function sha256(bytes: string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function evidenceLog(
  gate: (typeof auditGates)[number],
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const outputText = `verified:${gate.id}\n`;
  const visual = gate.id === "visual-windows";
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
      job: visual ? "visual" : "package",
      jobName: visual ? "Windows visual comparison" : "macOS x64",
      kind: "github-actions-oidc",
      repository: "OnePix-ai/onePix",
      runAttempt: "1",
      runId: "4242",
      runnerEnvironment: "github-hosted",
      sourceRef,
      sourceSha,
      workflowRef: visual
        ? `OnePix-ai/onePix/.github/workflows/media-resources-visual-windows.yml@${workflowRevisionRef}`
        : `OnePix-ai/onePix/.github/workflows/desktop-build.yml@${workflowRevisionRef}`,
      workflowSha,
    },
    schemaVersion: 1,
    startedAt,
    target: gate.target,
    ...overrides,
  };
}

async function writeCompleteEvidence(
  root: string,
  overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
): Promise<string> {
  const evidenceDirectory = join(root, "test-results", "media-resources");
  await mkdir(evidenceDirectory, { recursive: true });
  for (const gate of auditGates) {
    await writeFile(
      join(evidenceDirectory, `${gate.id}.json`),
      `${JSON.stringify(evidenceLog(gate, overrides[gate.id]), null, 2)}\n`,
      "utf8",
    );
  }
  return evidenceDirectory;
}

function auditOptions(
  root: string,
  evidencePath: string,
  verifyEvidence: (value: unknown) => Promise<boolean> = async () => true,
) {
  return {
    evidencePath,
    expectedCandidate: candidate,
    now: auditNow,
    repositoryRoot: root,
    verifyEvidence,
  };
}

function attestationCertificate(
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const buildSignerURI =
    "https://github.com/OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/main";
  return {
    buildSignerDigest: "b".repeat(40),
    buildSignerURI,
    buildTrigger: "pull_request",
    githubWorkflowRef: "refs/pull/2/merge",
    githubWorkflowName: "Desktop package evidence",
    githubWorkflowRepository: "OnePix-ai/onePix",
    githubWorkflowSHA: "a".repeat(40),
    githubWorkflowTrigger: "pull_request",
    issuer: "https://token.actions.githubusercontent.com",
    runInvocationURI:
      "https://github.com/OnePix-ai/onePix/actions/runs/4242/attempts/1",
    runnerEnvironment: "github-hosted",
    sourceRepositoryDigest: "a".repeat(40),
    sourceRepositoryRef: "refs/pull/2/merge",
    sourceRepositoryURI: "https://github.com/OnePix-ai/onePix",
    subjectAlternativeName: buildSignerURI,
    ...overrides,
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

describe("Media resources completion audit", () => {
  it("requires one self-contained compatibility contract gate", () => {
    expect(auditGates).toContainEqual({
      command: "pnpm test:compatibility",
      dod: "9",
      id: "compatibility-contracts",
      target: "local",
    });
    expect(auditGates.map(({ id }) => id)).not.toContain("python-characterization");
    expect(auditGates.map(({ id }) => id)).not.toContain("python-ruff");
  });

  it("reports missing evidence without manufacturing technical completion", async () => {
    const root = await repositoryFixture();
    const report = await generateMediaResourcesAudit(auditOptions(
      root,
      join(root, "test-results", "media-resources-missing"),
    ));

    expect(report).toContain("TECHNICAL_INCOMPLETE");
    expect(report).toContain("BLOCKED_FOR_RELEASE");
    expect(report).toContain("| MISSING |");
  });

  it("refuses self-reported success without a trusted attestation", async () => {
    const root = await repositoryFixture();
    const evidencePath = await writeCompleteEvidence(root);
    const report = await generateMediaResourcesAudit({
      ...auditOptions(root, evidencePath),
      verifyEvidence: undefined,
    });

    expect(report).toContain("TECHNICAL_INCOMPLETE");
    expect(report.match(/\| UNVERIFIED \|/gu)?.length).toBe(auditGates.length);
  });

  it("emits byte-identical completion only from independently attested evidence", async () => {
    const root = await repositoryFixture();
    const evidencePath = await writeCompleteEvidence(root);
    const verifiedIds: string[] = [];
    const options = auditOptions(root, evidencePath, async (value) => {
      verifiedIds.push((value as { gate: { id: string } }).gate.id);
      return true;
    });

    const first = await generateMediaResourcesAudit(options);
    verifiedIds.splice(0);
    const second = await generateMediaResourcesAudit(options);

    expect(first).toBe(second);
    expect(first).not.toMatch(/\n\n$/u);
    expect(first).toContain("TECHNICAL_COMPLETE");
    expect(first).toContain("BLOCKED_FOR_RELEASE");
    expect(first).toContain(completedAt);
    expect(first.match(/\| PASS \|/gu)?.length).toBe(auditGates.length + 1);
    expect(verifiedIds.sort()).toEqual(auditGates.map((gate) => gate.id).sort());
  });

  it("fails closed for forged output, candidate drift, stale, and future evidence", async () => {
    const root = await repositoryFixture();
    const forged = await writeCompleteEvidence(root, {
      "test-media-resources": { outputText: "forged\n" },
    });
    expect(await generateMediaResourcesAudit(auditOptions(root, forged))).toMatch(
      /test-media-resources[^\n]+\| INVALID \|/u,
    );

    const drifted = await writeCompleteEvidence(root, {
      "package-win32-x64": { candidate: "0".repeat(40) },
    });
    expect(await generateMediaResourcesAudit(auditOptions(root, drifted))).toMatch(
      /package-win32-x64[^\n]+\| INVALID \|/u,
    );

    const stale = await writeCompleteEvidence(root, Object.fromEntries(
      auditGates.map((gate) => [gate.id, {
        completedAt: "2026-07-20T06:00:01.000Z",
        startedAt: "2026-07-20T06:00:00.000Z",
      }]),
    ));
    expect(await generateMediaResourcesAudit(auditOptions(root, stale))).toContain(
      "TECHNICAL_INCOMPLETE",
    );

    const future = await writeCompleteEvidence(root, {
      check: {
        completedAt: "2026-07-23T06:00:01.000Z",
        startedAt: "2026-07-23T06:00:00.000Z",
      },
    });
    expect(await generateMediaResourcesAudit(auditOptions(root, future))).toMatch(
      /check[^\n]+\| INVALID \|/u,
    );
  });

  it("requires GitHub provenance and a successful attestation for every gate", async () => {
    const root = await repositoryFixture();
    const evidencePath = await writeCompleteEvidence(root, {
      "package-win32-x64": {
        provenance: { kind: "local", repository: "OnePix-ai/onePix" },
      },
    });
    const localReport = await generateMediaResourcesAudit(auditOptions(root, evidencePath));
    expect(localReport).toMatch(/package-win32-x64[^\n]+\| UNVERIFIED \|/u);

    const unattestedReport = await generateMediaResourcesAudit(auditOptions(
      root,
      await writeCompleteEvidence(root),
      async ({ gate }: any) => gate.id !== "test-media-resources",
    ));
    expect(unattestedReport).toMatch(/test-media-resources[^\n]+\| UNVERIFIED \|/u);
    expect(unattestedReport).toContain("TECHNICAL_INCOMPLETE");
  });

  it("rejects non-OIDC, self-hosted, and wrong-candidate workflow claims", async () => {
    const root = await repositoryFixture();
    for (const provenance of [
      {
        ...(evidenceLog(auditGates[0]!).provenance as object),
        kind: "github-actions",
      },
      {
        ...(evidenceLog(auditGates[0]!).provenance as object),
        runnerEnvironment: "self-hosted",
      },
      {
        ...(evidenceLog(auditGates[0]!).provenance as object),
        sourceSha: "not-a-sha",
      },
      {
        ...(evidenceLog(auditGates[0]!).provenance as object),
        workflowSha: "not-a-sha",
      },
    ]) {
      const evidencePath = await writeCompleteEvidence(root, {
        check: { provenance },
      });
      expect(await generateMediaResourcesAudit(auditOptions(root, evidencePath))).toMatch(
        /check[^\n]+\| INVALID \|/u,
      );
    }
  });

  it("trusts only exact same-run or completed PR states with a successful gate step", () => {
    const gate = auditGates.find((value) => value.id === "check")!;
    const record = evidenceLog(gate) as any;
    const run = {
      conclusion: "success",
      event: "pull_request",
      head_branch: "codex/deterministic-core",
      head_repository: { full_name: "OnePix-ai/onePix" },
      head_sha: candidate,
      id: 4242,
      path: ".github/workflows/desktop-build.yml",
      run_attempt: 1,
      status: "completed",
    };
    const jobs = {
      jobs: [{
        completed_at: "2026-07-22T06:01:00.000Z",
        conclusion: "success",
        name: "macOS x64",
        started_at: "2026-07-22T05:59:00.000Z",
        status: "completed",
        steps: [{
          completed_at: "2026-07-22T06:00:30.000Z",
          conclusion: "success",
          name: "Media resources gate: check",
          started_at: "2026-07-22T05:59:30.000Z",
          status: "completed",
        }],
      }],
    };

    expect(verifyGitHubRunData({ gate, jobs, record, run })).toBe(true);
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record,
      run: { ...run, conclusion: null, status: "in_progress" },
    })).toBe(true);
    for (const [status, conclusion] of [
      ["in_progress", "success"],
      ["in_progress", "failure"],
      ["completed", null],
      ["completed", "failure"],
      ["queued", null],
    ]) {
      expect(verifyGitHubRunData({
        gate,
        jobs,
        record,
        run: { ...run, conclusion, status },
      })).toBe(false);
    }
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record,
      run: { ...run, event: "push" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record,
      run: { ...run, head_sha: sourceSha },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record,
      run: { ...run, id: 9999 },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record: {
        ...record,
        provenance: {
          ...record.provenance,
          workflowRef:
            "OnePix-ai/onePix/.github/workflows/forged.yml@refs/heads/main",
        },
      },
      run,
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs,
      record,
      run: { ...run, head_repository: { full_name: "fork/onePix" } },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs: {
        jobs: [{ ...jobs.jobs[0], conclusion: "failure" }],
      },
      record,
      run,
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs: {
        jobs: [{
          ...jobs.jobs[0],
          conclusion: null,
          status: "in_progress",
        }],
      },
      record,
      run: { ...run, conclusion: null, status: "in_progress" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs: {
        jobs: [{
          ...jobs.jobs[0],
          steps: [{
            ...jobs.jobs[0]!.steps[0]!,
            conclusion: null,
            status: "in_progress",
          }],
        }],
      },
      record,
      run: { ...run, conclusion: null, status: "in_progress" },
    })).toBe(false);
    expect(verifyGitHubRunData({
      gate,
      jobs: {
        jobs: [{
          ...jobs.jobs[0],
          steps: [{
            ...jobs.jobs[0]!.steps[0]!,
            completed_at: "2026-07-22T06:31:00.000Z",
            started_at: "2026-07-22T06:30:00.000Z",
          }],
        }],
      },
      record,
      run,
    })).toBe(false);
  });

  it("cross-binds one immutable Media resources certificate to every provenance identity", async () => {
    const gate = auditGates.find((value) => value.id === "check")!;
    const record = evidenceLog(gate) as any;
    const certificate = attestationCertificate();
    const calls: string[][] = [];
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
    expect(await verifyMediaResourcesGitHubAttestation({
      execute,
      filePath: "/trusted/check.json",
      gate,
      record,
    })).toBe(true);
    expect(calls[0]).toEqual(expect.arrayContaining([
      "--signer-workflow",
      "OnePix-ai/onePix/.github/workflows/desktop-build.yml",
      "--signer-digest",
      workflowSha,
      "--source-digest",
      sourceSha,
      "--source-ref",
      sourceRef,
    ]));

    const visualGate = auditGates.find(
      (value) => value.id === "visual-windows",
    )!;
    const visualRecord = evidenceLog(visualGate) as any;
    const visualBuildSignerURI =
      "https://github.com/OnePix-ai/onePix/.github/workflows/media-resources-visual-windows.yml@refs/heads/main";
    expect(await verifyMediaResourcesGitHubAttestation({
      execute: async () => ({
        stdout: attestationJson([attestationCertificate({
          buildSignerURI: visualBuildSignerURI,
          githubWorkflowName: "Windows template visual evidence",
          subjectAlternativeName: visualBuildSignerURI,
        })]),
      }),
      filePath: "/trusted/visual-windows.json",
      gate: visualGate,
      record: visualRecord,
    })).toBe(true);

    for (const provenance of [
      { ...record.provenance, sourceSha: candidate },
      { ...record.provenance, workflowSha: sourceSha },
      { ...record.provenance, sourceRef: workflowRevisionRef },
    ]) {
      expect(await verifyMediaResourcesGitHubAttestation({
        execute,
        filePath: "/trusted/check.json",
        gate,
        record: { ...record, provenance },
      })).toBe(false);
    }
  });

  it("rejects Media resources attestation identities not cross-bound in one certificate", async () => {
    const gate = auditGates.find((value) => value.id === "check")!;
    const record = evidenceLog(gate) as any;
    const certificate = attestationCertificate();
    const verify = (
      currentRecord: Record<string, unknown>,
      certificates: readonly unknown[] = [certificate],
    ) =>
      verifyMediaResourcesGitHubAttestation({
        execute: async () => ({ stdout: attestationJson(certificates) }),
        filePath: "/trusted/check.json",
        gate,
        record: currentRecord,
      });

    for (const provenance of [
      {
        ...record.provenance,
        workflowRef:
          "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/heads/release",
      },
      { ...record.provenance, runId: "989898" },
      { ...record.provenance, runAttempt: "2" },
      {
        ...record.provenance,
        eventName: "push",
        sourceRef: "refs/heads/main",
      },
    ]) {
      expect(await verify({ ...record, provenance })).toBe(false);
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

  it("rejects malformed or missing Media resources verification certificates", async () => {
    const gate = auditGates.find((value) => value.id === "check")!;
    const record = evidenceLog(gate) as any;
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
      expect(await verifyMediaResourcesGitHubAttestation({
        execute: async () => ({ stdout }),
        filePath: "/trusted/check.json",
        gate,
        record,
      })).toBe(false);
    }
  });

  it("cannot convert the release blocker with a caller option or environment variable", async () => {
    const root = await repositoryFixture();
    const evidencePath = await writeCompleteEvidence(root);
    const report = await generateMediaResourcesAudit({
      ...auditOptions(root, evidencePath),
      releaseApproved: true,
    });

    expect(report).toContain("BLOCKED_FOR_RELEASE");
    expect(report).not.toContain("APPROVED_FOR_RELEASE");
  });
});
