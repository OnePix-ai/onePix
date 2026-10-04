import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";

import { hasMatchingGitHubCertificate } from "../../github-attestation-policy.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepositoryRoot = resolve(dirname(scriptPath), "../../..");
const execFileAsync = promisify(execFile);
const sha256Pattern = /^[a-f0-9]{64}$/u;
const candidatePattern = /^[a-f0-9]{40}$/u;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const evidenceLogKeys = Object.freeze([
  "candidate",
  "command",
  "completedAt",
  "exitCode",
  "id",
  "outputSha256",
  "outputText",
  "provenance",
  "schemaVersion",
  "startedAt",
  "target",
]);
const maxEvidenceBytes = 32 * 1_024 * 1_024;
const maxGateDurationMs = 2 * 60 * 60 * 1_000;
const maxEvidenceWindowMs = 24 * 60 * 60 * 1_000;
const maxClockSkewMs = 5 * 60 * 1_000;

function isSourceRefForEvent(eventName, sourceRef) {
  if (typeof sourceRef !== "string") return false;
  if (eventName === "pull_request") {
    return /^refs\/pull\/[1-9][0-9]*\/merge$/u.test(sourceRef);
  }
  return ["push", "workflow_dispatch"].includes(eventName) &&
    /^refs\/(?:heads|tags)\/.+/u.test(sourceRef);
}

export const MEDIA_RESOURCES_AUDIT_GATES = Object.freeze([
  Object.freeze({ command: "pnpm check", dod: "1,9", id: "check", target: "local" }),
  Object.freeze({ command: "pnpm build", dod: "9", id: "build", target: "local" }),
  Object.freeze({ command: "pnpm test:deterministic-core", dod: "9", id: "test-deterministic-core", target: "local" }),
  Object.freeze({ command: "pnpm test:deterministic-core:coverage", dod: "9", id: "test-deterministic-core-coverage", target: "local" }),
  Object.freeze({ command: "pnpm test:media-resources", dod: "1,3,4,5,6", id: "test-media-resources", target: "local" }),
  Object.freeze({ command: "pnpm test:renderer-layout", dod: "2,6,9", id: "renderer-layout", target: "local" }),
  Object.freeze({ command: "pnpm test:e2e", dod: "6,9", id: "electron-e2e", target: "local" }),
  Object.freeze({ command: "pnpm test:media-resources:visual", dod: "2", id: "visual-macos", target: "darwin-x64" }),
  Object.freeze({ command: "pnpm test:media-resources:visual", dod: "2", id: "visual-windows", target: "win32-x64" }),
  Object.freeze({
    command: "node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release",
    dod: "7,9",
    id: "package-darwin-x64",
    target: "darwin-x64",
  }),
  Object.freeze({
    command: "node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release",
    dod: "7,9",
    id: "package-darwin-arm64",
    target: "darwin-arm64",
  }),
  Object.freeze({
    command: "node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release",
    dod: "7,9",
    id: "package-win32-x64",
    target: "win32-x64",
  }),
  Object.freeze({
    command: "pnpm test:compatibility",
    dod: "9",
    id: "compatibility-contracts",
    target: "local",
  }),
]);

