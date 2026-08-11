import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

export const PROVIDER_CORE_EVIDENCE_SCHEMA_VERSION = 2;
export const PROVIDER_CORE_LOCAL_TRUST_SCOPE = "local-controlled-checkout-v1";
export const PROVIDER_CORE_TRUSTED_TRUST_SCOPE = "github-actions-attested-v1";

export const PROVIDER_CORE_GENERATION_TRANSITIONS = Object.freeze({
  claimed: Object.freeze(["canonical-running", "failed"]),
  "canonical-running": Object.freeze(["canonical-passed", "failed"]),
  "canonical-passed": Object.freeze(["repeat-running", "failed"]),
  "repeat-running": Object.freeze(["repeat-passed", "failed"]),
  "repeat-passed": Object.freeze(["audited", "failed"]),
  audited: Object.freeze([]),
  failed: Object.freeze([]),
});

export const PROVIDER_CORE_RUNTIME_TARGETS = Object.freeze([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const generationPattern =
  /^provider-core-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const localRunPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){1,7}$/u;
const decimalPattern = /^[1-9][0-9]{0,19}$/u;
const versionPattern =
  /^(?:v)?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const maximumLocalRunLength = 96;
const maximumRepositoryLength = 256;
const maximumVersionLength = 64;
const maximumWorkflowRefLength = 512;
const identityKeys = Object.freeze([
  "candidate",
  "command_set_sha256",
  "generation_id",
  "lockfile_sha256",
  "safe_snapshot_id",
  "safe_snapshot_sha256",
  "schema_version",
  "toolchain_policy_sha256",
  "trust_scope",
]);

function invalid(kind) {
  throw new TypeError(`PROVIDER_CORE ${kind} is invalid`);
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  return isPlainRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

function boundedString(value, maximum = 4_096, minimum = 1) {
  return typeof value === "string" &&
    value.length >= minimum &&
    value.length <= maximum &&
    !value.includes("\0");
}

function boundedPattern(value, pattern, maximum) {
  return boundedString(value, maximum) && pattern.test(value);
}

function exactCandidate(value) {
  return boundedPattern(value, candidatePattern, 40);
}

function exactDecimal(value) {
  return boundedPattern(value, decimalPattern, 20);
}

function exactGenerationId(value) {
  return boundedPattern(value, generationPattern, 61);
}

function exactLocalRunId(value) {
  return boundedPattern(value, localRunPattern, maximumLocalRunLength);
}

function exactSha256(value) {
  return boundedPattern(value, sha256Pattern, 64);
}

function exactVersion(value) {
  return boundedPattern(value, versionPattern, maximumVersionLength);
}

function exactIsoTimestamp(value) {
  if (!boundedString(value, 32)) return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) &&
    new Date(milliseconds).toISOString() === value;
}

function validInterval(startedAt, completedAt) {
  return exactIsoTimestamp(startedAt) &&
    exactIsoTimestamp(completedAt) &&
    Date.parse(completedAt) >= Date.parse(startedAt);
}

function relativeEvidencePath(value) {
  return boundedString(value, 4_096) &&
    !isAbsolute(value) &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    value.split("/").every((segment) =>
      segment !== "" && segment !== "." && segment !== "..");
}

function recursivelyFreeze(value) {
  if (Array.isArray(value)) {
    for (const child of value) recursivelyFreeze(child);
    return Object.freeze(value);
  }
  if (isPlainRecord(value)) {
    for (const child of Object.values(value)) recursivelyFreeze(child);
    return Object.freeze(value);
  }
  return value;
}

function canonicalValue(value, seen) {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("evidence JSON");
    return value;
  }
  if (typeof value !== "object" || seen.has(value)) {
    invalid("evidence JSON");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > 4_096) invalid("evidence JSON");
      return value.map((entry) => canonicalValue(entry, seen));
    }
    if (!isPlainRecord(value)) invalid("evidence JSON");
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (!boundedString(key, 512, 0)) invalid("evidence JSON");
      result[key] = canonicalValue(value[key], seen);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value, new Set()));
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function parseJsonExact(bytes, maximumBytes = 16 * 1_024 * 1_024) {
  const source = Buffer.from(bytes);
  if (
    source.length < 3 ||
    source.length > maximumBytes ||
    source.at(-1) !== 0x0a
  ) {
    invalid("evidence JSON");
  }
  let value;
  try {
    value = JSON.parse(source.subarray(0, -1).toString("utf8"));
  } catch {
    invalid("evidence JSON");
  }
  if (`${canonicalJson(value)}\n` !== source.toString("utf8")) {
    invalid("evidence JSON");
  }
  return value;
}

