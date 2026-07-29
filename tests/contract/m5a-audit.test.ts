import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { auditM5A, validateM5AEvidence, validateM5APackageOutput, validateTrustedSmokeEvidence } from "../../scripts/m5a-audit.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { M5A_CANONICAL_COMMANDS, canonicalCommandSetSha256 } from "../../scripts/run-m5a-canonical.mjs";

const candidate = "a".repeat(40);
const snapshotHash = "b".repeat(64);
const safeSnapshotId = `m5a_safe_snapshot_${snapshotHash}`;
const generationId = "m5a-generation-11111111-1111-4111-8111-111111111111";
const canonicalBaseMs = Date.parse("2026-07-29T01:00:00.000Z");
const summaryStartedMs = Date.parse("2026-07-29T01:09:59.000Z");
const attemptSpacingMs = 20_000;
const now = new Date("2026-07-29T02:00:00.000Z");
const roots: string[] = [];
const repositoryToolchainPolicy = Object.freeze({
  actionSetupSha: "f40ffcd9367d9f12939873eb1018b921a783ffaa",
  kind: "m5a-repository-toolchain-policy",
  pnpmVersion: "11.7.0",
  schemaVersion: 1,
  workflowSetupCount: 6,
});
const versionOutput = [
  "$ node scripts/m5a-toolchain-policy.mjs",
  JSON.stringify(repositoryToolchainPolicy),
  "",
].join("\n");

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function commandHash(executable: string, args: readonly string[]): string {
  return sha256(JSON.stringify([executable, args]));
}

function runStartedMs(runId: string): number {
  const match = /^repeat-(\d{2})$/u.exec(runId);
  return match === null
    ? canonicalBaseMs
    : summaryStartedMs + 1_000 + (Number(match[1]) - 1) * attemptSpacingMs;
}

function at(runId: string, offsetSeconds: number): string {
  return new Date(runStartedMs(runId) + offsetSeconds * 1_000).toISOString();
}

function commandRecord(index: number, runId: string) {
  const [executable, args] = M5A_CANONICAL_COMMANDS[index] as [
    string,
    readonly string[],
  ];
  const output = `attempt ${runId} command ${index + 1}\n`;
  return {
    command: {
      args,
      commandSha256: commandHash(executable, args),
      completedAt: at(runId, 4 + index * 2),
      executable,
      exitCode: 0,
      externalConnections: 0,
      loopbackConnections: index === 0 ? 4 : 0,
      nestedSessions: index < 2 ? 1 : 0,
      outputSha256: sha256(output),
      startedAt: at(runId, 3 + index * 2),
    },
    output,
  };
}

async function writeAttempt(
  root: string,
  attempt: number | undefined,
  overrides: Record<string, unknown> = {},
) {
  const runId = typeof overrides.runId === "string"
    ? overrides.runId
    : attempt === undefined
      ? "canonical-unique"
      : `repeat-${String(attempt).padStart(2, "0")}`;
  const commandFixtures = M5A_CANONICAL_COMMANDS.map((_entry: unknown, index: number) =>
    commandRecord(index, runId));
  const evidence = [];
  const versionRelativePath = [
    "test-results",
    "m5a",
    candidate,
    "local",
    "runs",
    runId,
    "version.log",
  ].join("/");
  const versionPath = join(root, versionRelativePath);
  await mkdir(dirname(versionPath), { recursive: true });
  await writeFile(versionPath, versionOutput, "utf8");
  for (const [index, fixture] of commandFixtures.entries()) {
    const relativePath = [
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    ].join("/");
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, fixture.output, "utf8");
    evidence.push({ path: relativePath, sha256: sha256(fixture.output) });
  }
  const record = {
    architecture: "arm64",
    candidate,
    canonicalCommandSetSha256: canonicalCommandSetSha256(),
    commands: commandFixtures.map(
      ({ command }: { readonly command: Readonly<Record<string, unknown>> }) =>
        command,
    ),
    completedAt: at(runId, 18),
    dirty: false,
    evidence,
    generationId,
    nodeVersion: "v24.0.0",
    platform: "darwin",
    pnpmVersion: "11.7.0",
    pnpmVersionSource: "repository-policy",
    runId,
    safeSnapshotId,
    safeSnapshotSha256: snapshotHash,
    schemaVersion: 1,
    startedAt: at(runId, 0),
    status: "PASS",
    versionEvidence: {
      path: versionRelativePath,
      sha256: sha256(versionOutput),
    },
    versionProbe: {
      actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
      args: ["scripts/m5a-toolchain-policy.mjs"],
      commandSha256: commandHash("node", ["scripts/m5a-toolchain-policy.mjs"]),
      completedAt: at(runId, 2),
      executable: "node",
      exitCode: 0,
      externalConnections: 0,
      kind: "repository-policy",
      loopbackConnections: 0,
      nestedSessions: 0,
      outputSha256: sha256(versionOutput),
      startedAt: at(runId, 1),
      workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
    },
    ...(attempt === undefined ? {} : { repeatAttempt: attempt }),
    ...overrides,
  };
  const relativePath = attempt === undefined
    ? `test-results/m5a/${candidate}/local/canonical.json`
    : `test-results/m5a/${candidate}/local/attempt-${String(attempt).padStart(2, "0")}.json`;
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  const bytes = `${JSON.stringify(record)}\n`;
  await writeFile(path, bytes, "utf8");
  return {
    attempt,
    candidate,
    commandOutputHashes: evidence.map(({ sha256: digest }) => digest),
    evidenceSha256: sha256(bytes),
    runId,
    status: "PASS",
  };
}