export async function generateMediaResourcesAudit(options = {}) {
  const repositoryRoot = resolve(options.repositoryRoot ?? defaultRepositoryRoot);
  const evidenceDirectory = resolve(
    options.evidencePath ?? resolve(repositoryRoot, "test-results", "media-resources"),
  );
  const expectedCandidate = options.expectedCandidate;
  const now = options.now instanceof Date ? options.now : new Date();
  const loadedRecords = await Promise.all(
    MEDIA_RESOURCES_AUDIT_GATES.map((gate) =>
      loadEvidenceLog({
        evidenceDirectory,
        expectedCandidate,
        gate,
        repositoryRoot,
        verifyEvidence: options.verifyEvidence,
      })
    ),
  );
  const evidenceWindowValid = isEvidenceWindowValid(loadedRecords, now);
  const results = MEDIA_RESOURCES_AUDIT_GATES.map((gate, index) =>
    evaluateGate(gate, loadedRecords[index], evidenceWindowValid)
  );
  const evidenceTimestamp = loadedRecords
    .filter((record) => record.valid && record.verified)
    .map((record) => record.completedAt)
    .sort()
    .at(-1) ?? "NOT_AVAILABLE";
  results.push(await evaluateAllowBuilds(repositoryRoot, evidenceTimestamp));

  const technicalStatus = results.every((result) => result.result === "PASS")
    ? "TECHNICAL_COMPLETE"
    : "TECHNICAL_INCOMPLETE";
  const candidate =
    typeof expectedCandidate === "string" && candidatePattern.test(expectedCandidate)
      ? expectedCandidate
      : "NOT_AVAILABLE";
  const lines = [
    "# Media resources Completion Audit",
    "",
    `- Candidate: \`${escapeInline(candidate)}\``,
    `- Technical status: **${technicalStatus}**`,
    "- Release status: **BLOCKED_FOR_RELEASE**",
    "- Release status can change only after a versioned legal-approval evidence format is implemented.",
    "- PASS requires one GitHub OIDC certificate to cross-bind the fixed workflow/source/run/event identity plus API confirmation of the candidate and completed successful hosted producer job/gate step; the run must be in_progress/null during same-run audit or completed/success afterward.",
    "",
    "| DoD | Gate | Command | Timestamp | Target | Result | Evidence |",
    "|---|---|---|---|---|---|---|",
    ...results.map((result) =>
      `| ${escapeCell(result.dod)} | ${escapeCell(result.id)} | \`${escapeInline(result.command)}\` | ${escapeCell(result.timestamp)} | ${escapeCell(result.target)} | ${result.result} | \`${escapeInline(result.evidencePath)}\` |`
    ),
  ];
  return `${lines.join("\n")}\n`;
}

async function loadEvidenceLog({
  evidenceDirectory,
  expectedCandidate,
  gate,
  repositoryRoot,
  verifyEvidence,
}) {
  const evidenceFile = resolve(evidenceDirectory, `${gate.id}.json`);
  const evidencePath = displayPath(repositoryRoot, evidenceFile);
  try {
    const [metadata, repositoryRealPath, evidenceRealPath] = await Promise.all([
      lstat(evidenceFile),
      realpath(repositoryRoot),
      realpath(evidenceFile),
    ]);
    if (
      !metadata.isFile() ||
      metadata.isSymbolicLink() ||
      metadata.size <= 0 ||
      metadata.size > maxEvidenceBytes ||
      !isContainedPath(repositoryRealPath, evidenceRealPath)
    ) {
      throw new Error("Evidence file metadata is invalid");
    }
    const bytes = await readFile(evidenceFile);
    const parsed = parseEvidenceLog(JSON.parse(bytes.toString("utf8")));
    if (
      parsed.id !== gate.id ||
      (expectedCandidate !== undefined && parsed.candidate !== expectedCandidate) ||
      createHash("sha256").update(parsed.outputText).digest("hex") !==
        parsed.outputSha256 ||
      parsed.command !== gate.command ||
      parsed.target !== gate.target
    ) {
      throw new Error("Evidence log binding is invalid");
    }
    let verified = false;
    if (
      parsed.provenance.kind === "github-actions-oidc" &&
      typeof verifyEvidence === "function"
    ) {
      try {
        verified = await verifyEvidence({
          filePath: evidenceFile,
          gate,
          record: parsed,
        }) === true;
      } catch {
        verified = false;
      }
    }
    return Object.freeze({
      ...parsed,
      evidencePath,
      missing: false,
      valid: true,
      verified,
    });
  } catch (error) {
    return Object.freeze({
      completedAt: "NOT_AVAILABLE",
      evidencePath,
      id: gate.id,
      missing: error?.code === "ENOENT",
      valid: false,
      verified: false,
    });
  }
}

