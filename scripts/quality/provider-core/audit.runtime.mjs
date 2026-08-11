import { execFile } from "node:child_process";
import { lstat, opendir, readFile, readdir } from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  PROVIDER_CORE_RUNTIME_TARGETS,
  canonicalJson,
  isPROVIDER_CORECandidate,
  parseJsonExact,
  parsePROVIDER_COREAttemptRecord,
  parsePROVIDER_CORECanonicalRecord,
  parsePROVIDER_COREGenerationRecord,
  parsePROVIDER_CORERepeatSummaryRecord,
  parsePROVIDER_CORETrustedRecord,
  samePROVIDER_COREIdentity,
  sha256,
} from "./evidence-schema.mjs";
import {
  PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH,
  createPROVIDER_COREEvidenceStore,
  readPROVIDER_COREEvidenceRecord,
  transitionPROVIDER_COREGeneration,
} from "./evidence-store.mjs";
import {
  capturePROVIDER_COREBootstrapSnapshot,
  createPROVIDER_COREExecutionContext,
} from "./execution-context.mjs";
import { capturePROVIDER_COREGitSnapshot } from "./git-snapshot.mjs";
import {
  PROVIDER_CORE_CANONICAL_COMMANDS,
  canonicalCommandSetSha256,
  commandSha256,
} from "../../run-provider-core-canonical.runtime.mjs";
import { readPROVIDER_CORECandidateToolchainPolicy } from "./toolchain-policy-runtime.mjs";

const repositoryRootDefault = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const execFileAsync = promisify(execFile);
const maximumEvidenceAgeMs = 24 * 60 * 60 * 1_000;
const maximumFileBytes = 16 * 1_024 * 1_024;
const maximumFiles = 512;
const maximumTotalBytes = 64 * 1_024 * 1_024;

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

function freshInterval(startedAt, completedAt, now) {
  const started = Date.parse(startedAt);
  const completed = Date.parse(completedAt);
  const current = now.getTime();
  if (
    !Number.isFinite(started) ||
    !Number.isFinite(completed) ||
    completed < started ||
    started > current + 5 * 60 * 1_000 ||
    completed > current + 5 * 60 * 1_000 ||
    current - started > maximumEvidenceAgeMs ||
    current - completed > maximumEvidenceAgeMs
  ) {
    throw new Error("PROVIDER_CORE evidence timestamp is stale or out of order");
  }
  return { completed, started };
}

function candidateLockfileSha256(source, policy) {
  const lockfile = source?.files?.find?.(
    ({ path }) => path === "pnpm-lock.yaml",
  );
  return typeof lockfile?.contentBase64 === "string"
    ? sha256(Buffer.from(lockfile.contentBase64, "base64"))
    : sha256(policy.pnpmLockBlob);
}

export async function collectPROVIDER_COREEvidenceTree(root) {
  const rootBefore = await lstat(root);
  if (rootBefore.isSymbolicLink() || !rootBefore.isDirectory()) {
    throw new Error("PROVIDER_CORE evidence root is invalid");
  }
  const files = [];
  const directories = [];
  let totalBytes = 0;
  const visit = async (directory, prefix = "", depth = 0) => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink()) {
        throw new Error("PROVIDER_CORE evidence cannot contain symbolic links");
      }
      const relativePath = prefix === ""
        ? entry.name
        : `${prefix}/${entry.name}`;
      if (metadata.isDirectory()) {
        directories.push(relativePath);
        if (
          files.length + directories.length > maximumFiles ||
          depth + 1 > PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH
        ) {
          throw new Error("PROVIDER_CORE evidence set exceeds bounds");
        }
        await visit(path, relativePath, depth + 1);
      } else if (
        metadata.isFile() &&
        metadata.size > 0 &&
        metadata.size <= maximumFileBytes
      ) {
        totalBytes += metadata.size;
        files.push({ path, relativePath });
      } else {
        throw new Error("PROVIDER_CORE evidence file is invalid");
      }
      if (
        files.length + directories.length > maximumFiles ||
        totalBytes > maximumTotalBytes
      ) {
        throw new Error("PROVIDER_CORE evidence set exceeds bounds");
      }
    }
  };
  await visit(root);
  const rootAfter = await lstat(root);
  if (
    rootAfter.isSymbolicLink() ||
    !rootAfter.isDirectory() ||
    rootBefore.dev !== rootAfter.dev ||
    rootBefore.ino !== rootAfter.ino
  ) {
    throw new Error("PROVIDER_CORE evidence root identity changed");
  }
  return { directories, files };
}