async function writeCompleteEvidence(root: string) {
  await writeAttempt(root, undefined);
  const attempts = [];
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    attempts.push(await writeAttempt(root, attempt));
  }
  const summary = {
    attemptSetSha256: sha256(JSON.stringify(attempts)),
    attempts,
    candidate,
    completedAt: new Date(
      runStartedMs("repeat-20") + 19_000,
    ).toISOString(),
    generationId,
    safeSnapshotId,
    safeSnapshotSha256: snapshotHash,
    schemaVersion: 1,
    startedAt: new Date(summaryStartedMs).toISOString(),
    status: "PASS",
  };
  const path = join(
    root,
    "test-results",
    "m5a",
    candidate,
    "local",
    "repeat-summary.json",
  );
  await writeFile(path, `${JSON.stringify(summary)}\n`, "utf8");
  const generationPath = join(dirname(path), "generation.json");
  await writeFile(generationPath, `${JSON.stringify({
    candidate,
    generationId,
    initializedAt: new Date(canonicalBaseMs - 1_000).toISOString(),
    nextAttempt: 21,
    safeSnapshotId,
    safeSnapshotSha256: snapshotHash,
    schemaVersion: 1,
    status: "COMPLETE",
    updatedAt: new Date(
      runStartedMs("repeat-20") + 20_000,
    ).toISOString(),
  })}\n`, "utf8");
  return { path, summary };
}

