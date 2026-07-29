import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const startedAt = "2026-07-29T01:00:00.000Z";
const completedAt = "2026-07-29T01:10:00.000Z";
const now = new Date("2026-07-29T02:00:00.000Z");
const roots: string[] = [];

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function commandHash(executable: string, args: readonly string[]): string {
  return sha256(JSON.stringify([executable, args]));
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
      completedAt,
      executable,
      exitCode: 0,
      externalConnections: 0,
      loopbackConnections: index === 0 ? 4 : 0,
      outputSha256: sha256(output),
      startedAt,
    },
    output,
  };
}

async function writeAttempt(
  root: string,
  attempt: number | undefined,
  overrides: Record<string, unknown> = {},
) {
  const runId = attempt === undefined
    ? "canonical-unique"
    : `repeat-${String(attempt).padStart(2, "0")}`;
  const commandFixtures = M5A_CANONICAL_COMMANDS.map((_entry: unknown, index: number) =>
    commandRecord(index, runId));
  const evidence = [];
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
    completedAt,
    dirty: false,
    evidence,
    nodeVersion: "v24.0.0",
    platform: "darwin",
    pnpmVersion: "11.7.0",
    runId,
    safeSnapshotId,
    safeSnapshotSha256: snapshotHash,
    schemaVersion: 1,
    startedAt,
    status: "PASS",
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
    completedAt,
    schemaVersion: 1,
    startedAt,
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
  return { path, summary };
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