function uniqueFile(files, relativePath) {
  const matches = files.filter((file) => file.relativePath === relativePath);
  if (matches.length !== 1) {
    throw new Error(`Expected one PROVIDER_CORE evidence file for ${relativePath}`);
  }
  return matches[0].path;
}

async function exactRegularBytes(path) {
  const before = await lstat(path);
  if (
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.size < 1 ||
    before.size > maximumFileBytes
  ) {
    throw new Error("PROVIDER_CORE evidence file is invalid");
  }
  const bytes = await readFile(path);
  const after = await lstat(path);
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    bytes.length !== before.size
  ) {
    throw new Error("PROVIDER_CORE evidence path identity changed");
  }
  return bytes;
}

function expectedOutputPath(candidate, runId, name) {
  return [
    "test-results",
    "provider-core",
    candidate,
    "local",
    "runs",
    runId,
    name,
  ].join("/");
}

async function validateRunRecord({
  bytes,
  candidate,
  expectedAttempt,
  files,
  identity,
  now,
  policy,
}) {
  const record = expectedAttempt === undefined
    ? parsePROVIDER_CORECanonicalRecord(parseJsonExact(bytes))
    : parsePROVIDER_COREAttemptRecord(parseJsonExact(bytes));
  if (
    !samePROVIDER_COREIdentity(record, identity) ||
    record.candidate !== candidate ||
    record.command_set_sha256 !== canonicalCommandSetSha256() ||
    canonicalJson(record.toolchainPolicy) !== canonicalJson(policy)
  ) {
    throw new Error("PROVIDER_CORE canonical evidence identity is invalid");
  }
  const recordTime = freshInterval(
    record.startedAt,
    record.completedAt,
    now,
  );
  const versionTime = freshInterval(
    record.versionProbe.startedAt,
    record.versionProbe.completedAt,
    now,
  );
  if (
    versionTime.started < recordTime.started ||
    versionTime.completed > recordTime.completed ||
    record.versionProbe.args.length !== 2 ||
    record.versionProbe.args[0] !== "scripts/quality/provider-core/toolchain-policy.mjs" ||
    record.versionProbe.args[1] !== "--candidate-source-stdin" ||
    record.versionProbe.commandSha256 !== commandSha256(
      "node",
      ["scripts/quality/provider-core/toolchain-policy.mjs", "--candidate-source-stdin"],
    )
  ) {
    throw new Error("PROVIDER_CORE repository policy evidence is invalid");
  }
  const versionPath = expectedOutputPath(
    candidate,
    record.runId,
    "version.log",
  );
  if (
    record.versionEvidence.path !== versionPath ||
    record.versionEvidence.sha256 !== record.versionProbe.outputSha256
  ) {
    throw new Error("PROVIDER_CORE repository policy output binding is invalid");
  }
  const versionBytes = await exactRegularBytes(uniqueFile(files, versionPath));
  if (sha256(versionBytes) !== record.versionEvidence.sha256) {
    throw new Error("PROVIDER_CORE repository policy output hash mismatch");
  }
  const commandOutputHashes = [];
  let previousCompletedAt = versionTime.completed;
  for (const [index, [executable, args]] of PROVIDER_CORE_CANONICAL_COMMANDS.entries()) {
    const command = record.commands[index];
    const commandTime = freshInterval(
      command.startedAt,
      command.completedAt,
      now,
    );
    if (
      command.executable !== executable ||
      canonicalJson(command.args) !== canonicalJson(args) ||
      command.commandSha256 !== commandSha256(executable, args) ||
      commandTime.started < previousCompletedAt ||
      commandTime.started < recordTime.started ||
      commandTime.completed > recordTime.completed ||
      (index < 2 && command.nestedSessions < 1)
    ) {
      throw new Error(`PROVIDER_CORE command ${index + 1} evidence is invalid`);
    }
    const path = expectedOutputPath(
      candidate,
      record.runId,
      `command-${String(index + 1).padStart(2, "0")}.log`,
    );
    const binding = record.evidence[index];
    if (
      binding.path !== path ||
      binding.sha256 !== command.outputSha256
    ) {
      throw new Error(`PROVIDER_CORE command ${index + 1} output binding is invalid`);
    }
    const output = await exactRegularBytes(uniqueFile(files, path));
    if (sha256(output) !== binding.sha256) {
      throw new Error(`PROVIDER_CORE command ${index + 1} output hash mismatch`);
    }
    commandOutputHashes.push(binding.sha256);
    previousCompletedAt = commandTime.completed;
  }
  return {
    commandOutputHashes,
    completedAt: record.completedAt,
    evidenceSha256: sha256(bytes),
    record,
    runId: record.runId,
    startedAt: record.startedAt,
  };
}