async function replaceSummaryAttempt(
  root: string,
  attempt: number,
  replacement: Record<string, unknown>,
) {
  const path = join(
    root,
    "test-results",
    "m5a",
    candidate,
    "local",
    "repeat-summary.json",
  );
  const summary = JSON.parse(await readFile(path, "utf8"));
  summary.attempts[attempt - 1] = replacement;
  summary.attemptSetSha256 = sha256(JSON.stringify(summary.attempts));
  await writeFile(path, `${JSON.stringify(summary)}\n`, "utf8");
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("M5A evidence audit", () => {
  it("accepts one fresh candidate-bound canonical record and exactly 20 unique attempts", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("pass");
    expect(auditM5A({ local: "pass", packageScan: "pass" })).toEqual({
      blockers: [],
      status: "LOCAL_PASS",
    });
  });

  it("ignores files outside the candidate-local evidence directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const decoyRoot = join(root, "unrelated");
    await mkdir(decoyRoot);
    await Promise.all(
      Array.from({ length: 257 }, (_value, index) =>
        writeFile(join(decoyRoot, `decoy-${index}.txt`), "not evidence\n", "utf8")),
    );

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("pass");
  });

  it.each([
    ["dirty", { dirty: true }],
    ["failed", { status: "FAIL" }],
    ["ambient pnpm source", { pnpmVersionSource: "ambient" }],
    ["wrong candidate", { candidate: "c".repeat(40) }],
    ["forged snapshot", { safeSnapshotId: `m5a_safe_snapshot_${"c".repeat(64)}` }],
    ["command drift", {
      commands: M5A_CANONICAL_COMMANDS.map(([executable, args]: [string, string[]], index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 0 ? { args: [...args, "--changed"], executable } : {}),
      })),
    }],
  ])("rejects %s canonical evidence", async (_name, overrides) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    await writeAttempt(root, undefined, overrides);

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects missing output and output hash mismatch", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const missing = join(
      root,
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      "canonical-unique",
      "command-01.log",
    );
    await rm(missing);
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeFile(missing, "tampered\n", "utf8");
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects reused attempts and a summary whose attempt hash binding changed", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    const { path, summary } = await writeCompleteEvidence(root);

    const reused = {
      ...summary,
      attempts: summary.attempts.map((attempt, index) =>
        index === 19 ? { ...attempt, runId: summary.attempts[0]!.runId } : attempt),
    };
    await writeFile(path, `${JSON.stringify({
      ...reused,
      attemptSetSha256: sha256(JSON.stringify(reused.attempts)),
    })}\n`, "utf8");
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeFile(path, `${JSON.stringify({
      ...summary,
      attemptSetSha256: "f".repeat(64),
    })}\n`, "utf8");
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("fails closed for missing or stale evidence and a changed candidate/worktree", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-audit-"));
    roots.push(root);
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("missing");

    await writeCompleteEvidence(root);
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now: new Date("2026-08-01T02:00:00.000Z"),
      safeSnapshotId,
    })).resolves.toBe("invalid");
    expect(auditM5A({ local: "invalid", packageScan: "pass" })).toEqual({
      blockers: ["M5A_LOCAL_EVIDENCE_INVALID"],
      status: "BLOCKED",
    });
    expect(auditM5A({
      candidateClean: false,
      local: "pass",
      packageScan: "pass",
    })).toEqual({
      blockers: ["M5A_CANDIDATE_DIRTY_OR_CHANGED"],
      status: "BLOCKED",
    });
  });

  it("rejects a stale attempt even when canonical and summary timestamps are fresh", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-stale-attempt-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const staleStartedAt = "2026-07-26T00:00:00.000Z";
    const staleCompletedAt = "2026-07-26T00:10:00.000Z";
    const replacement = await writeAttempt(root, 7, {
      commands: M5A_CANONICAL_COMMANDS.map((_entry: unknown, index: number) => ({
        ...commandRecord(index, "repeat-07").command,
        completedAt: staleCompletedAt,
        startedAt: staleStartedAt,
      })),
      completedAt: staleCompletedAt,
      startedAt: staleStartedAt,
      versionProbe: {
        actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
        args: ["scripts/m5a-toolchain-policy.mjs"],
        commandSha256: commandHash("node", ["scripts/m5a-toolchain-policy.mjs"]),
        completedAt: staleCompletedAt,
        executable: "node",
        exitCode: 0,
        externalConnections: 0,
        kind: "repository-policy",
        loopbackConnections: 0,
        nestedSessions: 0,
        outputSha256: sha256(versionOutput),
        startedAt: staleStartedAt,
        workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
      },
    });
    await replaceSummaryAttempt(root, 7, replacement);

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects future and out-of-record command timestamps independently", async () => {
    for (const [name, timestamp] of [
      ["future", "2026-07-29T03:00:00.000Z"],
      ["out-of-record", "2026-07-29T01:30:00.000Z"],
    ] as const) {
      const root = await mkdtemp(join(tmpdir(), `onepix-m5a-${name}-`));
      roots.push(root);
      await writeCompleteEvidence(root);
      const commands = M5A_CANONICAL_COMMANDS.map((_entry: unknown, index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 0
          ? { completedAt: timestamp, startedAt: timestamp }
          : {}),
      }));
      await writeAttempt(root, undefined, { commands });
      await expect(validateM5AEvidence({
        candidate,
        evidenceRoot: root,
        now,
        safeSnapshotId,
      })).resolves.toBe("invalid");
    }
  });

  it("rejects overlapping canonical command intervals", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-command-order-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const commands = M5A_CANONICAL_COMMANDS.map(
      (_entry: unknown, index: number) => ({
        ...commandRecord(index, "canonical-unique").command,
        ...(index === 1
          ? { startedAt: at("canonical-unique", 3) }
          : {}),
      }),
    );
    await writeAttempt(root, undefined, { commands });

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it.each([
    ["equality", at("canonical-unique", 18), "pass"],
    ["overlap", at("canonical-unique", 17), "invalid"],
    ["reversed", at("canonical-unique", -1), "invalid"],
  ])(
    "enforces canonical completion before repeat summary start: %s",
    async (_name, summaryStartedAt, expected) => {
      const root = await mkdtemp(join(tmpdir(), "onepix-m5a-phase-order-"));
      roots.push(root);
      const { path, summary } = await writeCompleteEvidence(root);
      await writeFile(path, `${JSON.stringify({
        ...summary,
        startedAt: summaryStartedAt,
      })}\n`, "utf8");

      await expect(validateM5AEvidence({
        candidate,
        evidenceRoot: root,
        now,
        safeSnapshotId,
      })).resolves.toBe(expected);
    },
  );

  it("rejects overlapping or reversed repeat attempt intervals", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-attempt-order-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const recordRunId = "repeat-02";
    const replacement = await writeAttempt(root, 2, {
      commands: M5A_CANONICAL_COMMANDS.map(
        (_entry: unknown, index: number) => ({
          ...commandRecord(index, recordRunId).command,
          completedAt: at("repeat-01", 4 + index * 2),
          startedAt: at("repeat-01", 3 + index * 2),
        }),
      ),
      completedAt: at("repeat-01", 18),
      startedAt: at("repeat-01", 0),
      versionProbe: {
        actionSetupSha: repositoryToolchainPolicy.actionSetupSha,
        args: ["scripts/m5a-toolchain-policy.mjs"],
        commandSha256: commandHash("node", ["scripts/m5a-toolchain-policy.mjs"]),
        completedAt: at("repeat-01", 2),
        executable: "node",
        exitCode: 0,
        externalConnections: 0,
        kind: "repository-policy",
        loopbackConnections: 0,
        nestedSessions: 0,
        outputSha256: sha256(versionOutput),
        startedAt: at("repeat-01", 1),
        workflowSetupCount: repositoryToolchainPolicy.workflowSetupCount,
      },
    });
    await replaceSummaryAttempt(root, 2, replacement);

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    await writeCompleteEvidence(root);
    const reversed = await writeAttempt(root, 2, {
      completedAt: at(recordRunId, 0),
      startedAt: at(recordRunId, 18),
    });
    await replaceSummaryAttempt(root, 2, reversed);
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("requires the canonical run id to differ from all 20 attempt run ids", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-run-id-set-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    await rm(join(
      root,
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      "canonical-unique",
    ), { recursive: true });
    await writeAttempt(root, undefined, { runId: "repeat-01" });

    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it.each([
    ["extra attempt", "attempt"],
    ["unexpected file", "file"],
    ["stale run directory", "directory"],
  ])("rejects an exact-set violation: %s", async (_name, kind) => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-exact-set-"));
    roots.push(root);
    await writeCompleteEvidence(root);
    const localRoot = join(
      root,
      "test-results",
      "m5a",
      candidate,
      "local",
    );
    if (kind === "attempt") {
      await writeFile(join(localRoot, "attempt-21.json"), "{}\n", "utf8");
    } else if (kind === "file") {
      await writeFile(join(localRoot, "unexpected.txt"), "stale\n", "utf8");
    } else {
      await mkdir(join(localRoot, "runs", "stale-run"));
    }
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("rejects symlinked evidence roots and candidate-local ancestors", async () => {
    const target = await mkdtemp(join(tmpdir(), "onepix-m5a-link-target-"));
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-link-root-"));
    roots.push(target, root);
    await writeCompleteEvidence(target);
    const linkedRoot = join(root, "linked-evidence");
    await symlink(target, linkedRoot);
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: linkedRoot,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");

    const candidateRoot = join(
      root,
      "test-results",
      "m5a",
      candidate,
    );
    await mkdir(candidateRoot, { recursive: true });
    await symlink(
      join(target, "test-results", "m5a", candidate, "local"),
      join(candidateRoot, "local"),
    );
    await expect(validateM5AEvidence({
      candidate,
      evidenceRoot: root,
      now,
      safeSnapshotId,
    })).resolves.toBe("invalid");
  });

  it("fails closed when package output is absent or contains provider test capability", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5a-package-audit-"));
    roots.push(root);
    expect(await validateM5APackageOutput(join(root, "missing"))).toBe("missing");

    const outputRoot = join(root, "out");
    const bundle = join(outputRoot, "main", "index.js");
    await mkdir(dirname(bundle), { recursive: true });
    await writeFile(bundle, "export const production = true;\n", "utf8");
    expect(await validateM5APackageOutput(outputRoot)).toBe("pass");

    await writeFile(
      bundle,
      "export const createTestOnlyProviderHttpGrant = () => undefined;\n",
      "utf8",
    );
    expect(await validateM5APackageOutput(outputRoot)).toBe("invalid");
    expect(auditM5A({ local: "pass", packageScan: "invalid" })).toEqual({
      blockers: ["M5A_PACKAGE_SCAN_INVALID"],
      status: "BLOCKED",
    });
    expect(auditM5A({ local: "pass" })).toEqual({
      blockers: ["M5A_PACKAGE_SCAN_MISSING"],
      status: "BLOCKED",
    });
  });

  it("never accepts skipped, missing-secret, or prompt-bearing smoke as trusted evidence", () => {
    const safe = {
      adapter: "openai-compatible@1.0.0",
      candidate,
      durationMs: 120,
      model: "gpt-4.1-mini",
      phase: "PASS",
      provider: "openai-compatible",
      tokenCounts: { input: 5, output: 1, total: 6 },
    };
    expect(validateTrustedSmokeEvidence(safe, candidate)).toBe(true);
    expect(validateTrustedSmokeEvidence({ ...safe, phase: "SKIPPED" }, candidate)).toBe(false);
    expect(validateTrustedSmokeEvidence({ ...safe, phase: "MISSING_SECRET" }, candidate)).toBe(false);
    expect(validateTrustedSmokeEvidence({ ...safe, prompt: "Return the word ready." }, candidate))
      .toBe(false);
    expect(validateTrustedSmokeEvidence({ ...safe, output: "ready" }, candidate)).toBe(false);
  });
});