function extractIdentity(value) {
  return Object.fromEntries(identityKeys.map((key) => [key, value[key]]));
}

export function parsePROVIDER_COREIdentity(value) {
  if (
    !hasExactKeys(value, identityKeys) ||
    !exactCandidate(value.candidate) ||
    !exactSha256(value.command_set_sha256) ||
    !exactGenerationId(value.generation_id) ||
    !exactSha256(value.lockfile_sha256) ||
    !exactSha256(value.safe_snapshot_sha256) ||
    !boundedString(value.safe_snapshot_id, 92) ||
    value.safe_snapshot_id !==
      `provider-core_safe_snapshot_${value.safe_snapshot_sha256}` ||
    value.schema_version !== PROVIDER_CORE_EVIDENCE_SCHEMA_VERSION ||
    !exactSha256(value.toolchain_policy_sha256) ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) {
    invalid("evidence identity");
  }
  return recursivelyFreeze({ ...value });
}

function parseIdentityFromRecord(value) {
  if (!isPlainRecord(value)) invalid("evidence record");
  return parsePROVIDER_COREIdentity(extractIdentity(value));
}

export function samePROVIDER_COREIdentity(left, right) {
  try {
    return canonicalJson(parseIdentityFromRecord(left)) ===
      canonicalJson(parseIdentityFromRecord(right));
  } catch {
    return false;
  }
}

function exactToolchainPolicy(value, identity) {
  const keys = [
    "actionSetupSha",
    "candidate",
    "kind",
    "packageJsonBlob",
    "pnpmLockBlob",
    "policyManifestBlob",
    "policySourceSha256",
    "pnpmVersion",
    "schemaVersion",
    "workflowSetupCount",
    "workflowTreeSha256",
  ];
  if (
    !hasExactKeys(value, keys) ||
    !exactCandidate(value.actionSetupSha) ||
    value.candidate !== identity.candidate ||
    value.kind !== "provider-core-repository-toolchain-policy" ||
    !exactCandidate(value.packageJsonBlob) ||
    !exactCandidate(value.pnpmLockBlob) ||
    !exactCandidate(value.policyManifestBlob) ||
    !exactSha256(value.policySourceSha256) ||
    !exactVersion(value.pnpmVersion) ||
    value.schemaVersion !== 2 ||
    !Number.isSafeInteger(value.workflowSetupCount) ||
    value.workflowSetupCount < 1 ||
    value.workflowSetupCount > 64 ||
    !exactSha256(value.workflowTreeSha256) ||
    sha256(canonicalJson(value)) !== identity.toolchain_policy_sha256
  ) {
    invalid("toolchain policy evidence");
  }
  return value;
}

function parseBoundedArgs(value) {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((entry) => !boundedString(entry, 4_096, 0))
  ) {
    invalid("command evidence");
  }
  return value;
}

function parseCommand(value) {
  const keys = [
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
  ];
  if (
    !hasExactKeys(value, keys) ||
    !parseBoundedArgs(value.args) ||
    !exactSha256(value.commandSha256) ||
    !validInterval(value.startedAt, value.completedAt) ||
    !boundedString(value.executable, 512) ||
    value.exitCode !== 0 ||
    value.externalConnections !== 0 ||
    !Number.isSafeInteger(value.loopbackConnections) ||
    value.loopbackConnections < 0 ||
    value.loopbackConnections > 1_000_000 ||
    !Number.isSafeInteger(value.nestedSessions) ||
    value.nestedSessions < 0 ||
    value.nestedSessions > 1_000 ||
    !exactSha256(value.outputSha256)
  ) {
    invalid("command evidence");
  }
  return value;
}

function parseEvidenceBinding(value) {
  if (
    !hasExactKeys(value, ["path", "sha256"]) ||
    !relativeEvidencePath(value.path) ||
    !exactSha256(value.sha256)
  ) {
    invalid("output evidence binding");
  }
  return value;
}

function parseVersionProbe(value, policy) {
  const keys = [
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
  ];
  if (
    !hasExactKeys(value, keys) ||
    value.actionSetupSha !== policy.actionSetupSha ||
    !parseBoundedArgs(value.args) ||
    !exactSha256(value.commandSha256) ||
    !validInterval(value.startedAt, value.completedAt) ||
    value.executable !== "node" ||
    value.exitCode !== 0 ||
    value.externalConnections !== 0 ||
    value.kind !== "repository-policy" ||
    !Number.isSafeInteger(value.loopbackConnections) ||
    value.loopbackConnections < 0 ||
    !Number.isSafeInteger(value.nestedSessions) ||
    value.nestedSessions < 0 ||
    !exactSha256(value.outputSha256) ||
    value.policySourceSha256 !== policy.policySourceSha256 ||
    value.workflowSetupCount !== policy.workflowSetupCount
  ) {
    invalid("repository policy evidence");
  }
  return value;
}

