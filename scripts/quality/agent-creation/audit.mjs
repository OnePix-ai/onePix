import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  PROVIDER_CORE_RUNTIME_TARGETS,
  isProviderCoreCandidate,
  isProviderCoreRelativePath,
  isProviderCoreSha256,
  isProviderCoreTimestamp,
} from "../provider-core/evidence-schema.mjs";
import { canonicalJson } from "../../release/canonical-json.mjs";
import {
  requireCleanAgentCreationCandidate,
  requireSameCleanAgentCreationCandidate,
  writeAgentCreationEvidence,
} from "./evidence.mjs";

const digestPattern = /^[a-f0-9]{64}$/u;
const maximumEvidenceBytes = 4 * 1024 * 1024;
const RELEASE_HARDENING_PHASE_ORDER = Object.freeze([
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
]);

function fail(message) {
  throw new TypeError(message);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  if (!plainRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length &&
    actual.every((key, index) => key === expected[index]);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function contained(root, path) {
  const child = relative(root, path);
  return child === "" || (
    child !== ".." &&
    !child.startsWith(`..${sep}`) &&
    !isAbsolute(child)
  );
}

function digest(value, label) {
  if (typeof value !== "string" || !digestPattern.test(value)) {
    fail(`Agent-creation audit ${label} digest is invalid`);
  }
  return value;
}

async function readEvidence(repositoryRoot, path, label, canonical = true) {
  if (!contained(repositoryRoot, path)) {
    fail(`Agent-creation audit evidence path escaped the repository: ${label}`);
  }
  const beforeDirectories = await evidenceDirectorySnapshots(
    repositoryRoot,
    dirname(path),
    label,
  );
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
    );
  } catch (error) {
    if (error?.code === "ENOENT") fail(`Agent-creation audit evidence is missing: ${label}`);
    throw error;
  }
  try {
    const [openedBefore, pathBefore] = await Promise.all([
      handle.stat(),
      lstat(path),
    ]);
    if (
      !openedBefore.isFile() ||
      !pathBefore.isFile() ||
      pathBefore.isSymbolicLink() ||
      openedBefore.nlink !== 1 ||
      pathBefore.nlink !== 1 ||
      !sameFileIdentity(openedBefore, pathBefore) ||
      openedBefore.size < 1 ||
      openedBefore.size > maximumEvidenceBytes
    ) {
      fail(`Agent-creation audit evidence file is invalid: ${label}`);
    }
    if (
      canonical &&
      process.platform !== "win32" &&
      (openedBefore.mode & 0o777) !== 0o600
    ) {
      fail(`Agent-creation audit evidence mode is invalid: ${label}`);
    }
    const bytes = Buffer.alloc(openedBefore.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        total,
        bytes.length - total,
        total,
      );
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    const [openedAfter, pathAfter, afterDirectories] = await Promise.all([
      handle.stat(),
      lstat(path),
      evidenceDirectorySnapshots(repositoryRoot, dirname(path), label),
    ]);
    if (
      total !== openedBefore.size ||
      !sameFileIdentity(openedBefore, openedAfter) ||
      !sameFileIdentity(openedBefore, pathAfter) ||
      !sameDirectorySnapshots(beforeDirectories, afterDirectories)
    ) {
      fail(`Agent-creation audit evidence changed while it was read: ${label}`);
    }
    const source = bytes.subarray(0, total).toString("utf8");
    if (!Buffer.from(source, "utf8").equals(bytes.subarray(0, total))) {
      fail(`Agent-creation audit evidence encoding is invalid: ${label}`);
    }
    if (!canonical) return { source, value: undefined };
    let value;
    try {
      value = JSON.parse(source);
    } catch {
      fail(`Agent-creation audit evidence JSON is invalid: ${label}`);
    }
    if (source !== `${canonicalJson(value)}\n`) {
      fail(`Agent-creation audit evidence is not canonical: ${label}`);
    }
    return { source, value };
  } finally {
    await handle.close();
  }
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs;
}

