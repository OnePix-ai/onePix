import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  M5A_CANONICAL_COMMANDS,
  canonicalCommandSetSha256,
  commandSha256,
  safeSnapshotIdentity,
  validateM5ARunId,
} from "./run-m5a-canonical.mjs";
import { readM5ACandidateToolchainPolicy } from "./m5a-toolchain-policy.mjs";

const repositoryRootDefault = dirname(dirname(fileURLToPath(import.meta.url)));
const sha256Pattern = /^[a-f0-9]{64}$/u;
const candidatePattern = /^[a-f0-9]{40}$/u;
const generationIdPattern = /^m5a-generation-[a-f0-9-]{36}$/u;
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

function assertFreshInterval(startedAt, completedAt, now) {
  if (!validTimestamp(startedAt) || !validTimestamp(completedAt)) {
    throw new Error("M5A evidence timestamp is invalid");
  }
  const started = Date.parse(startedAt);
  const completed = Date.parse(completedAt);
  const current = now.getTime();
  if (
    completed < started ||
    started > current + 5 * 60 * 1_000 ||
    completed > current + 5 * 60 * 1_000 ||
    current - started > maxEvidenceAgeMs ||
    current - completed > maxEvidenceAgeMs
  ) {
    throw new Error("M5A evidence timestamp is stale or out of order");
  }
  return { completed, started };
}

async function assertNoSymlinkAncestors(root, target) {
  const absoluteRoot = resolve(root);
  const absoluteTarget = resolve(target);
  const child = relative(absoluteRoot, absoluteTarget);
  if (
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new Error("M5A evidence path escapes its root");
  }
  const paths = [
    absoluteRoot,
    ...child.split(sep).filter(Boolean).map((_segment, index, segments) =>
      join(absoluteRoot, ...segments.slice(0, index + 1))),
  ];
  for (const path of paths) {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error("M5A evidence ancestor is invalid");
    }
  }
}

async function collectEvidenceTree(root, directory, tree = {
  directories: [],
  files: [],
}) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink()) {
      throw new Error("M5A evidence cannot contain symbolic links");
    }
    const relativePath = relative(root, path).replaceAll("\\", "/");
    if (metadata.isDirectory()) {
      tree.directories.push(relativePath);
      await collectEvidenceTree(root, path, tree);
    } else if (metadata.isFile() && metadata.size <= maxFileBytes) {
      tree.files.push({ path, relativePath });
    } else {
      throw new Error("M5A evidence file is invalid");
    }
    if (tree.files.length + tree.directories.length > maxFiles) {
      throw new Error("M5A evidence contains too many entries");
    }
  }
  return tree;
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
  const matches = files.filter(({ relativePath }) => relativePath === expected);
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
    "generationId",
    "nodeVersion",
    "platform",
    "pnpmVersion",
    "pnpmVersionSource",
    "runId",
    "safeSnapshotId",
    "safeSnapshotSha256",
    "schemaVersion",
    "startedAt",
    "status",
    "toolchainPolicy",
    "versionEvidence",
    "versionProbe",
    ...(repeat ? ["repeatAttempt"] : []),
  ];
}