export async function validatePROVIDER_COREEvidence(options) {
  let rootPresent = false;
  try {
    const candidate = options.candidate;
    if (!isPROVIDER_CORECandidate(candidate)) return "invalid";
    const candidateToolchain = await (
      options.readCandidateToolchainPolicy ??
      readPROVIDER_CORECandidateToolchainPolicy
    )({
      ...options.executionContext,
      candidate,
      repositoryRoot: options.repositoryRoot ?? options.evidenceRoot,
    });
    const policy = candidateToolchain?.policy;
    if (policy?.candidate !== candidate || policy?.schemaVersion !== 2) {
      throw new Error("PROVIDER_CORE candidate toolchain policy is invalid");
    }
    let localRoot = resolve(options.evidenceRoot);
    for (const segment of ["test-results", "provider-core", candidate, "local"]) {
      let metadata;
      try {
        metadata = await lstat(localRoot);
      } catch (error) {
        if (error?.code === "ENOENT") return "missing";
        throw error;
      }
      rootPresent = true;
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
        throw new Error("PROVIDER_CORE evidence ancestor is invalid");
      }
      localRoot = join(localRoot, segment);
    }
    let localMetadata;
    try {
      localMetadata = await lstat(localRoot);
    } catch (error) {
      if (error?.code === "ENOENT") return "missing";
      throw error;
    }
    if (localMetadata.isSymbolicLink() || !localMetadata.isDirectory()) {
      throw new Error("PROVIDER_CORE evidence root is invalid");
    }
    const store = await createPROVIDER_COREEvidenceStore(
      localRoot,
      options.evidenceStoreDependencies,
    );
    await store.recoverOrphanedTransitionTemporaries();
    const tree = await collectPROVIDER_COREEvidenceTree(localRoot);
    const files = tree.files.map((file) => ({
      ...file,
      relativePath: [
        "test-results",
        "provider-core",
        candidate,
        "local",
        file.relativePath,
      ].join("/"),
    }));
    const generation = await readPROVIDER_COREEvidenceRecord(
      store,
      "generation.json",
      parsePROVIDER_COREGenerationRecord,
    );
    const now = options.now instanceof Date ? options.now : new Date();
    const generationTime = freshInterval(
      generation.claimed_at,
      generation.updated_at,
      now,
    );
    const expectedIdentity = {
      candidate,
      command_set_sha256: canonicalCommandSetSha256(),
      generation_id: generation.generation_id,
      lockfile_sha256: candidateLockfileSha256(
        candidateToolchain?.source,
        policy,
      ),
      safe_snapshot_id: options.safeSnapshotId,
      safe_snapshot_sha256:
        options.safeSnapshotId?.replace("provider-core_safe_snapshot_", ""),
      schema_version: 2,
      toolchain_policy_sha256: sha256(canonicalJson(policy)),
      trust_scope: "local-controlled-checkout-v1",
    };
    if (
      !["repeat-passed", "audited"].includes(generation.status) ||
      !samePROVIDER_COREIdentity(generation, expectedIdentity)
    ) {
      throw new Error("PROVIDER_CORE evidence generation is invalid");
    }
    const canonicalBytes = await store.readRegularBounded("canonical.json");
    const canonical = await validateRunRecord({
      bytes: canonicalBytes,
      candidate,
      files,
      identity: generation,
      now,
      policy,
    });
    const summaryBytes = await store.readRegularBounded(
      "repeat-summary.json",
    );
    const summary = parsePROVIDER_CORERepeatSummaryRecord(parseJsonExact(summaryBytes));
    const summaryTime = freshInterval(
      summary.startedAt,
      summary.completedAt,
      now,
    );
    if (
      !samePROVIDER_COREIdentity(summary, generation) ||
      Date.parse(canonical.startedAt) < generationTime.started ||
      Date.parse(canonical.completedAt) > summaryTime.started ||
      summaryTime.completed > generationTime.completed
    ) {
      throw new Error("PROVIDER_CORE evidence generation timestamp is out of order");
    }
    const runIds = new Set([canonical.runId]);
    let previousCompletedAt = summaryTime.started;
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const path =
        `attempt-${String(attempt).padStart(2, "0")}.json`;
      const bytes = await store.readRegularBounded(path);
      const validated = await validateRunRecord({
        bytes,
        candidate,
        expectedAttempt: attempt,
        files,
        identity: generation,
        now,
        policy,
      });
      const entry = summary.attempts[attempt - 1];
      if (
        entry.runId !== validated.runId ||
        entry.evidenceSha256 !== validated.evidenceSha256 ||
        canonicalJson(entry.commandOutputHashes) !==
          canonicalJson(validated.commandOutputHashes) ||
        runIds.has(entry.runId) ||
        Date.parse(validated.startedAt) < previousCompletedAt ||
        Date.parse(validated.completedAt) > summaryTime.completed
      ) {
        throw new Error("PROVIDER_CORE repeat attempt hash binding is invalid");
      }
      runIds.add(entry.runId);
      previousCompletedAt = Date.parse(validated.completedAt);
    }
    if (runIds.size !== 21) {
      throw new Error("PROVIDER_CORE evidence requires 21 unique run ids");
    }
    const prefix = `test-results/provider-core/${candidate}/local`;
    const expectedFiles = new Set([
      `${prefix}/canonical.json`,
      `${prefix}/generation.json`,
      `${prefix}/repeat-summary.json`,
      ...Array.from({ length: 20 }, (_value, index) =>
        `${prefix}/attempt-${String(index + 1).padStart(2, "0")}.json`),
    ]);
    const expectedDirectories = new Set(["runs"]);
    for (const runId of runIds) {
      expectedDirectories.add(`runs/${runId}`);
      expectedFiles.add(`${prefix}/runs/${runId}/version.log`);
      for (let index = 1; index <= 7; index += 1) {
        expectedFiles.add(
          `${prefix}/runs/${runId}/command-${String(index).padStart(2, "0")}.log`,
        );
      }
    }
    if (
      files.length !== expectedFiles.size ||
      files.some((file) => !expectedFiles.has(file.relativePath)) ||
      tree.directories.length !== expectedDirectories.size ||
      tree.directories.some((path) => !expectedDirectories.has(path))
    ) {
      throw new Error("PROVIDER_CORE evidence set is not exact");
    }
    return "pass";
  } catch (error) {
    if (!rootPresent && error?.code === "ENOENT") return "missing";
    return "invalid";
  }
}

