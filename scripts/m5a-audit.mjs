import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  M5A_CANONICAL_COMMANDS,
  canonicalCommandSetSha256,
  commandSha256,
  safeSnapshotIdentity,
} from "./run-m5a-canonical.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const sha256Pattern = /^[a-f0-9]{64}$/u;
const candidatePattern = /^[a-f0-9]{40}$/u;
const maxEvidenceAgeMs = 24 * 60 * 60 * 1_000;
const maxFileBytes = 16 * 1024 * 1024;
const maxFiles = 256;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function exactKeys(value, expected) {
  return (
    value !== null &&
    typeof value === "object" &&
    JSON.stringify(Object.keys(value).sort()) ===
      JSON.stringify([...expected].sort())
  );
}

function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

async function collectFiles(root, directory = root, files = []) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "ENOENT") {
      return files;
    }
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      throw new Error("M5A evidence cannot contain symbolic links");
    }
    if (metadata.isDirectory()) {
      await collectFiles(root, path, files);
      continue;
    }
    if (!metadata.isFile() || metadata.size > maxFileBytes) {
      throw new Error("M5A evidence file is invalid");
    }
    files.push({ path, relativePath: relative(root, path).replaceAll("\\", "/") });
    if (files.length > maxFiles) {
      throw new Error("M5A evidence contains too many files");
    }
  }
  return files;
}

function uniqueFile(files, expected) {
  const matches = files.filter(({ relativePath }) =>
    relativePath === expected || relativePath.endsWith(`/${expected}`));
  if (matches.length !== 1) {
    throw new Error(`Expected one M5A evidence file for ${expected}`);
  }
  return matches[0].path;
}

async function regularBytes(path) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maxFileBytes) {
    throw new Error(`M5A evidence file is invalid: ${path}`);
  }
  return readFile(path);
}

function canonicalKeys(repeat) {
  return [
    "architecture",
    "candidate",
    "canonicalCommandSetSha256",
    "commands",
    "completedAt",
    "dirty",
    "evidence",
    "nodeVersion",
    "platform",
    "pnpmVersion",
    "runId",
    "safeSnapshotId",
    "safeSnapshotSha256",
    "schemaVersion",
    "startedAt",
    "status",
    ...(repeat ? ["repeatAttempt"] : []),
  ];
}

async function validateCanonicalRecord({
  bytes,
  candidate,
  expectedAttempt,
  files,
  safeSnapshotId,
}) {
  const record = JSON.parse(bytes.toString("utf8"));
  if (
    !exactKeys(record, canonicalKeys(expectedAttempt !== undefined)) ||
    record.schemaVersion !== 1 ||
    record.candidate !== candidate ||
    record.canonicalCommandSetSha256 !== canonicalCommandSetSha256() ||
    record.dirty !== false ||
    record.status !== "PASS" ||
    record.safeSnapshotId !== safeSnapshotId ||
    !sha256Pattern.test(record.safeSnapshotSha256) ||
    record.safeSnapshotId !== `m5a_safe_snapshot_${record.safeSnapshotSha256}` ||
    (expectedAttempt !== undefined && record.repeatAttempt !== expectedAttempt) ||
    typeof record.runId !== "string" ||
    !/^[A-Za-z0-9._-]{8,160}$/u.test(record.runId) ||
    typeof record.architecture !== "string" ||
    typeof record.platform !== "string" ||
    typeof record.nodeVersion !== "string" ||
    typeof record.pnpmVersion !== "string" ||
    !validTimestamp(record.startedAt) ||
    !validTimestamp(record.completedAt) ||
    Date.parse(record.completedAt) < Date.parse(record.startedAt) ||
    !Array.isArray(record.commands) ||
    !Array.isArray(record.evidence) ||
    record.commands.length !== M5A_CANONICAL_COMMANDS.length ||
    record.evidence.length !== M5A_CANONICAL_COMMANDS.length
  ) {
    throw new Error("M5A canonical evidence is invalid");
  }
  const commandOutputHashes = [];
  for (const [index, [executable, args]] of M5A_CANONICAL_COMMANDS.entries()) {
    const command = record.commands[index];
    if (
      !exactKeys(command, [
        "args",
        "commandSha256",
        "completedAt",
        "executable",
        "exitCode",
        "externalConnections",
        "loopbackConnections",
        "outputSha256",
        "startedAt",
      ]) ||
      command.executable !== executable ||
      JSON.stringify(command.args) !== JSON.stringify(args) ||
      command.commandSha256 !== commandSha256(executable, args) ||
      command.exitCode !== 0 ||
      command.externalConnections !== 0 ||
      !Number.isSafeInteger(command.loopbackConnections) ||
      command.loopbackConnections < 0 ||
      !sha256Pattern.test(command.outputSha256) ||
      !validTimestamp(command.startedAt) ||
      !validTimestamp(command.completedAt) ||
      Date.parse(command.completedAt) < Date.parse(command.startedAt)
    ) {
      throw new Error(`M5A command ${index + 1} evidence is invalid`);
    }
    const expectedPath = [
      "test-results",
      "m5a",
      candidate,
      "local",
      "runs",
      record.runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    ].join("/");
    const evidence = record.evidence[index];
    if (
      !exactKeys(evidence, ["path", "sha256"]) ||
      evidence.path !== expectedPath ||
      evidence.sha256 !== command.outputSha256
    ) {
      throw new Error(`M5A command ${index + 1} output binding is invalid`);
    }
    const output = await regularBytes(uniqueFile(files, expectedPath));
    const digest = sha256(output);
    if (digest !== evidence.sha256) {
      throw new Error(`M5A command ${index + 1} output hash mismatch`);
    }
    commandOutputHashes.push(digest);
  }
  return {
    commandOutputHashes,
    completedAt: record.completedAt,
    evidenceSha256: sha256(bytes),
    runId: record.runId,
  };
}

