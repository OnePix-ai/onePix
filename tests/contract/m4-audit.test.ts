import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

// @ts-expect-error The executable Node script intentionally has no declaration file.
import { audit, createTrustedLaneRecord, M4_TRUSTED_LANES, verifyGitHubRunData } from "../../scripts/m4-audit.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const candidate = "a".repeat(40);
const startedAt = "2026-07-28T01:00:00.000Z";
const completedAt = "2026-07-28T01:10:00.000Z";
const now = new Date("2026-07-28T02:00:00.000Z");
const workflowPath = ".github/workflows/desktop-build.yml";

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
    evidence: [],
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
      ref: "refs/pull/2/merge",
      repository: "OnePix-ai/onePix",
      runAttempt: "1",
      runId: "424242",
      runnerEnvironment: "github-hosted",
      workflowRef:
        "OnePix-ai/onePix/.github/workflows/desktop-build.yml@refs/pull/2/merge",
      workflowSha: candidate,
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

function attested(
  record: TrustedRecord,
  overrides: Readonly<Record<string, boolean>> = {},
) {
  return {
    attestationVerified: true,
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

describe("M4 provenance audit", () => {
  it("creates a digest-bound record from the fixed lane definition", () => {
    const reference = trustedRecord("m4-contract");
    const record = createTrustedLaneRecord({
      candidate,
      completedAt,
      evidence: [],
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
      evidence: [],
      lane: "forged-lane",
      provenance: reference.payload.provenance,
      startedAt,
      status: "PASS",
    })).toThrow(/lane/iu);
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
    const wrongCandidate = trustedRecord("m4-contract", {
      candidate: "b".repeat(40),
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

  it("requires the fixed workflow, successful producing job, and every named step", () => {
    const record = trustedRecord("m4-contract");
    const run = {
      conclusion: null,
      event: "pull_request",
      head_repository: { full_name: "OnePix-ai/onePix" },
      head_sha: candidate,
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
      run: { ...run, head_sha: "b".repeat(40) },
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
});

describe("M4 CI contract", () => {
  it("registers the bounded audit command", async () => {
    const packageJson = JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(packageJson.scripts["m4:audit"]).toBe("node scripts/m4-audit.mjs");
  });

  it("defines fixed candidate-bound M4 jobs and a download-only final audit", async () => {
    const workflow = parse(
      await readFile(join(repositoryRoot, workflowPath), "utf8"),
    ) as any;
    expect(Object.keys(workflow.jobs)).toEqual(expect.arrayContaining([
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
      "m4-audit",
    ]));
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
      expect(serialized).toContain("actions/attest@v4");
      expect(serialized).toContain("actions/upload-artifact@v4");
      expect(serialized).toContain("retention-days");
      expect(serialized).not.toMatch(/secrets\./u);
    }

    const finalAudit = workflow.jobs["m4-audit"];
    expect(finalAudit.if).toBe("always()");
    expect(finalAudit.needs).toEqual([
      "package",
      "m4-contract",
      "m4-repeat",
      "m4-quick-create",
      "m4-package-smoke",
    ]);
    expect(JSON.stringify(finalAudit)).toContain("actions/download-artifact@v4");
    const downloads = finalAudit.steps.filter(
      (step: any) => step.uses === "actions/download-artifact@v4",
    );
    expect(downloads).toHaveLength(2);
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