async function collectPackageFiles(
  root,
  directory = root,
  files = [],
  state = { entries: 0 },
  depth = 0,
  dependencies = {},
) {
  if (depth > PROVIDER_CORE_EVIDENCE_MAXIMUM_DEPTH) {
    throw new Error("PROVIDER_CORE package output exceeds depth limit");
  }
  let handle;
  try {
    handle = await (dependencies.openDirectory ?? opendir)(directory);
  } catch (error) {
    if (directory === root && error?.code === "ENOENT") return files;
    throw error;
  }
  const entries = [];
  for await (const entry of handle) {
    state.entries += 1;
    if (state.entries > maximumFiles) {
      throw new Error("PROVIDER_CORE package output exceeds entry limit");
    }
    if (typeof entry.name !== "string" || entry.name.length === 0) {
      throw new Error("PROVIDER_CORE package output is invalid");
    }
    entries.push(entry.name);
  }
  entries.sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)));
  for (const name of entries) {
    const path = join(directory, name);
    const metadata = await (dependencies.lstat ?? lstat)(path);
    if (metadata.isSymbolicLink()) {
      throw new Error("PROVIDER_CORE package output cannot contain symbolic links");
    }
    if (metadata.isDirectory()) {
      await collectPackageFiles(
        root,
        path,
        files,
        state,
        depth + 1,
        dependencies,
      );
    } else if (metadata.isFile() && metadata.size <= maximumFileBytes) {
      files.push({
        path,
        relativePath: relative(root, path).split(sep).join("/"),
      });
    } else {
      throw new Error("PROVIDER_CORE package output is invalid");
    }
  }
  return files;
}