async function validateRepeatSummary({
  bytes,
  candidate,
  files,
  safeSnapshotId,
}) {
  const summary = JSON.parse(bytes.toString("utf8"));
  if (
    !exactKeys(summary, [
      "attemptSetSha256",
      "attempts",
      "candidate",
      "completedAt",
      "schemaVersion",
      "startedAt",
      "status",
    ]) ||
    summary.schemaVersion !== 1 ||
    summary.candidate !== candidate ||
    summary.status !== "PASS" ||
    !validTimestamp(summary.startedAt) ||
    !validTimestamp(summary.completedAt) ||
    Date.parse(summary.completedAt) < Date.parse(summary.startedAt) ||
    !Array.isArray(summary.attempts) ||
    summary.attempts.length !== 20 ||
    summary.attemptSetSha256 !== sha256(JSON.stringify(summary.attempts))
  ) {
    throw new Error("M5A repeat summary is invalid");
  }
  const runIds = new Set();
  for (let index = 0; index < 20; index += 1) {
    const expectedAttempt = index + 1;
    const entry = summary.attempts[index];
    if (
      !exactKeys(entry, [
        "attempt",
        "candidate",
        "commandOutputHashes",
        "evidenceSha256",
        "runId",
        "status",
      ]) ||
      entry.attempt !== expectedAttempt ||
      entry.candidate !== candidate ||
      entry.status !== "PASS" ||
      typeof entry.runId !== "string" ||
      runIds.has(entry.runId) ||
      !sha256Pattern.test(entry.evidenceSha256) ||
      !Array.isArray(entry.commandOutputHashes) ||
      entry.commandOutputHashes.length !== M5A_CANONICAL_COMMANDS.length ||
      entry.commandOutputHashes.some((digest) => !sha256Pattern.test(digest))
    ) {
      throw new Error("M5A repeat attempt summary is invalid");
    }
    runIds.add(entry.runId);
    const attemptPath = [
      "test-results",
      "m5a",
      candidate,
      "local",
      `attempt-${String(expectedAttempt).padStart(2, "0")}.json`,
    ].join("/");
    const attemptBytes = await regularBytes(uniqueFile(files, attemptPath));
    const attempt = await validateCanonicalRecord({
      bytes: attemptBytes,
      candidate,
      expectedAttempt,
      files,
      safeSnapshotId,
    });
    if (
      attempt.runId !== entry.runId ||
      attempt.evidenceSha256 !== entry.evidenceSha256 ||
      JSON.stringify(attempt.commandOutputHashes) !==
        JSON.stringify(entry.commandOutputHashes)
    ) {
      throw new Error("M5A repeat attempt hash binding is invalid");
    }
  }
  return summary;
}