function runRecordKeys(attempt) {
  return [
    ...identityKeys,
    "architecture",
    "commands",
    "completedAt",
    "dirty",
    "evidence",
    "nodeVersion",
    "platform",
    "pnpmVersion",
    "pnpmVersionSource",
    "runId",
    "startedAt",
    "status",
    "toolchainPolicy",
    "versionEvidence",
    "versionProbe",
    ...(attempt ? ["repeatAttempt"] : []),
  ];
}

function parseRunRecord(value, attempt) {
  const identity = parseIdentityFromRecord(value);
  if (
    !hasExactKeys(value, runRecordKeys(attempt)) ||
    !boundedString(value.architecture, 64) ||
    !Array.isArray(value.commands) ||
    value.commands.length !== 7 ||
    !Array.isArray(value.evidence) ||
    value.evidence.length !== 7 ||
    !validInterval(value.startedAt, value.completedAt) ||
    value.dirty !== false ||
    !exactVersion(value.nodeVersion) ||
    !boundedString(value.platform, 64) ||
    !exactVersion(value.pnpmVersion) ||
    value.pnpmVersionSource !== "repository-policy" ||
    !exactLocalRunId(value.runId) ||
    value.status !== "PASS" ||
    (
      attempt &&
      (
        !Number.isSafeInteger(value.repeatAttempt) ||
        value.repeatAttempt < 1 ||
        value.repeatAttempt > 20
      )
    )
  ) {
    invalid(attempt ? "attempt evidence record" : "canonical evidence record");
  }
  const policy = exactToolchainPolicy(value.toolchainPolicy, identity);
  if (
    value.pnpmVersion !== policy.pnpmVersion ||
    !hasExactKeys(value.versionEvidence, ["path", "sha256"])
  ) {
    invalid(attempt ? "attempt evidence record" : "canonical evidence record");
  }
  parseVersionProbe(value.versionProbe, policy);
  parseEvidenceBinding(value.versionEvidence);
  for (const command of value.commands) parseCommand(command);
  for (const binding of value.evidence) parseEvidenceBinding(binding);
  return recursivelyFreeze(value);
}

export function parsePROVIDER_CORECanonicalRecord(value) {
  return parseRunRecord(value, false);
}

export function parsePROVIDER_COREAttemptRecord(value) {
  return parseRunRecord(value, true);
}

function parseAttemptSummary(value) {
  const keys = [
    "attempt",
    "candidate",
    "commandOutputHashes",
    "evidenceSha256",
    "runId",
    "status",
  ];
  if (
    !hasExactKeys(value, keys) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 1 ||
    value.attempt > 20 ||
    !exactCandidate(value.candidate) ||
    !Array.isArray(value.commandOutputHashes) ||
    value.commandOutputHashes.length !== 7 ||
    value.commandOutputHashes.some((digest) => !exactSha256(digest)) ||
    !exactSha256(value.evidenceSha256) ||
    !exactLocalRunId(value.runId) ||
    value.status !== "PASS"
  ) {
    invalid("repeat attempt summary");
  }
  return value;
}

export function parsePROVIDER_CORERepeatSummaryRecord(value) {
  const keys = [
    ...identityKeys,
    "attemptSetSha256",
    "attempts",
    "completedAt",
    "startedAt",
    "status",
  ];
  const identity = parseIdentityFromRecord(value);
  if (
    !hasExactKeys(value, keys) ||
    !exactSha256(value.attemptSetSha256) ||
    !Array.isArray(value.attempts) ||
    value.attempts.length !== 20 ||
    !validInterval(value.startedAt, value.completedAt) ||
    value.status !== "PASS"
  ) {
    invalid("repeat summary record");
  }
  const runIds = new Set();
  for (const [index, attempt] of value.attempts.entries()) {
    parseAttemptSummary(attempt);
    if (
      attempt.attempt !== index + 1 ||
      attempt.candidate !== identity.candidate ||
      runIds.has(attempt.runId)
    ) {
      invalid("repeat summary record");
    }
    runIds.add(attempt.runId);
  }
  if (value.attemptSetSha256 !== sha256(JSON.stringify(value.attempts))) {
    invalid("repeat summary record");
  }
  return recursivelyFreeze(value);
}