export async function validatePROVIDER_COREPackageOutput(outputRoot, options = {}) {
  try {
    const files = await collectPackageFiles(
      outputRoot,
      outputRoot,
      [],
      { entries: 0 },
      0,
      options,
    );
    if (files.length === 0) return "missing";
    const {
      assertNoProviderTestMaterial,
      validatePROVIDER_COREBuildInputManifest,
    } =
      await import("../../verify-package.runtime.mjs");
    for (const file of files) {
      const bytes = await exactRegularBytes(file.path);
      if (file.relativePath === "main/provider-core-build-inputs.json") {
        validatePROVIDER_COREBuildInputManifest(bytes, file.relativePath, {
          repositoryRoot: options.repositoryRoot,
        });
      } else {
        assertNoProviderTestMaterial(file.relativePath, bytes);
      }
    }
    return "pass";
  } catch {
    return "invalid";
  }
}

export async function verifyPROVIDER_COREAttestation(
  subjectPath,
  expectedSha256,
  record,
  dependencies = {},
) {
  try {
    const execute = dependencies.execute ?? execFileAsync;
    const ghExecutable = dependencies.ghExecutable;
    if (typeof ghExecutable !== "string" || !isAbsolute(ghExecutable)) {
      return false;
    }
    const result = await execute(ghExecutable, [
      "attestation",
      "verify",
      subjectPath,
      "--repo",
      record.repository,
      "--signer-workflow",
      `github.com/${record.repository}/.github/workflows/desktop-build.yml`,
      "--signer-digest",
      record.workflow_sha,
      "--source-digest",
      record.candidate,
      "--deny-self-hosted-runners",
      "--format",
      "json",
    ], {
      cwd: dependencies.cwd,
      encoding: "utf8",
      env: dependencies.env,
      maxBuffer: 16 * 1_024 * 1_024,
    });
    const parsed = JSON.parse(result.stdout);
    return Array.isArray(parsed) &&
      parsed.some((entry) => {
        const resultValue = entry?.verificationResult;
        const repository =
          resultValue?.signature?.certificate?.githubWorkflowRepository;
        const certificate = resultValue?.signature?.certificate;
        const subjects = resultValue?.statement?.subject;
        const invocationId =
          resultValue?.statement?.predicate?.runDetails?.metadata
            ?.invocationId;
        return repository === record.repository &&
          certificate?.githubWorkflowRef === record.workflow_ref &&
          certificate?.githubWorkflowSha === record.workflow_sha &&
          String(certificate?.githubWorkflowRunID) === record.run_id &&
          String(certificate?.githubWorkflowRunAttempt) ===
            record.run_attempt &&
          invocationId === record.invocation_id &&
          Array.isArray(subjects) &&
          subjects.some((subject) =>
            subject?.digest?.sha256 === expectedSha256);
      });
  } catch {
    return false;
  }
}

