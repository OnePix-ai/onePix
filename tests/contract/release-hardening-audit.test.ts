import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { canonicalJson } from "../../scripts/release/canonical-json.mjs";
import { auditReleaseHardeningEvidence } from "../../scripts/quality/release-hardening/audit.mjs";

const roots: string[] = [];
const candidate = "a".repeat(40);
const now = new Date("2026-08-05T00:00:00.000Z");
const phases = [
  "formatting",
  "typecheck",
  "release-contracts",
  "supply-chain",
  "update-fixture",
  "recovery-drills",
  "paired-performance",
  "long-run-stability",
  "build",
  "package-current",
  "lifecycle-current",
  "production-scan",
];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-release-hardening-audit-"));
  roots.push(root);
  const gatePath = join(root, "test-results", "release-hardening", candidate, "local", "gate.json");
  await mkdir(join(root, "test-results", "release-hardening", candidate, "local"), {
    recursive: true,
  });
  const gate = {
    candidate_sha: candidate,
    local_status: "LOCAL_PASS",
    phases: phases.map((phase) => ({ phase, status: "PASS" })),
    schema_version: 1,
    trusted_status: "TRUSTED_DEFERRED",
  };
  await writeFile(gatePath, `${canonicalJson(gate)}\n`, { mode: 0o600 });
  await utimes(gatePath, now, now);
  return { gatePath, root };
}

describe("Release Hardening local audit", () => {
  it("distinguishes incomplete local evidence from trusted deferral", async () => {
    const { gatePath, root } = await fixture();
    expect(await auditReleaseHardeningEvidence({
      candidateSha: candidate,
      gatePath: join(root, "missing.json"),
      now,
      repositoryRoot: root,
    })).toEqual({
      candidate_sha: candidate,
      local_status: "LOCAL_INCOMPLETE",
      schema_version: 1,
      trusted_status: "TRUSTED_DEFERRED",
    });
    expect(await auditReleaseHardeningEvidence({
      candidateSha: candidate,
      gatePath,
      now,
      repositoryRoot: root,
    })).toEqual({
      candidate_sha: candidate,
      local_status: "LOCAL_PASS",
      schema_version: 1,
      trusted_status: "TRUSTED_DEFERRED",
    });
  });

  it("fails closed on wrong candidate, stale, permissive, or noncanonical evidence", async () => {
    const wrong = await fixture();
    await expect(auditReleaseHardeningEvidence({
      candidateSha: "b".repeat(40),
      gatePath: wrong.gatePath,
      now,
      repositoryRoot: wrong.root,
    })).rejects.toThrow(/candidate/iu);

    const stale = await fixture();
    await utimes(stale.gatePath, new Date("2026-08-03T00:00:00.000Z"), new Date("2026-08-03T00:00:00.000Z"));
    await expect(auditReleaseHardeningEvidence({
      candidateSha: candidate,
      gatePath: stale.gatePath,
      now,
      repositoryRoot: stale.root,
    })).rejects.toThrow(/stale/iu);

    if (process.platform !== "win32") {
      const permissive = await fixture();
      await chmod(permissive.gatePath, 0o644);
      await expect(auditReleaseHardeningEvidence({
        candidateSha: candidate,
        gatePath: permissive.gatePath,
        now,
        repositoryRoot: permissive.root,
      })).rejects.toThrow(/mode|permission/iu);
    }

    const noncanonical = await fixture();
    const parsed = JSON.parse(await readFile(noncanonical.gatePath, "utf8"));
    await writeFile(noncanonical.gatePath, `${JSON.stringify(parsed, null, 2)}\n`, {
      mode: 0o600,
    });
    await utimes(noncanonical.gatePath, now, now);
    await expect(auditReleaseHardeningEvidence({
      candidateSha: candidate,
      gatePath: noncanonical.gatePath,
      now,
      repositoryRoot: noncanonical.root,
    })).rejects.toThrow(/canonical/iu);
  });
});