async function validateCanonicalRecord({
  bytes,
  candidate,
  expectedAttempt,
  files,
  now,
  safeSnapshotId,
  generationId,
  toolchainPolicy,
}) {
  const record = JSON.parse(bytes.toString("utf8"));
  validateM5ARunId(record.runId);
  const recordTime = assertFreshInterval(
    record.startedAt,
    record.completedAt,
    now,
  );
  if (
    !exactKeys(record, canonicalKeys(expectedAttempt !== undefined)) ||
    record.schemaVersion !== 2 ||
    record.candidate !== candidate ||
    record.generationId !== generationId ||
    record.canonicalCommandSetSha256 !== canonicalCommandSetSha256() ||
    record.dirty !== false ||
    record.status !== "PASS" ||
    record.safeSnapshotId !== safeSnapshotId ||
    !sha256Pattern.test(record.safeSnapshotSha256) ||
    record.safeSnapshotId !== `m5a_safe_snapshot_${record.safeSnapshotSha256}` ||
    (expectedAttempt !== undefined && record.repeatAttempt !== expectedAttempt) ||
    typeof record.architecture !== "string" ||
    typeof record.platform !== "string" ||
    typeof record.nodeVersion !== "string" ||
    typeof record.pnpmVersion !== "string" ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(record.pnpmVersion) ||
    record.pnpmVersionSource !== "repository-policy" ||
    record.pnpmVersion !== toolchainPolicy.pnpmVersion ||
    JSON.stringify(record.toolchainPolicy) !==
      JSON.stringify(toolchainPolicy) ||
    !Array.isArray(record.commands) ||
    !Array.isArray(record.evidence) ||
    record.commands.length !== M5A_CANONICAL_COMMANDS.length ||
    record.evidence.length !== M5A_CANONICAL_COMMANDS.length
  ) {
    throw new Error("M5A canonical evidence is invalid");
  }
  const version = record.versionProbe;
  const versionTime = assertFreshInterval(
    version?.startedAt,
    version?.completedAt,
    now,
  );
  if (
    !exactKeys(version, [
      "actionSetupSha",
      "args",
      "commandSha256",
      "completedAt",
      "executable",
      "exitCode",
      "externalConnections",
      "kind",
      "loopbackConnections",
      "nestedSessions",
      "outputSha256",
      "policySourceSha256",
      "startedAt",
      "workflowSetupCount",
    ]) ||
    version.kind !== "repository-policy" ||
    version.executable !== "node" ||
    JSON.stringify(version.args) !==
      JSON.stringify([
        "scripts/m5a-toolchain-policy.mjs",
        "--candidate-source-stdin",
      ]) ||
    version.commandSha256 !== commandSha256(
      "node",
      ["scripts/m5a-toolchain-policy.mjs", "--candidate-source-stdin"],
    ) ||
    version.actionSetupSha !== toolchainPolicy.actionSetupSha ||
    version.workflowSetupCount !== toolchainPolicy.workflowSetupCount ||
    version.exitCode !== 0 ||
    version.externalConnections !== 0 ||
    !Number.isSafeInteger(version.loopbackConnections) ||
    version.loopbackConnections < 0 ||
    !Number.isSafeInteger(version.nestedSessions) ||
    version.nestedSessions < 0 ||
    !sha256Pattern.test(version.outputSha256) ||
    version.policySourceSha256 !== toolchainPolicy.policySourceSha256 ||
    versionTime.started < recordTime.started ||
    versionTime.completed > recordTime.completed
  ) {
    throw new Error("M5A repository toolchain policy evidence is invalid");
  }
  const expectedVersionPath = [
    "test-results",
    "m5a",
    candidate,
    "local",
    "runs",
    record.runId,
    "version.log",
  ].join("/");
  if (
    !exactKeys(record.versionEvidence, ["path", "sha256"]) ||
    record.versionEvidence.path !== expectedVersionPath ||
    record.versionEvidence.sha256 !== version.outputSha256
  ) {
    throw new Error("M5A repository toolchain policy output binding is invalid");
  }
  const versionOutput = await regularBytes(
    uniqueFile(files, expectedVersionPath),
  );
  if (sha256(versionOutput) !== version.outputSha256) {
    throw new Error("M5A repository toolchain policy output hash mismatch");
  }
  if (
    versionOutput.toString("utf8") !==
      `$ node scripts/m5a-toolchain-policy.mjs --candidate-source-stdin\n${
        JSON.stringify(toolchainPolicy)
      }\n`
  ) {
    throw new Error("M5A repository toolchain policy output is invalid");
  }
  const commandOutputHashes = [];
  let previousCompletedAt = versionTime.completed;
  for (const [index, [executable, args]] of M5A_CANONICAL_COMMANDS.entries()) {
    const command = record.commands[index];
    const commandTime = assertFreshInterval(
      command?.startedAt,
      command?.completedAt,
      now,
    );
    if (
      !exactKeys(command, [
        "args",
        "commandSha256",
        "completedAt",
        "executable",
        "exitCode",
        "externalConnections",
        "loopbackConnections",
        "nestedSessions",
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
      !Number.isSafeInteger(command.nestedSessions) ||
      command.nestedSessions < 0 ||
      (index < 2 && command.nestedSessions < 1) ||
      !sha256Pattern.test(command.outputSha256) ||
      commandTime.started < recordTime.started ||
      commandTime.started < previousCompletedAt ||
      commandTime.completed > recordTime.completed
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
    previousCompletedAt = commandTime.completed;
  }
  return {
    commandOutputHashes,
    completedAt: record.completedAt,
    evidenceSha256: sha256(bytes),
    runId: record.runId,
    startedAt: record.startedAt,
  };
}

async function validateRepeatSummary({
  bytes,
  candidate,
  files,
  now,
  safeSnapshotId,
  generationId,
  toolchainPolicy,
}) {
  const summary = JSON.parse(bytes.toString("utf8"));
  const summaryTime = assertFreshInterval(
    summary.startedAt,
    summary.completedAt,
    now,
  );
  if (
    !exactKeys(summary, [
      "attemptSetSha256",
      "attempts",
      "candidate",
      "completedAt",
      "generationId",
      "safeSnapshotId",
      "safeSnapshotSha256",
      "schemaVersion",
      "startedAt",
      "status",
    ]) ||
    summary.schemaVersion !== 1 ||
    summary.candidate !== candidate ||
    summary.generationId !== generationId ||
    summary.safeSnapshotId !== safeSnapshotId ||
    summary.safeSnapshotId !==
      `m5a_safe_snapshot_${summary.safeSnapshotSha256}` ||
    !sha256Pattern.test(summary.safeSnapshotSha256) ||
    summary.status !== "PASS" ||
    !Array.isArray(summary.attempts) ||
    summary.attempts.length !== 20 ||
    summary.attemptSetSha256 !== sha256(JSON.stringify(summary.attempts))
  ) {
    throw new Error("M5A repeat summary is invalid");
  }
  const runIds = new Set();
  let previousAttemptCompletedAt = summaryTime.started;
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
      now,
      safeSnapshotId,
      generationId,
      toolchainPolicy,
    });
    if (
      attempt.runId !== entry.runId ||
      attempt.evidenceSha256 !== entry.evidenceSha256 ||
      JSON.stringify(attempt.commandOutputHashes) !==
        JSON.stringify(entry.commandOutputHashes)
    ) {
      throw new Error("M5A repeat attempt hash binding is invalid");
    }
    if (
      Date.parse(attempt.startedAt) < summaryTime.started ||
      Date.parse(attempt.startedAt) < previousAttemptCompletedAt ||
      Date.parse(attempt.completedAt) > summaryTime.completed
    ) {
      throw new Error("M5A repeat attempt timestamp is out of order");
    }
    previousAttemptCompletedAt = Date.parse(attempt.completedAt);
  }
  return summary;
}