async function trustedFile(root, relativePath) {
  if (
    typeof relativePath !== "string" ||
    isAbsolute(relativePath) ||
    relativePath.includes("\\")
  ) {
    throw new Error("PROVIDER_CORE trusted evidence path is invalid");
  }
  const path = resolve(root, ...relativePath.split("/"));
  const child = relative(root, path);
  if (
    child === "" ||
    child === ".." ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new Error("PROVIDER_CORE trusted evidence path is invalid");
  }
  return { bytes: await exactRegularBytes(path), path };
}

export async function validatePROVIDER_CORETrustedEvidence(options) {
  const root = resolve(options.trustedRoot);
  const wrapperRoot = join(root, "test-results", "provider-core", "trusted");
  let wrapperRootPresent = false;
  try {
    if (
      options.producerResults?.contract !== "success" ||
      options.producerResults?.package !== "success" ||
      options.workflowSha !== options.candidate ||
      typeof options.workflowRef !== "string"
    ) {
      throw new Error("PROVIDER_CORE trusted producer result is invalid");
    }
    const wrapperMetadata = await lstat(wrapperRoot);
    wrapperRootPresent = true;
    if (
      wrapperMetadata.isSymbolicLink() ||
      !wrapperMetadata.isDirectory()
    ) {
      throw new Error("PROVIDER_CORE trusted evidence root is invalid");
    }
    const wrapperNames = [
      "contract.json",
      ...PROVIDER_CORE_RUNTIME_TARGETS.map((target) => `package-${target}.json`),
    ];
    const actualWrapperNames = await readdir(wrapperRoot);
    if (
      actualWrapperNames.length !== wrapperNames.length ||
      wrapperNames.some((name) => !actualWrapperNames.includes(name))
    ) {
      throw new Error("PROVIDER_CORE trusted evidence lanes are incomplete");
    }
    const records = [];
    const wrapperSubjects = [];
    for (const name of wrapperNames) {
      const path = join(wrapperRoot, name);
      const bytes = await exactRegularBytes(path);
      const record = parsePROVIDER_CORETrustedRecord(parseJsonExact(bytes));
      if (
        record.candidate !== options.candidate ||
        record.repository !== options.repository ||
        record.run_id !== options.runId ||
        record.run_attempt !== options.runAttempt ||
        record.source_digest !== options.candidate ||
        record.workflow_ref !== options.workflowRef ||
        record.workflow_sha !== options.workflowSha ||
        record.invocation_id !==
          `https://github.com/${options.repository}/actions/runs/${options.runId}/attempts/${options.runAttempt}`
      ) {
        throw new Error("PROVIDER_CORE trusted evidence identity is invalid");
      }
      records.push(record);
      wrapperSubjects.push({
        bytes,
        digest: sha256(bytes),
        path,
        record,
      });
    }
    const contract = records[0];
    const expectedSummaryPath =
      `test-results/provider-core/${options.candidate}/local/repeat-summary.json`;
    if (
      contract.lane !== "contract" ||
      contract.subject_path !== expectedSummaryPath
    ) {
      throw new Error("PROVIDER_CORE trusted contract lane is invalid");
    }
    const summarySubject = await trustedFile(root, contract.subject_path);
    if (sha256(summarySubject.bytes) !== contract.subject_sha256) {
      throw new Error("PROVIDER_CORE trusted contract subject digest is invalid");
    }
    const summary = parsePROVIDER_CORERepeatSummaryRecord(
      parseJsonExact(summarySubject.bytes),
    );
    if (summary.candidate !== options.candidate) {
      throw new Error("PROVIDER_CORE trusted contract subject is invalid");
    }
    const trustedSubjects = [{
      digest: contract.subject_sha256,
      path: summarySubject.path,
      record: contract,
    }];
    for (const [index, target] of PROVIDER_CORE_RUNTIME_TARGETS.entries()) {
      const record = records[index + 1];
      const expectedScanPath =
        `test-results/provider-core/package-${target}-scan.json`;
      if (
        record.lane !== "package" ||
        record.runtime_target !== target ||
        record.subject_path !== expectedScanPath
      ) {
        throw new Error("PROVIDER_CORE trusted package lane is invalid");
      }
      const scanSubject = await trustedFile(root, record.subject_path);
      if (sha256(scanSubject.bytes) !== record.subject_sha256) {
        throw new Error("PROVIDER_CORE trusted package scan digest is invalid");
      }
      const { parsePROVIDER_COREPackageEvidenceRecord } =
        await import("../../verify-package.runtime.mjs");
      const scan = parsePROVIDER_COREPackageEvidenceRecord(
        parseJsonExact(scanSubject.bytes),
      );
      if (
        scan.candidate !== options.candidate ||
        scan.runtime_target !== target
      ) {
        throw new Error("PROVIDER_CORE trusted package scan is invalid");
      }
      const packageSubject = await trustedFile(root, scan.package_path);
      if (sha256(packageSubject.bytes) !== scan.package_sha256) {
        throw new Error("PROVIDER_CORE trusted package subject digest is invalid");
      }
      trustedSubjects.push(
        {
          digest: record.subject_sha256,
          path: scanSubject.path,
          record,
        },
        {
          digest: scan.package_sha256,
          path: packageSubject.path,
          record,
        },
      );
    }
    const verify = options.verifyAttestation ?? verifyPROVIDER_COREAttestation;
    for (const subject of [...wrapperSubjects, ...trustedSubjects]) {
      if (
        !await verify(
          subject.path,
          subject.digest,
          subject.record,
          options.attestationDependencies,
        )
      ) {
        return "attestation-invalid";
      }
    }
    return "pass";
  } catch (error) {
    if (!wrapperRootPresent && error?.code === "ENOENT") return "missing";
    return "invalid";
  }
}