function parseEvidenceLog(value) {
  requireExactKeys(value, evidenceLogKeys);
  if (
    value.schemaVersion !== 1 ||
    typeof value.candidate !== "string" ||
    !candidatePattern.test(value.candidate) ||
    typeof value.command !== "string" ||
    value.command.length === 0 ||
    typeof value.completedAt !== "string" ||
    !timestampPattern.test(value.completedAt) ||
    !Number.isSafeInteger(value.exitCode) ||
    value.exitCode < 0 ||
    typeof value.id !== "string" ||
    typeof value.outputSha256 !== "string" ||
    !sha256Pattern.test(value.outputSha256) ||
    typeof value.outputText !== "string" ||
    value.outputText.length === 0 ||
    typeof value.startedAt !== "string" ||
    !timestampPattern.test(value.startedAt) ||
    typeof value.target !== "string" ||
    !isValidProvenance(value.provenance)
  ) {
    throw new Error("Media resources evidence log is invalid");
  }
  const started = Date.parse(value.startedAt);
  const completed = Date.parse(value.completedAt);
  if (completed < started || completed - started > maxGateDurationMs) {
    throw new Error("Media resources evidence duration is invalid");
  }
  return Object.freeze({ ...value, provenance: Object.freeze({ ...value.provenance }) });
}

function isValidProvenance(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  if (value.kind === "local") {
    return hasExactKeys(value, ["kind", "repository"]) &&
      value.repository === "OnePix-ai/onePix";
  }
  return value.kind === "github-actions-oidc" &&
    hasExactKeys(value, [
      "eventName",
      "job",
      "jobName",
      "kind",
      "repository",
      "runAttempt",
      "runId",
      "runnerEnvironment",
      "sourceRef",
      "sourceSha",
      "workflowRef",
      "workflowSha",
    ]) &&
    ["pull_request", "push", "workflow_dispatch"].includes(value.eventName) &&
    value.repository === "OnePix-ai/onePix" &&
    typeof value.job === "string" &&
    /^[A-Za-z0-9_.-]{1,128}$/u.test(value.job) &&
    typeof value.jobName === "string" &&
    value.jobName.length >= 1 &&
    value.jobName.length <= 128 &&
    typeof value.runAttempt === "string" &&
    /^[1-9][0-9]*$/u.test(value.runAttempt) &&
    typeof value.runId === "string" &&
    /^[1-9][0-9]*$/u.test(value.runId) &&
    value.runnerEnvironment === "github-hosted" &&
    isSourceRefForEvent(value.eventName, value.sourceRef) &&
    typeof value.sourceSha === "string" &&
    candidatePattern.test(value.sourceSha) &&
    typeof value.workflowRef === "string" &&
    value.workflowRef.startsWith("OnePix-ai/onePix/.github/workflows/") &&
    value.workflowRef.includes(".yml@refs/") &&
    typeof value.workflowSha === "string" &&
    candidatePattern.test(value.workflowSha);
}

function isEvidenceWindowValid(records, now) {
  const valid = records.filter((record) => record.valid);
  if (valid.length === 0) return true;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return false;
  const earliest = Math.min(...valid.map((record) => Date.parse(record.startedAt)));
  const latest = Math.max(...valid.map((record) => Date.parse(record.completedAt)));
  return latest - earliest <= maxEvidenceWindowMs &&
    latest <= nowMs + maxClockSkewMs &&
    nowMs - latest <= maxEvidenceWindowMs;
}

function evaluateGate(gate, record, evidenceWindowValid) {
  if (record.missing) {
    return {
      ...gate,
      evidencePath: record.evidencePath,
      result: "MISSING",
      timestamp: "NOT_AVAILABLE",
    };
  }
  const base = {
    ...gate,
    evidencePath: record.evidencePath,
    timestamp: record.completedAt,
  };
  if (!record.valid || !evidenceWindowValid) {
    return { ...base, result: "INVALID" };
  }
  if (record.provenance.kind !== "github-actions-oidc" || !record.verified) {
    return { ...base, result: "UNVERIFIED" };
  }
  return { ...base, result: "PASS" };
}