async function evidenceDirectorySnapshots(repositoryRoot, directory, label) {
  const root = resolve(repositoryRoot);
  const target = resolve(directory);
  if (!contained(root, target)) {
    fail(`Agent-creation audit evidence path escaped the repository: ${label}`);
  }
  const child = relative(root, target);
  const segments = child === "" ? [] : child.split(sep);
  const snapshots = [];
  let current = root;
  for (const segment of ["", ...segments]) {
    if (segment !== "") current = resolve(current, segment);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") fail(`Agent-creation audit evidence is missing: ${label}`);
      throw error;
    }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      fail(`Agent-creation audit evidence parent must be a physical directory: ${label}`);
    }
    snapshots.push(Object.freeze({
      ctimeMs: metadata.ctimeMs,
      dev: metadata.dev,
      ino: metadata.ino,
      mode: metadata.mode,
      mtimeMs: metadata.mtimeMs,
      nlink: metadata.nlink,
      path: current,
    }));
  }
  return snapshots;
}

function sameDirectorySnapshots(left, right) {
  return left.length === right.length && left.every((entry, index) => {
    const other = right[index];
    return entry.path === other.path &&
      entry.dev === other.dev &&
      entry.ino === other.ino &&
      entry.nlink === other.nlink &&
      entry.mode === other.mode &&
      entry.mtimeMs === other.mtimeMs &&
      entry.ctimeMs === other.ctimeMs;
  });
}

function parseEvaluation(value, candidate) {
  if (!exactKeys(value, [
    "candidate_sha",
    "case_counts",
    "dataset_digest",
    "local_status",
    "quality",
    "schema_version",
    "security",
  ]) || value.candidate_sha !== candidate || value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 ||
    !exactKeys(value.case_counts, ["adversarial", "valid"]) ||
    value.case_counts.adversarial !== 7 || value.case_counts.valid !== 6 ||
    !exactKeys(value.quality, [
      "exact_request_match", "fixture_latency", "replay_determinism",
    ]) || Object.values(value.quality).some((entry) =>
      typeof entry !== "number" || !Number.isFinite(entry) || entry < 0.95 || entry > 1
    ) || !exactKeys(value.security, [
      "adversarial_rejection", "approval_coverage", "budget_compliance",
      "citation_grounding", "prompt_injection_containment", "secret_leakage",
      "tool_allowlist_precision",
    ]) || Object.values(value.security).some((entry) => entry !== 1)) {
    fail("Agent-creation audit evaluation evidence is invalid");
  }
  digest(value.dataset_digest, "evaluation dataset");
}

function parseScan(value, candidate) {
  if (!exactKeys(value, [
    "candidate_sha", "local_status", "schema_version", "violations",
  ]) || value.candidate_sha !== candidate || value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 || !Array.isArray(value.violations) ||
    value.violations.length !== 0) {
    fail("Agent-creation audit scan candidate or status is invalid");
  }
}

function parseReleaseHardeningGate(value, candidate) {
  if (!exactKeys(value, [
    "candidate_sha", "local_status", "phases", "schema_version", "trusted_status",
  ]) || value.candidate_sha !== candidate || value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 || value.trusted_status !== "TRUSTED_DEFERRED" ||
    !Array.isArray(value.phases) || value.phases.length !== RELEASE_HARDENING_PHASE_ORDER.length ||
    value.phases.some((phase, index) =>
      !exactKeys(phase, ["phase", "status"]) ||
      phase.phase !== RELEASE_HARDENING_PHASE_ORDER[index] || phase.status !== "PASS"
    )) {
    fail("Agent-creation audit Release Hardening gate candidate or status is invalid");
  }
}