export function auditPROVIDER_CORE(options = {}) {
  const blockers = [];
  if (options.candidateClean === false) {
    blockers.push("PROVIDER_CORE_CANDIDATE_DIRTY_OR_CHANGED");
  }
  if (options.local !== "pass") {
    blockers.push(
      options.local === "missing"
        ? "PROVIDER_CORE_LOCAL_EVIDENCE_MISSING"
        : "PROVIDER_CORE_LOCAL_EVIDENCE_INVALID",
    );
  }
  if (options.packageScan !== "pass") {
    blockers.push(
      options.packageScan === undefined || options.packageScan === "missing"
        ? "PROVIDER_CORE_PACKAGE_SCAN_MISSING"
        : "PROVIDER_CORE_PACKAGE_SCAN_INVALID",
    );
  }
  if (options.trusted !== "pass") {
    blockers.push(
      options.trusted === "attestation-invalid"
        ? "PROVIDER_CORE_TRUSTED_ATTESTATION_INVALID"
        : options.trusted === undefined || options.trusted === "missing"
          ? "PROVIDER_CORE_TRUSTED_EVIDENCE_MISSING"
          : "PROVIDER_CORE_TRUSTED_EVIDENCE_INVALID",
    );
  }
  const localPass =
    options.candidateClean !== false &&
    options.local === "pass" &&
    options.packageScan === "pass";
  return Object.freeze({
    blockers,
    local_status: localPass ? "LOCAL_PASS" : "LOCAL_FAILED",
    trusted_evidence_status:
      localPass && options.trusted === "pass"
        ? "TRUSTED_EVIDENCE_PASS"
        : "TRUSTED_EVIDENCE_BLOCKED",
  });
}

export function parsePROVIDER_COREAuditArgs(args) {
  const options = { requireTrusted: false };
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--require-trusted" && !options.requireTrusted) {
      options.requireTrusted = true;
    } else if (
      value === "--trusted" &&
      options.trustedRoot === undefined &&
      typeof args[index + 1] === "string"
    ) {
      options.trustedRoot = args[++index];
    } else {
      throw new TypeError("PROVIDER_CORE audit arguments are invalid");
    }
  }
  return Object.freeze(options);
}