export function parsePROVIDER_COREGenerationRecord(value) {
  const keys = [
    ...identityKeys,
    "claimed_at",
    "status",
    "updated_at",
  ];
  try {
    parseIdentityFromRecord(value);
  } catch {
    invalid("evidence generation");
  }
  if (
    !hasExactKeys(value, keys) ||
    !exactIsoTimestamp(value.claimed_at) ||
    !exactIsoTimestamp(value.updated_at) ||
    Date.parse(value.updated_at) < Date.parse(value.claimed_at) ||
    !Object.hasOwn(PROVIDER_CORE_GENERATION_TRANSITIONS, value.status)
  ) {
    invalid("evidence generation");
  }
  return recursivelyFreeze(value);
}

export function assertPROVIDER_COREGenerationTransition(previous, next) {
  const current = parsePROVIDER_COREGenerationRecord(previous);
  const candidate = parsePROVIDER_COREGenerationRecord(next);
  const allowed = PROVIDER_CORE_GENERATION_TRANSITIONS[current.status];
  if (
    !allowed?.includes(candidate.status) ||
    !samePROVIDER_COREIdentity(current, candidate) ||
    current.claimed_at !== candidate.claimed_at ||
    Date.parse(candidate.updated_at) < Date.parse(current.updated_at)
  ) {
    throw new Error("PROVIDER_CORE evidence generation transition is invalid");
  }
  return candidate;
}

export function assertPROVIDER_COREExpectedGeneration(current, expected) {
  const parsedCurrent = parsePROVIDER_COREGenerationRecord(current);
  const parsedExpected = parsePROVIDER_COREGenerationRecord(expected);
  if (canonicalJson(parsedCurrent) !== canonicalJson(parsedExpected)) {
    throw new Error("PROVIDER_CORE evidence generation does not match the active run");
  }
  return parsedCurrent;
}

export function parsePROVIDER_CORETrustedRecord(value) {
  const keys = [
    "candidate",
    "created_at",
    "invocation_id",
    "job",
    "lane",
    "platform",
    "producer_result",
    "repository",
    "run_attempt",
    "run_id",
    "runtime_target",
    "schema_version",
    "source_digest",
    "status",
    "subject_path",
    "subject_sha256",
    "trust_scope",
    "workflow_ref",
    "workflow_sha",
  ];
  const workflowPattern =
    /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/\.github\/workflows\/desktop-build\.yml@([^\0\s]{1,256})$/u;
  const workflow = boundedString(
    value?.workflow_ref,
    maximumWorkflowRefLength,
  )
    ? workflowPattern.exec(value.workflow_ref)
    : null;
  const runtimeTargetValid = value?.lane === "contract"
    ? value.runtime_target === null && value.platform === "darwin-x64"
    : value?.lane === "package" &&
      PROVIDER_CORE_RUNTIME_TARGETS.includes(value.runtime_target) &&
      value.platform === value.runtime_target;
  const expectedJob = value?.lane === "contract"
    ? "provider-core-contract"
    : value?.lane === "package" ? "package" : undefined;
  const invocation = typeof value?.repository === "string"
    ? `https://github.com/${value.repository}/actions/runs/${value.run_id}/attempts/${value.run_attempt}`
    : undefined;
  if (
    !hasExactKeys(value, keys) ||
    !exactCandidate(value.candidate) ||
    !exactIsoTimestamp(value.created_at) ||
    value.job !== expectedJob ||
    value.invocation_id !== invocation ||
    !["contract", "package"].includes(value.lane) ||
    !runtimeTargetValid ||
    value.producer_result !== "success" ||
    workflow === null ||
    !boundedString(value.repository, maximumRepositoryLength) ||
    value.repository !== workflow[1] ||
    !exactDecimal(value.run_attempt) ||
    !exactDecimal(value.run_id) ||
    value.schema_version !== PROVIDER_CORE_EVIDENCE_SCHEMA_VERSION ||
    value.source_digest !== value.candidate ||
    value.status !== "PASS" ||
    !relativeEvidencePath(value.subject_path) ||
    !exactSha256(value.subject_sha256) ||
    value.trust_scope !== PROVIDER_CORE_TRUSTED_TRUST_SCOPE ||
    !exactCandidate(value.workflow_sha) ||
    value.workflow_sha !== value.candidate
  ) {
    invalid("trusted evidence record");
  }
  return recursivelyFreeze(value);
}

export function isPROVIDER_CORECandidate(value) {
  return exactCandidate(value);
}

export function isPROVIDER_CORESha256(value) {
  return exactSha256(value);
}

export function isPROVIDER_CORETimestamp(value) {
  return exactIsoTimestamp(value);
}

export function isPROVIDER_CORERelativePath(value) {
  return relativeEvidencePath(value);
}