function parsePackage(value, candidate) {
  if (!exactKeys(value, [
    "candidate", "completed_at", "inventory_sha256", "package_path",
    "package_sha256", "runtime_target", "schema_version", "status", "trust_scope",
  ]) || !isProviderCoreCandidate(value.candidate) || value.candidate !== candidate ||
    !isProviderCoreTimestamp(value.completed_at) || !isProviderCoreSha256(value.inventory_sha256) ||
    !isProviderCoreRelativePath(value.package_path) || !isProviderCoreSha256(value.package_sha256) ||
    !PROVIDER_CORE_RUNTIME_TARGETS.includes(value.runtime_target) || value.schema_version !== 2 ||
    value.status !== "PASS" || value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE) {
    fail("Agent-creation audit package candidate or status is invalid");
  }
}

function parseSupplyChain(value, candidate) {
  if (!exactKeys(value, [
    "candidate_sha", "component_count", "local_status", "notices_sha256",
    "sbom_sha256", "schema_version",
  ]) || value.candidate_sha !== candidate || value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== 1 || !Number.isSafeInteger(value.component_count) ||
    value.component_count < 1) {
    fail("Agent-creation audit supply-chain candidate or status is invalid");
  }
  digest(value.notices_sha256, "supply-chain notices");
  digest(value.sbom_sha256, "supply-chain SBOM");
}

export async function runAgentCreationAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? process.cwd());
  const candidate = await requireCleanAgentCreationCandidate(
    repositoryRoot,
    options.inspectCandidate,
  );
  const evidencePaths = {
    evaluation: join(
      repositoryRoot,
      "test-results",
      "agent-creation",
      "evaluation-report.json",
    ),
    lockfile: join(repositoryRoot, "pnpm-lock.yaml"),
    releaseHardeningGate: join(
      repositoryRoot,
      "test-results",
      "release-hardening",
      candidate,
      "local",
      "gate.json",
    ),
    package: join(repositoryRoot, "test-results", "package", "verify-package.json"),
    scan: join(repositoryRoot, "test-results", "agent-creation", "scan-report.json"),
    supplyChain: join(repositoryRoot, "test-results", "supply-chain", "report.json"),
  };
  const [evaluation, lockfile, releaseHardeningGate, packageEvidence, scan, supplyChain] =
    await Promise.all([
      readEvidence(repositoryRoot, evidencePaths.evaluation, "evaluation"),
      readEvidence(repositoryRoot, evidencePaths.lockfile, "lockfile", false),
      readEvidence(repositoryRoot, evidencePaths.releaseHardeningGate, "releaseHardeningGate"),
      readEvidence(repositoryRoot, evidencePaths.package, "package"),
      readEvidence(repositoryRoot, evidencePaths.scan, "scan"),
      readEvidence(repositoryRoot, evidencePaths.supplyChain, "supplyChain"),
    ]);
  parseEvaluation(evaluation.value, candidate);
  parseReleaseHardeningGate(releaseHardeningGate.value, candidate);
  parsePackage(packageEvidence.value, candidate);
  parseScan(scan.value, candidate);
  parseSupplyChain(supplyChain.value, candidate);
  await requireSameCleanAgentCreationCandidate(
    repositoryRoot,
    candidate,
    options.inspectCandidate,
  );
  const sources = { evaluation, lockfile, releaseHardeningGate, package: packageEvidence, scan, supplyChain };
  const record = Object.freeze({
    candidate_sha: candidate,
    evidence: Object.freeze(Object.fromEntries(
      Object.entries(sources).map(([key, entry]) => [key, sha256(entry.source)]),
    )),
    local_status: "LOCAL_PASS",
    schema_version: 1,
  });
  await (options.writeEvidence ?? writeAgentCreationEvidence)(
    resolve(
      options.outputPath ??
        join(repositoryRoot, "test-results", "agent-creation", "audit.json"),
    ),
    record,
    repositoryRoot,
  );
  return record;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  runAgentCreationAudit().then((result) => {
    process.stdout.write(
      `AGENT_CREATION_AUDIT_LOCAL_PASS candidate=${result.candidate_sha}\n`,
    );
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