export async function markGenerationAudited(evidenceRoot, candidate) {
  const localRoot = join(
    evidenceRoot,
    "test-results",
    "provider-core",
    candidate,
    "local",
  );
  const store = await createPROVIDER_COREEvidenceStore(localRoot);
  const generation = await readPROVIDER_COREEvidenceRecord(
    store,
    "generation.json",
    parsePROVIDER_COREGenerationRecord,
  );
  if (generation.status === "repeat-passed") {
    await transitionPROVIDER_COREGeneration(store, generation, {
      ...generation,
      status: "audited",
      updated_at: new Date().toISOString(),
    });
  }
}

export async function runPROVIDER_COREAudit(options = {}) {
  const requestedRepositoryRoot = resolve(
    options.repositoryRoot ?? repositoryRootDefault,
  );
  const executionContext = options.executionContext ??
    await createPROVIDER_COREExecutionContext({
      repositoryRoot: requestedRepositoryRoot,
      requireGitHubCli:
        options.trustedRoot !== undefined &&
        options.verifyAttestation === undefined,
      snapshot: capturePROVIDER_COREBootstrapSnapshot(
        options.runtime ?? process,
      ),
    }, options);
  const repositoryRoot = executionContext.repositoryRoot;
  const trustedRoot = options.trustedRoot === undefined
    ? undefined
    : resolve(repositoryRoot, options.trustedRoot);
  const artifactRoot = resolve(
    options.evidenceRoot ?? trustedRoot ?? repositoryRoot,
  );
  const runGit = options.git === undefined
    ? options.runGit
    : async ({ args }) => Buffer.from(await options.git(args.slice(2)));
  const snapshot = await capturePROVIDER_COREGitSnapshot(executionContext, {
    ...(runGit === undefined ? {} : { runGit }),
    untrackedFiles: "all",
  });
  const candidate = snapshot.candidate;
  const local = await validatePROVIDER_COREEvidence({
    candidate,
    evidenceRoot: artifactRoot,
    now: options.now,
    readCandidateToolchainPolicy: options.readCandidateToolchainPolicy,
    repositoryRoot,
    safeSnapshotId: snapshot.safeSnapshotId,
    executionContext,
  });
  const packageScan = await validatePROVIDER_COREPackageOutput(
    options.packageOutputRoot ??
      join(artifactRoot, "apps", "desktop", "out"),
    { repositoryRoot },
  );
  const trusted = trustedRoot === undefined
    ? "missing"
    : await validatePROVIDER_CORETrustedEvidence({
      attestationDependencies: {
        ...options.attestationDependencies,
        cwd: repositoryRoot,
        env: executionContext.environment,
        ghExecutable: executionContext.ghExecutable,
      },
      candidate,
      repository:
        options.repository ??
          executionContext.environment.GITHUB_REPOSITORY,
      producerResults: options.producerResults ?? {
        contract:
          executionContext.environment.ONEPIX_PROVIDER_CORE_CONTRACT_RESULT,
        package:
          executionContext.environment.ONEPIX_PROVIDER_CORE_PACKAGE_RESULT,
      },
      runAttempt:
        options.runAttempt ??
          executionContext.environment.GITHUB_RUN_ATTEMPT,
      runId:
        options.runId ?? executionContext.environment.GITHUB_RUN_ID,
      trustedRoot,
      verifyAttestation: options.verifyAttestation,
      workflowRef: options.workflowRef ??
        executionContext.environment.GITHUB_WORKFLOW_REF,
      workflowSha: options.workflowSha ??
        executionContext.environment.GITHUB_WORKFLOW_SHA,
    });
  const result = auditPROVIDER_CORE({
    candidateClean: isPROVIDER_CORECandidate(candidate) && !snapshot.dirty,
    local,
    packageScan,
    trusted,
  });
  if (result.local_status === "LOCAL_PASS") {
    await markGenerationAudited(artifactRoot, candidate);
  }
  console.log(JSON.stringify({
    candidate,
    local,
    packageScan,
    trusted,
    ...result,
  }, null, 2));
  if (
    result.local_status !== "LOCAL_PASS" ||
    (
      options.requireTrusted &&
      result.trusted_evidence_status !== "TRUSTED_EVIDENCE_PASS"
    )
  ) {
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
  return result;
}