async function evaluateAllowBuilds(repositoryRoot, timestamp) {
  const evidencePath = "pnpm-workspace.yaml";
  let result = "INVALID";
  try {
    const workspace = parseYaml(await readFile(resolve(repositoryRoot, evidencePath), "utf8"));
    const allowBuilds = workspace?.allowBuilds;
    if (
      allowBuilds !== null &&
      typeof allowBuilds === "object" &&
      !Array.isArray(allowBuilds) &&
      JSON.stringify(Object.keys(allowBuilds).sort()) ===
        JSON.stringify(["electron", "electron-winstaller", "esbuild"]) &&
      Object.values(allowBuilds).every((value) => value === true)
    ) {
      result = "PASS";
    }
  } catch {
    result = "INVALID";
  }
  return {
    command: "inspect pnpm-workspace.yaml allowBuilds",
    dod: "8",
    evidencePath,
    id: "allow-builds",
    result,
    target: "repository",
    timestamp,
  };
}

function requireExactKeys(value, expectedKeys) {
  if (!hasExactKeys(value, expectedKeys)) {
    throw new Error("Media resources evidence value has unexpected fields");
  }
}

function hasExactKeys(value, expectedKeys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function isContainedPath(parent, child) {
  const path = relative(parent, child);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

function displayPath(repositoryRoot, path) {
  const value = relative(repositoryRoot, path).split("\\").join("/");
  return value === "" || value.startsWith("../") ? path : value;
}

function escapeCell(value) {
  return String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
}

function escapeInline(value) {
  return String(value).replaceAll("`", "\\`").replaceAll("\n", " ");
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseArguments(argv) {
  const values = argv[0] === "--" ? argv.slice(1) : [...argv];
  let evidencePath;
  let outputPath;
  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];
    const value = values[index + 1];
    if (value === undefined || (flag !== "--evidence" && flag !== "--output")) {
      throw new Error("Usage: node scripts/quality/media-resources/audit.mjs [--evidence <directory>] [--output <path>]");
    }
    if (flag === "--evidence") evidencePath = value;
    if (flag === "--output") outputPath = value;
  }
  return { evidencePath, outputPath };
}

async function currentCandidate(repositoryRoot) {
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  const candidate = stdout.trim();
  if (!candidatePattern.test(candidate)) {
    throw new Error("Unable to resolve the current candidate commit");
  }
  return candidate;
}

function workflowPathForGate(gate, record) {
  const paths = gate.id === "visual-windows"
    ? [
      ".github/workflows/desktop-build.yml",
      ".github/workflows/media-resources-visual-windows.yml",
    ]
    : [".github/workflows/desktop-build.yml"];
  return paths.find((path) =>
    record?.provenance?.workflowRef?.startsWith(
      `OnePix-ai/onePix/${path}@refs/`,
    )
  );
}

function expectedJob(gate, workflowPath) {
  if (gate.id === "visual-windows") {
    return workflowPath === ".github/workflows/media-resources-visual-windows.yml"
      ? "visual"
      : "media-resources-visual-windows";
  }
  return "package";
}

function expectedJobName(gate) {
  if (gate.id === "visual-windows") return "Windows visual comparison";
  if (gate.id === "package-darwin-arm64") return "macOS arm64";
  if (gate.id === "package-win32-x64") return "Windows x64";
  return "macOS x64";
}

function isAcceptedRunState(run) {
  return (
    run?.status === "in_progress" &&
    run?.conclusion === null
  ) || (
    run?.status === "completed" &&
    run?.conclusion === "success"
  );
}

async function verifyGitHubRun({ gate, record }) {
  const [runResult, jobsResult] = await Promise.all([
    execFileAsync("gh", [
      "api",
      `repos/OnePix-ai/onePix/actions/runs/${record.provenance.runId}`,
    ], { encoding: "utf8", maxBuffer: 8 * 1_024 * 1_024 }),
    execFileAsync("gh", [
      "api",
      `repos/OnePix-ai/onePix/actions/runs/${record.provenance.runId}/jobs?filter=latest&per_page=100`,
    ], { encoding: "utf8", maxBuffer: 8 * 1_024 * 1_024 }),
  ]);
  return verifyGitHubRunData({
    gate,
    jobs: JSON.parse(jobsResult.stdout),
    record,
    run: JSON.parse(runResult.stdout),
  });
}

export async function verifyGitHubAttestation({
  execute = execFileAsync,
  filePath,
  gate,
  record,
}) {
  const workflowPath = workflowPathForGate(gate, record);
  if (workflowPath === undefined) return false;
  const workflowIdentity = `OnePix-ai/onePix/${workflowPath}`;
  if (
    !isValidProvenance(record?.provenance) ||
    !record.provenance.workflowRef.startsWith(`${workflowIdentity}@refs/`)
  ) {
    return false;
  }
  try {
    const result = await execute("gh", [
      "attestation",
      "verify",
      filePath,
      "--repo",
      "OnePix-ai/onePix",
      "--signer-workflow",
      workflowIdentity,
      "--signer-digest",
      record.provenance.workflowSha,
      "--source-digest",
      record.provenance.sourceSha,
      "--source-ref",
      record.provenance.sourceRef,
      "--cert-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      "--deny-self-hosted-runners",
      "--format",
      "json",
    ], { encoding: "utf8", maxBuffer: 16 * 1_024 * 1_024 });
    const parsed = JSON.parse(result.stdout);
    return hasMatchingGitHubCertificate(parsed, record.provenance);
  } catch {
    return false;
  }
}

async function verifyGitHubEvidence(value) {
  const [attestationVerified, runVerified] = await Promise.all([
    verifyGitHubAttestation(value),
    verifyGitHubRun(value),
  ]);
  return attestationVerified && runVerified;
}

export function verifyGitHubRunData({ gate, jobs, record, run }) {
  const workflowPath = workflowPathForGate(gate, record);
  if (workflowPath === undefined) return false;
  const workflowIdentity = `OnePix-ai/onePix/${workflowPath}`;
  if (
    record.provenance.runnerEnvironment !== "github-hosted" ||
    record.provenance.job !== expectedJob(gate, workflowPath) ||
    record.provenance.jobName !== expectedJobName(gate) ||
    !record.provenance.workflowRef.startsWith(`${workflowIdentity}@refs/`)
  ) {
    return false;
  }
  if (
    run?.event !== record.provenance.eventName ||
    run?.head_repository?.full_name !== "OnePix-ai/onePix" ||
    run?.head_sha !== record.candidate ||
    run?.id !== Number(record.provenance.runId) ||
    run?.path !== workflowPath ||
    !isAcceptedRunState(run) ||
    run?.run_attempt !== Number(record.provenance.runAttempt) ||
    !Array.isArray(jobs?.jobs)
  ) {
    return false;
  }
  const job = jobs.jobs.find((candidate) =>
    candidate?.name === record.provenance.jobName &&
    candidate?.status === "completed" &&
    candidate?.conclusion === "success"
  );
  const step = job?.steps?.find((candidate) =>
    candidate?.name === `Media resources gate: ${gate.id}` &&
    candidate?.status === "completed" &&
    candidate?.conclusion === "success"
  );
  if (step === undefined) {
    return false;
  }
  const jobStarted = Date.parse(job.started_at);
  const jobCompleted = Date.parse(job.completed_at);
  const stepStarted = Date.parse(step.started_at);
  const stepCompleted = Date.parse(step.completed_at);
  const evidenceStarted = Date.parse(record.startedAt);
  const evidenceCompleted = Date.parse(record.completedAt);
  return Number.isFinite(jobStarted) &&
    Number.isFinite(jobCompleted) &&
    Number.isFinite(stepStarted) &&
    Number.isFinite(stepCompleted) &&
    stepStarted >= jobStarted - maxClockSkewMs &&
    stepCompleted <= jobCompleted + maxClockSkewMs &&
    evidenceStarted >= stepStarted - maxClockSkewMs &&
    evidenceCompleted <= stepCompleted + maxClockSkewMs;
}

async function main() {
  const argumentsValue = parseArguments(process.argv.slice(2));
  const repositoryRoot = defaultRepositoryRoot;
  const outputPath = resolve(
    argumentsValue.outputPath ?? resolve(repositoryRoot, "docs", "migration", "media-resources-completion-audit.md"),
  );
  const report = await generateMediaResourcesAudit({
    evidencePath: argumentsValue.evidencePath,
    expectedCandidate: await currentCandidate(repositoryRoot),
    repositoryRoot,
    verifyEvidence: verifyGitHubEvidence,
  });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, report, "utf8");
  process.stdout.write(report);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  void main().catch((error) => {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
