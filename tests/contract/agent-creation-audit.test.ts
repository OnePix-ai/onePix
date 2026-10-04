import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runAgentCreationAudit } from "../../scripts/quality/agent-creation/audit.mjs";

const roots: string[] = [];
const candidate = "a".repeat(40);
const digest = "b".repeat(64);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "onepix-agent-creation-audit-"));
  roots.push(root);
  await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await writeJson(join(root, "test-results", "agent-creation", "evaluation-report.json"), {
    candidate_sha: candidate,
    case_counts: { adversarial: 7, valid: 6 },
    dataset_digest: digest,
    local_status: "LOCAL_PASS",
    quality: {
      exact_request_match: 1,
      fixture_latency: 1,
      replay_determinism: 1,
    },
    schema_version: 1,
    security: {
      adversarial_rejection: 1,
      approval_coverage: 1,
      budget_compliance: 1,
      citation_grounding: 1,
      prompt_injection_containment: 1,
      secret_leakage: 1,
      tool_allowlist_precision: 1,
    },
  });
  await writeJson(join(root, "test-results", "agent-creation", "scan-report.json"), {
    candidate_sha: candidate,
    local_status: "LOCAL_PASS",
    schema_version: 1,
    violations: [],
  });
  await writeJson(join(root, "test-results", "release-hardening", candidate, "local", "gate.json"), {
    candidate_sha: candidate,
    local_status: "LOCAL_PASS",
    phases: [
      "formatting", "typecheck", "release-contracts", "supply-chain",
      "update-fixture", "recovery-drills", "paired-performance",
      "long-run-stability", "build", "package-current", "lifecycle-current",
      "production-scan",
    ].map((phase) => ({ phase, status: "PASS" })),
    schema_version: 1,
    trusted_status: "TRUSTED_DEFERRED",
  });
  await writeJson(join(root, "test-results", "package", "verify-package.json"), {
    candidate,
    completed_at: "2026-08-11T00:00:00.000Z",
    inventory_sha256: digest,
    package_path: "release/mac/onePix.app/Contents/Resources/app.asar",
    package_sha256: digest,
    runtime_target: "darwin-x64",
    schema_version: 2,
    status: "PASS",
    trust_scope: "local-controlled-checkout-v1",
  });
  await writeJson(join(root, "test-results", "supply-chain", "report.json"), {
    candidate_sha: candidate,
    component_count: 238,
    local_status: "LOCAL_PASS",
    notices_sha256: digest,
    sbom_sha256: digest,
    schema_version: 1,
  });
  return root;
}

describe("agent-creation final local audit", () => {
  it("validates and binds every candidate-owned evidence record", async () => {
    const root = await fixture();
    const result = await runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    });

    expect(result).toMatchObject({
      candidate_sha: candidate,
      local_status: "LOCAL_PASS",
      schema_version: 1,
    });
    expect(Object.keys(result.evidence).sort()).toEqual([
      "evaluation", "lockfile", "package", "releaseHardeningGate", "scan", "supplyChain",
    ]);
    expect(result.evidence.lockfile).toBe(createHash("sha256")
      .update("lockfileVersion: '9.0'\n")
      .digest("hex"));
    const outputPath = join(root, "test-results", "agent-creation", "audit.json");
    expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual(result);
    if (process.platform !== "win32") {
      expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
    }
  });

  it("rejects dirty candidates and mismatched or missing evidence", async () => {
    const root = await fixture();
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: false }),
      repositoryRoot: root,
    })).rejects.toThrow(/clean/iu);

    const scanPath = join(root, "test-results", "agent-creation", "scan-report.json");
    const scan = JSON.parse(await readFile(scanPath, "utf8"));
    await writeJson(scanPath, { ...scan, candidate_sha: "c".repeat(40) });
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    })).rejects.toThrow(/scan|candidate/iu);

    await rm(scanPath);
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    })).rejects.toThrow(/missing.*scan/iu);
  });

  it("rejects package evidence weaker than the producer schema", async () => {
    const root = await fixture();
    const packagePath = join(root, "test-results", "package", "verify-package.json");
    const record = JSON.parse(await readFile(packagePath, "utf8"));
    await writeJson(packagePath, {
      ...record,
      completed_at: "0",
      package_path: "../../outside.asar",
    });
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    })).rejects.toThrow(/package/iu);
  });

  it("rejects separator-collision keys in nested metrics", async () => {
    const root = await fixture();
    const evaluationPath = join(root, "test-results", "agent-creation", "evaluation-report.json");
    const record = JSON.parse(await readFile(evaluationPath, "utf8"));
    await writeJson(evaluationPath, {
      ...record,
      quality: {
        "exact_request_match\nfixture_latency\nreplay_determinism": 1,
      },
    });
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    })).rejects.toThrow(/evaluation/iu);
  });

  it("rejects evidence reached through a parent symlink", async () => {
    if (process.platform === "win32") return;
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "onepix-agent-creation-audit-outside-"));
    roots.push(outside);
    const testResults = join(root, "test-results");
    const moved = join(outside, "test-results");
    await rename(testResults, moved);
    await symlink(moved, testResults, "dir");
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({ candidate, clean: true }),
      repositoryRoot: root,
    })).rejects.toThrow(/symlink|directory|evidence/iu);
  });

  it("rechecks the clean candidate before writing the audit", async () => {
    const root = await fixture();
    let inspections = 0;
    let writes = 0;
    await expect(runAgentCreationAudit({
      inspectCandidate: async () => ({
        candidate,
        clean: inspections++ === 0,
      }),
      repositoryRoot: root,
      writeEvidence: async () => {
        writes += 1;
      },
    })).rejects.toThrow(/candidate|clean/iu);
    expect(inspections).toBe(2);
    expect(writes).toBe(0);
  });
});
