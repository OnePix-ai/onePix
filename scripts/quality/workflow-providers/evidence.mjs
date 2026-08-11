import {
  PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  isProviderCoreCandidate,
  isProviderCoreTimestamp,
} from "../provider-core/evidence-schema.mjs";

export const WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION = 2;
export const WORKFLOW_PROVIDERS_REPEAT_ATTEMPTS = 20;
export const WORKFLOW_PROVIDERS_REPEAT_SCENARIOS = Object.freeze([
  "submit",
  "collect",
  "cancel",
  "ambiguous-submission",
]);
export const WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES = Object.freeze([
  "ComfyUI workflow adapter clones the pinned graph, binds exact parameters and upload results, and submits once",
  "ComfyUI workflow adapter collects a matching HTTP history and materializes only validated bound outputs",
  "ComfyUI workflow adapter deletes only the exact owned pending prompt",
  "RunningHub workflow execution submits exactly once and maps transmitted failures or malformed success to non-retryable SUBMISSION_UNKNOWN",
]);
export const WORKFLOW_PROVIDERS_GATE_PHASES = Object.freeze([
  "check",
  "workflow-checks",
  "focused-tests",
  "coverage",
  "repeat",
  "e2e",
  "desktop-build",
  "package-native-smoke",
]);
const generationIdPattern =
  /^provider-core-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const safeSnapshotIdPattern = /^provider-core_safe_snapshot_[a-f0-9]{64}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const generationStatuses = new Set([
  "audited",
  "coverage-passed",
  "failed",
  "gate-passed",
  "gate-running",
  "repeat-passed",
  "repeat-running",
]);

function exactKeys(value, keys) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

function percentage(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function validIdentity(value) {
  return isProviderCoreCandidate(value.candidate) &&
    generationIdPattern.test(value.generation_id) &&
    safeSnapshotIdPattern.test(value.safe_snapshot_id) &&
    sha256Pattern.test(value.safe_snapshot_sha256);
}

function identity(input) {
  return {
    candidate: input.candidate,
    generation_id: input.generationId,
    safe_snapshot_id: input.safeSnapshotId,
    safe_snapshot_sha256: input.safeSnapshotSha256,
  };
}

export function sameWorkflowProvidersIdentity(left, right) {
  return left.candidate === right.candidate &&
    left.generation_id === right.generation_id &&
    left.safe_snapshot_id === right.safe_snapshot_id &&
    left.safe_snapshot_sha256 === right.safe_snapshot_sha256;
}

export function parseWorkflowProvidersRepeatReport(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 16 * 1024 * 1024) {
    throw new Error("Workflow providers repeat JSON result is invalid");
  }
  let report;
  try {
    report = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("Workflow providers repeat JSON result is invalid");
  }
  if (report?.success !== true || !Array.isArray(report.testResults)) {
    throw new Error("Workflow providers repeat JSON result is invalid");
  }
  const selected = new Set(WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES);
  const tests = report.testResults.flatMap((file) =>
    Array.isArray(file?.assertionResults)
      ? file.assertionResults
        .filter(({ fullName }) => selected.has(fullName))
        .map(({ fullName, status }) => ({ name: fullName, status }))
      : []);
  if (tests.length !== WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES.length) {
    throw new Error("Workflow providers repeat must pass all four exact scenarios once");
  }
  for (const expected of WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES) {
    const matches = tests.filter(({ name, status }) =>
      name === expected && status === "passed");
    if (matches.length !== 1) {
      throw new Error("Workflow providers repeat must pass all four exact scenarios once");
    }
  }
  return Object.freeze(WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES.map((name) => Object.freeze({
    name,
    status: "passed",
  })));
}

export function parseWorkflowProvidersCoverageRecord(value) {
  if (
    !exactKeys(value, [
      "branches",
      "candidate",
      "completed_at",
      "external_connections",
      "generation_id",
      "kind",
      "lines",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    value.external_connections !== 0 ||
    value.kind !== "coverage" ||
    !percentage(value.lines) ||
    !percentage(value.branches) ||
    value.lines < 85 ||
    value.branches < 80 ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("Workflow providers coverage evidence is invalid");
  return Object.freeze({ ...value });
}

function parseAttempt(value, index) {
  if (
    !exactKeys(value, [
      "attempt",
      "external_connections",
      "scenarios",
      "status",
    ]) ||
    value.attempt !== index + 1 ||
    value.external_connections !== 0 ||
    !Array.isArray(value.scenarios) ||
    value.scenarios.length !== WORKFLOW_PROVIDERS_REPEAT_SCENARIOS.length ||
    value.scenarios.some((scenario, scenarioIndex) =>
      scenario !== WORKFLOW_PROVIDERS_REPEAT_SCENARIOS[scenarioIndex]) ||
    value.status !== "PASS"
  ) throw new TypeError("Workflow providers repeat requires exactly 20 valid attempts");
  return Object.freeze({ ...value, scenarios: WORKFLOW_PROVIDERS_REPEAT_SCENARIOS });
}

export function parseWorkflowProvidersRepeatRecord(value) {
  if (
    !exactKeys(value, [
      "attempts",
      "candidate",
      "completed_at",
      "external_connections",
      "generation_id",
      "kind",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    value.external_connections !== 0 ||
    value.kind !== "repeat" ||
    !Array.isArray(value.attempts) ||
    value.attempts.length !== WORKFLOW_PROVIDERS_REPEAT_ATTEMPTS ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("Workflow providers repeat requires exactly 20 valid attempts");
  return Object.freeze({
    ...value,
    attempts: Object.freeze(value.attempts.map(parseAttempt)),
  });
}

export function parseWorkflowProvidersGenerationRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "generation_id",
      "kind",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
      "updated_at",
    ]) ||
    !validIdentity(value) ||
    value.kind !== "generation" ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    !generationStatuses.has(value.status) ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE ||
    !isProviderCoreTimestamp(value.updated_at)
  ) throw new TypeError("Workflow providers generation evidence is invalid");
  return Object.freeze({ ...value });
}

export function parseWorkflowProvidersGateRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "generation_id",
      "kind",
      "phases",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "started_at",
      "status",
      "trust_scope",
    ]) ||
    !isProviderCoreCandidate(value.candidate) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    !generationIdPattern.test(value.generation_id) ||
    value.kind !== "gate" ||
    !Array.isArray(value.phases) ||
    value.phases.length !== WORKFLOW_PROVIDERS_GATE_PHASES.length ||
    value.phases.some((phase, index) =>
      !exactKeys(phase, ["path", "sha256"]) ||
      phase.path !== `phase-${String(index + 1).padStart(2, "0")}.json` ||
      !sha256Pattern.test(phase.sha256)) ||
    !validIdentity(value) ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    !isProviderCoreTimestamp(value.started_at) ||
    Date.parse(value.started_at) > Date.parse(value.completed_at) ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("Workflow providers full gate evidence is invalid");
  return Object.freeze({
    ...value,
    phases: Object.freeze(value.phases.map((phase) => Object.freeze({ ...phase }))),
  });
}

export function parseWorkflowProvidersPhaseRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "details",
      "external_connections",
      "generation_id",
      "index",
      "kind",
      "name",
      "output_path",
      "output_sha256",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "started_at",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !Number.isSafeInteger(value.index) ||
    value.index < 1 ||
    value.index > WORKFLOW_PROVIDERS_GATE_PHASES.length ||
    value.name !== WORKFLOW_PROVIDERS_GATE_PHASES[value.index - 1] ||
    value.kind !== "phase" ||
    value.external_connections !== (value.name === "check" ? null : 0) ||
    value.output_path !== `phase-${String(value.index).padStart(2, "0")}.log` ||
    !sha256Pattern.test(value.output_sha256) ||
    value.details === null ||
    typeof value.details !== "object" ||
    Array.isArray(value.details) ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    !isProviderCoreTimestamp(value.started_at) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    Date.parse(value.started_at) > Date.parse(value.completed_at) ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("Workflow providers phase evidence is invalid");
  return Object.freeze({ ...value, details: Object.freeze({ ...value.details }) });
}

export function parseWorkflowProvidersAttemptRecord(value) {
  if (
    !exactKeys(value, [
      "attempt",
      "candidate",
      "external_connections",
      "generation_id",
      "output_path",
      "output_sha256",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "scenarios",
      "status",
      "tests",
    ]) ||
    !validIdentity(value) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 1 ||
    value.attempt > WORKFLOW_PROVIDERS_REPEAT_ATTEMPTS ||
    value.external_connections !== 0 ||
    value.output_path !== `attempt-${String(value.attempt).padStart(2, "0")}-result.json` ||
    !sha256Pattern.test(value.output_sha256) ||
    !Array.isArray(value.scenarios) ||
    value.scenarios.length !== WORKFLOW_PROVIDERS_REPEAT_SCENARIOS.length ||
    value.scenarios.some((scenario, index) => scenario !== WORKFLOW_PROVIDERS_REPEAT_SCENARIOS[index]) ||
    value.status !== "PASS" ||
    !Array.isArray(value.tests) ||
    value.tests.length !== WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES.length ||
    value.tests.some((test, index) =>
      !exactKeys(test, ["name", "status"]) ||
      test.name !== WORKFLOW_PROVIDERS_REPEAT_TEST_NAMES[index] ||
      test.status !== "passed")
  ) throw new TypeError("Workflow providers attempt evidence is invalid");
  return Object.freeze({
    ...value,
    scenarios: WORKFLOW_PROVIDERS_REPEAT_SCENARIOS,
    tests: Object.freeze(value.tests.map((test) => Object.freeze({ ...test }))),
  });
}

export function parseWorkflowProvidersAuditRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "generation_id",
      "kind",
      "local_status",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trusted_ci_status",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    value.kind !== "audit" ||
    value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trusted_ci_status !== "DEFERRED_NOT_RUN"
  ) throw new TypeError("Workflow providers audit evidence is invalid");
  return Object.freeze({ ...value });
}

export function createWorkflowProvidersCoverageRecord(input) {
  return parseWorkflowProvidersCoverageRecord({
    branches: input.branches,
    ...identity(input),
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    kind: "coverage",
    lines: input.lines,
    schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createWorkflowProvidersRepeatRecord(input) {
  return parseWorkflowProvidersRepeatRecord({
    attempts: input.attempts,
    ...identity(input),
    completed_at: input.completedAt,
    external_connections: 0,
    kind: "repeat",
    schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createWorkflowProvidersGenerationRecord(input) {
  return parseWorkflowProvidersGenerationRecord({
    ...identity(input),
    kind: "generation",
    schema_version: WORKFLOW_PROVIDERS_EVIDENCE_SCHEMA_VERSION,
    status: input.status,
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    updated_at: input.updatedAt,
  });
}