export async function validateM5AEvidence(options) {
  let topLevelEvidencePresent = false;
  try {
    const { candidate, evidenceRoot, safeSnapshotId } = options;
    if (!candidatePattern.test(candidate)) return "invalid";
    const prefix = `test-results/m5a/${candidate}/local`;
    const files = await collectFiles(
      evidenceRoot,
      join(evidenceRoot, ...prefix.split("/")),
    );
    const canonicalPath = uniqueFile(files, `${prefix}/canonical.json`);
    const summaryPath = uniqueFile(files, `${prefix}/repeat-summary.json`);
    topLevelEvidencePresent = true;
    const canonicalBytes = await regularBytes(canonicalPath);
    const canonical = await validateCanonicalRecord({
      bytes: canonicalBytes,
      candidate,
      files,
      safeSnapshotId,
    });
    const summaryBytes = await regularBytes(summaryPath);
    const summary = await validateRepeatSummary({
      bytes: summaryBytes,
      candidate,
      files,
      safeSnapshotId,
    });
    const latest = Math.max(
      Date.parse(canonical.completedAt),
      Date.parse(summary.completedAt),
    );
    const now = options.now instanceof Date ? options.now : new Date();
    if (
      latest > now.getTime() + 5 * 60 * 1_000 ||
      now.getTime() - latest > maxEvidenceAgeMs
    ) {
      return "invalid";
    }
    return "pass";
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Expected one M5A evidence file for") &&
      !topLevelEvidencePresent
    ) {
      return "missing";
    }
    return "invalid";
  }
}

export function validateTrustedSmokeEvidence(value, candidate) {
  return (
    exactKeys(value, [
      "adapter",
      "candidate",
      "durationMs",
      "model",
      "phase",
      "provider",
      "tokenCounts",
    ]) &&
    value.candidate === candidate &&
    value.phase === "PASS" &&
    typeof value.adapter === "string" &&
    typeof value.model === "string" &&
    typeof value.provider === "string" &&
    Number.isFinite(value.durationMs) &&
    value.durationMs >= 0 &&
    exactKeys(value.tokenCounts, ["input", "output", "total"]) &&
    Object.values(value.tokenCounts).every((count) =>
      Number.isSafeInteger(count) && count >= 0)
  );
}

export async function validateM5APackageOutput(outputRoot) {
  try {
    const files = await collectFiles(outputRoot);
    if (files.length === 0) return "missing";
    const { assertNoProviderTestMaterial } = await import("./verify-package.mjs");
    for (const file of files) {
      assertNoProviderTestMaterial(file.relativePath, await regularBytes(file.path));
    }
    return "pass";
  } catch {
    return "invalid";
  }
}

export function auditM5A(options = {}) {
  const blockers = [];
  if (options.candidateClean === false) {
    blockers.push("M5A_CANDIDATE_DIRTY_OR_CHANGED");
  }
  if (options.local !== "pass") {
    blockers.push(
      options.local === "missing"
        ? "M5A_LOCAL_EVIDENCE_MISSING"
        : "M5A_LOCAL_EVIDENCE_INVALID",
    );
  }
  if (options.packageScan !== "pass") {
    blockers.push(
      options.packageScan === undefined || options.packageScan === "missing"
        ? "M5A_PACKAGE_SCAN_MISSING"
        : "M5A_PACKAGE_SCAN_INVALID",
    );
  }
  if (
    options.trustedSmoke !== undefined &&
    options.trustedSmoke !== "pass"
  ) {
    blockers.push("M5A_TRUSTED_SMOKE_INVALID");
  }
  return {
    blockers,
    status: blockers.length === 0 ? "LOCAL_PASS" : "BLOCKED",
  };
}

function gitValue(repositoryRoot, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: repositoryRoot,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal !== null || code !== 0) {
        reject(new Error(`git ${args.join(" ")} failed`));
        return;
      }
      resolve(output.trim());
    });
  });
}

export async function runM5AAudit(options = {}) {
  const repositoryRoot = options.repositoryRoot ?? repositoryRootDefault;
  const git = options.git ?? ((args) => gitValue(repositoryRoot, args));
  const candidate = await git(["rev-parse", "HEAD"]);
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"]);
  const indexBytes = await git(["ls-files", "-s"]);
  const snapshot = safeSnapshotIdentity(indexBytes);
  const local = await validateM5AEvidence({
    candidate,
    evidenceRoot: options.evidenceRoot ?? repositoryRoot,
    now: options.now,
    safeSnapshotId: snapshot.safeSnapshotId,
  });
  const packageScan = await validateM5APackageOutput(
    options.packageOutputRoot ??
      join(repositoryRoot, "apps", "desktop", "out"),
  );
  const result = auditM5A({
    candidateClean: candidatePattern.test(candidate) && dirty === "",
    local,
    packageScan,
  });
  console.log(JSON.stringify({
    candidate,
    local,
    packageScan,
    ...result,
  }, null, 2));
  if (result.status !== "LOCAL_PASS") process.exitCode = 1;
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runM5AAudit();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