export async function validateM5AEvidence(options) {
  let topLevelEvidencePresent = false;
  try {
    const { candidate, evidenceRoot, safeSnapshotId } = options;
    if (!candidatePattern.test(candidate)) return "invalid";
    const candidateToolchain = await (
      options.readCandidateToolchainPolicy ??
      readM5ACandidateToolchainPolicy
    )({
      candidate,
      repositoryRoot: options.repositoryRoot ?? evidenceRoot,
    });
    const toolchainPolicy = candidateToolchain?.policy;
    if (
      toolchainPolicy?.candidate !== candidate ||
      toolchainPolicy?.schemaVersion !== 2
    ) {
      throw new Error("M5A candidate toolchain policy is invalid");
    }
    const prefix = `test-results/m5a/${candidate}/local`;
    const localRoot = join(evidenceRoot, ...prefix.split("/"));
    try {
      await assertNoSymlinkAncestors(evidenceRoot, localRoot);
    } catch (error) {
      if (error?.code === "ENOENT") return "missing";
      throw error;
    }
    const tree = await collectEvidenceTree(evidenceRoot, localRoot);
    const files = tree.files;
    const generationPath = uniqueFile(files, `${prefix}/generation.json`);
    const canonicalPath = uniqueFile(files, `${prefix}/canonical.json`);
    const summaryPath = uniqueFile(files, `${prefix}/repeat-summary.json`);
    topLevelEvidencePresent = true;
    const now = options.now instanceof Date ? options.now : new Date();
    const generation = JSON.parse(
      (await regularBytes(generationPath)).toString("utf8"),
    );
    const generationTime = assertFreshInterval(
      generation.initializedAt,
      generation.updatedAt,
      now,
    );
    if (
      !exactKeys(generation, [
        "candidate",
        "generationId",
        "initializedAt",
        "nextAttempt",
        "safeSnapshotId",
        "safeSnapshotSha256",
        "schemaVersion",
        "status",
        "updatedAt",
      ]) ||
      generation.schemaVersion !== 1 ||
      generation.candidate !== candidate ||
      !generationIdPattern.test(generation.generationId) ||
      generation.safeSnapshotId !== safeSnapshotId ||
      generation.safeSnapshotId !==
        `m5a_safe_snapshot_${generation.safeSnapshotSha256}` ||
      !sha256Pattern.test(generation.safeSnapshotSha256) ||
      generation.status !== "COMPLETE" ||
      generation.nextAttempt !== 21
    ) {
      throw new Error("M5A evidence generation is invalid");
    }
    const canonicalBytes = await regularBytes(canonicalPath);
    const canonical = await validateCanonicalRecord({
      bytes: canonicalBytes,
      candidate,
      files,
      now,
      safeSnapshotId,
      generationId: generation.generationId,
      toolchainPolicy,
    });
    const summaryBytes = await regularBytes(summaryPath);
    const summary = await validateRepeatSummary({
      bytes: summaryBytes,
      candidate,
      files,
      now,
      safeSnapshotId,
      generationId: generation.generationId,
      toolchainPolicy,
    });
    if (
      Date.parse(canonical.startedAt) < generationTime.started ||
      Date.parse(canonical.completedAt) > Date.parse(summary.startedAt) ||
      Date.parse(summary.completedAt) > generationTime.completed
    ) {
      throw new Error("M5A evidence generation timestamp is out of order");
    }

    const runIds = [
      canonical.runId,
      ...summary.attempts.map(({ runId }) => runId),
    ];
    if (new Set(runIds).size !== 21) {
      throw new Error("M5A evidence requires 21 unique run ids");
    }
    const expectedFiles = new Set([
      `${prefix}/canonical.json`,
      `${prefix}/generation.json`,
      `${prefix}/repeat-summary.json`,
      ...Array.from({ length: 20 }, (_value, index) =>
        `${prefix}/attempt-${String(index + 1).padStart(2, "0")}.json`),
    ]);
    const expectedDirectories = new Set([`${prefix}/runs`]);
    for (const runId of runIds) {
      const runPrefix = `${prefix}/runs/${runId}`;
      expectedDirectories.add(runPrefix);
      expectedFiles.add(`${runPrefix}/version.log`);
      for (let index = 1; index <= M5A_CANONICAL_COMMANDS.length; index += 1) {
        expectedFiles.add(
          `${runPrefix}/command-${String(index).padStart(2, "0")}.log`,
        );
      }
    }
    if (
      files.length !== expectedFiles.size ||
      tree.directories.length !== expectedDirectories.size ||
      files.some(({ relativePath }) => !expectedFiles.has(relativePath)) ||
      tree.directories.some((path) => !expectedDirectories.has(path))
    ) {
      throw new Error("M5A evidence set is not exact");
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
    readCandidateToolchainPolicy: options.readCandidateToolchainPolicy,
    repositoryRoot,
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
