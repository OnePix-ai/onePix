import { isProxy } from "node:util/types";

import {
  PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  canonicalJson,
  isProviderCoreCandidate,
  isProviderCoreTimestamp,
  sha256,
} from "../provider-core/evidence-schema.mjs";
import {
  PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
  PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
  PROVIDER_VERIFICATION_REPEAT_TEST_NAMES,
} from "./repeat.mjs";

export const PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION = 1;
export const PROVIDER_VERIFICATION_REPEAT_ATTEMPTS = 20;
export const PROVIDER_VERIFICATION_GATE_PHASES = Object.freeze([
  "check",
  "provider-compatibility",
  "provider-contracts",
  "fixture-matrix",
  "coverage",
  "repeat",
  "e2e",
  "desktop-build",
  "package-verification",
  "native-smoke",
  "production-scan",
]);

const generationIdPattern =
  /^provider-core-generation-[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const safeSnapshotIdPattern = /^provider-core_safe_snapshot_[a-f0-9]{64}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const requirementPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+){1,7}$/u;
const generationStatuses = new Set([
  "audited",
  "coverage-passed",
  "failed",
  "fixture-matrix-passed",
  "gate-passed",
  "gate-running",
  "repeat-passed",
  "repeat-running",
]);

function dataDescriptors(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value)
  ) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some((key) => typeof key !== "string")) return null;
  for (const descriptor of Object.values(descriptors)) {
    if (!("value" in descriptor) || descriptor.enumerable !== true) return null;
  }
  return descriptors;
}

function exactKeys(value, keys) {
  const descriptors = dataDescriptors(value);
  if (descriptors === null) return false;
  const actual = Object.keys(descriptors);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(descriptors, key));
}

function arrayDataValues(value, maximum = 1_024) {
  if (!Array.isArray(value) || isProxy(value) || value.length > maximum) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const expected = new Set([
    "length",
    ...Array.from({ length: value.length }, (_item, index) => String(index)),
  ]);
  if (Reflect.ownKeys(descriptors).some((key) => typeof key !== "string" || !expected.has(key))) {
    return null;
  }
  const values = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[index];
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      return null;
    }
    values.push(descriptor.value);
  }
  return values;
}

function percentage(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function zeroCost(value) {
  return value.external_connections === 0 && value.paid_operations === 0;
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

function clonePlainData(value, seen = new WeakSet(), depth = 0) {
  if (depth > 16) throw new TypeError("ProviderVerification evidence exceeds the data depth limit");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > 65_536) throw new TypeError("ProviderVerification evidence string is too large");
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("ProviderVerification evidence number is invalid");
    }
    return value;
  }
  if (typeof value !== "object" || isProxy(value)) {
    throw new TypeError("ProviderVerification evidence must contain only plain data");
  }
  if (seen.has(value)) throw new TypeError("ProviderVerification evidence must not be cyclic");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const values = arrayDataValues(value);
      if (values === null) throw new TypeError("ProviderVerification evidence array is invalid");
      return Object.freeze(values.map((item) => clonePlainData(item, seen, depth + 1)));
    }

    const descriptors = dataDescriptors(value);
    if (descriptors === null || Object.keys(descriptors).length > 256) {
      throw new TypeError("ProviderVerification evidence object is invalid");
    }
    const result = {};
    for (const [key, descriptor] of Object.entries(descriptors)) {
      result[key] = clonePlainData(descriptor.value, seen, depth + 1);
    }
    return Object.freeze(result);
  } finally {
    seen.delete(value);
  }
}

function freezeRecord(value) {
  return clonePlainData(value);
}

function sortedUniqueStrings(value, pattern, minimum, maximum) {
  const values = arrayDataValues(value, maximum);
  if (values === null || values.length < minimum) return false;
  const seen = new Set();
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    if (typeof item !== "string" || !pattern.test(item) || seen.has(item)) return false;
    if (index > 0 && values[index - 1] >= item) return false;
    seen.add(item);
  }
  return true;
}

function exactStringArray(value, expected) {
  const values = arrayDataValues(value, expected.length);
  return values !== null &&
    values.length === expected.length &&
    values.every((item, index) => item === expected[index]);
}

export function sameProviderVerificationIdentity(left, right) {
  if (isProxy(left) || isProxy(right)) return false;
  try {
    const leftDescriptors = dataDescriptors(left);
    const rightDescriptors = dataDescriptors(right);
    const keys = [
      "candidate",
      "generation_id",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
    ];
    if (
      leftDescriptors === null ||
      rightDescriptors === null ||
      keys.some((key) => !Object.hasOwn(leftDescriptors, key) || !Object.hasOwn(rightDescriptors, key))
    ) return false;
    const leftIdentity = Object.fromEntries(keys.map((key) => [key, leftDescriptors[key].value]));
    const rightIdentity = Object.fromEntries(keys.map((key) => [key, rightDescriptors[key].value]));
    return validIdentity(leftIdentity) && validIdentity(rightIdentity) &&
      keys.every((key) => leftIdentity[key] === rightIdentity[key]);
  } catch {
    return false;
  }
}

export function providerVerificationRecordSha256(record) {
  return sha256(Buffer.from(`${canonicalJson(freezeRecord(record))}\n`));
}

export function parseProviderVerificationCoverageRecord(value) {
  if (
    !exactKeys(value, [
      "branches",
      "candidate",
      "completed_at",
      "external_connections",
      "functions",
      "generation_id",
      "kind",
      "lines",
      "paid_operations",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "statements",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    !zeroCost(value) ||
    value.kind !== "coverage" ||
    !percentage(value.lines) ||
    !percentage(value.branches) ||
    !percentage(value.functions) ||
    !percentage(value.statements) ||
    value.lines < 85 ||
    value.branches < 80 ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification coverage evidence is invalid");
  return freezeRecord(value);
}

export function parseProviderVerificationFixtureMatrixRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "external_connections",
      "generation_id",
      "kind",
      "paid_operations",
      "report_path",
      "report_sha256",
      "requirements",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    !zeroCost(value) ||
    value.kind !== "fixture-matrix" ||
    value.report_path !== "fixture-matrix-result.json" ||
    !sha256Pattern.test(value.report_sha256) ||
    !sortedUniqueStrings(value.requirements, requirementPattern, 1, 512) ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification fixture matrix evidence is invalid");
  return freezeRecord(value);
}

function parseRepeatAttempt(value, index) {
  if (
    !exactKeys(value, [
      "attempt",
      "external_connections",
      "paid_operations",
      "safe_result_sha256",
      "scenarios",
      "status",
    ]) ||
    value.attempt !== index + 1 ||
    !zeroCost(value) ||
    value.safe_result_sha256 !== PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256 ||
    !exactStringArray(value.scenarios, PROVIDER_VERIFICATION_REPEAT_SCENARIOS) ||
    value.status !== "PASS"
  ) throw new TypeError("ProviderVerification repeat requires exactly 20 valid attempts");
  return freezeRecord(value);
}

export function parseProviderVerificationRepeatRecord(value) {
  if (
    !exactKeys(value, [
      "attempts",
      "candidate",
      "completed_at",
      "external_connections",
      "generation_id",
      "kind",
      "paid_operations",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    !zeroCost(value) ||
    value.kind !== "repeat" ||
    arrayDataValues(value.attempts, PROVIDER_VERIFICATION_REPEAT_ATTEMPTS)?.length !== PROVIDER_VERIFICATION_REPEAT_ATTEMPTS ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification repeat requires exactly 20 valid attempts");
  const attemptValues = arrayDataValues(value.attempts, PROVIDER_VERIFICATION_REPEAT_ATTEMPTS);
  const attempts = attemptValues.map((attempt, index) =>
    parseRepeatAttempt(attempt, index)
  );
  return Object.freeze({ ...freezeRecord(value), attempts: Object.freeze(attempts) });
}

export function parseProviderVerificationGenerationRecord(value) {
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
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    !generationStatuses.has(value.status) ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE ||
    !isProviderCoreTimestamp(value.updated_at)
  ) throw new TypeError("ProviderVerification generation evidence is invalid");
  return freezeRecord(value);
}

export function parseProviderVerificationPhaseRecord(value) {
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
      "paid_operations",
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
    value.index > PROVIDER_VERIFICATION_GATE_PHASES.length ||
    value.name !== PROVIDER_VERIFICATION_GATE_PHASES[value.index - 1] ||
    value.kind !== "phase" ||
    !zeroCost(value) ||
    value.output_path !== `phase-${String(value.index).padStart(2, "0")}.log` ||
    !sha256Pattern.test(value.output_sha256) ||
    dataDescriptors(value.details) === null ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    !isProviderCoreTimestamp(value.started_at) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    Date.parse(value.started_at) > Date.parse(value.completed_at) ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification phase evidence is invalid");
  return freezeRecord(value);
}

export function parseProviderVerificationGateRecord(value) {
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
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    value.kind !== "gate" ||
    arrayDataValues(value.phases, PROVIDER_VERIFICATION_GATE_PHASES.length)?.length !== PROVIDER_VERIFICATION_GATE_PHASES.length ||
    arrayDataValues(value.phases, PROVIDER_VERIFICATION_GATE_PHASES.length).some((phase, index) =>
      !exactKeys(phase, ["path", "sha256"]) ||
      phase.path !== `phase-${String(index + 1).padStart(2, "0")}.json` ||
      !sha256Pattern.test(phase.sha256)) ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    !isProviderCoreTimestamp(value.started_at) ||
    Date.parse(value.started_at) > Date.parse(value.completed_at) ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification full gate phase evidence is invalid");
  return freezeRecord(value);
}

export function parseProviderVerificationAuditRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "completed_at",
      "gate_path",
      "gate_sha256",
      "generation_id",
      "kind",
      "local_status",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "schema_version",
      "status",
      "trust_scope",
      "trusted_evidence_status",
    ]) ||
    !validIdentity(value) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    value.gate_path !== "gate.json" ||
    !sha256Pattern.test(value.gate_sha256) ||
    value.kind !== "audit" ||
    value.local_status !== "LOCAL_PASS" ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE ||
    value.trusted_evidence_status !== "TRUSTED_EVIDENCE_BLOCKED"
  ) throw new TypeError("ProviderVerification audit evidence is invalid");
  return freezeRecord(value);
}

export function parseProviderVerificationAttemptRecord(value) {
  if (
    !exactKeys(value, [
      "attempt",
      "candidate",
      "external_connections",
      "generation_id",
      "kind",
      "output_path",
      "output_sha256",
      "paid_operations",
      "safe_result_sha256",
      "safe_snapshot_id",
      "safe_snapshot_sha256",
      "scenarios",
      "schema_version",
      "status",
      "tests",
      "trust_scope",
    ]) ||
    !validIdentity(value) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 1 ||
    value.attempt > PROVIDER_VERIFICATION_REPEAT_ATTEMPTS ||
    value.kind !== "attempt" ||
    !zeroCost(value) ||
    value.output_path !== `attempt-${String(value.attempt).padStart(2, "0")}-result.json` ||
    !sha256Pattern.test(value.output_sha256) ||
    value.safe_result_sha256 !== PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256 ||
    !exactStringArray(value.scenarios, PROVIDER_VERIFICATION_REPEAT_SCENARIOS) ||
    value.schema_version !== PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    arrayDataValues(value.tests, 256) === null ||
    arrayDataValues(value.tests, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length).length !==
      PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length ||
    arrayDataValues(value.tests, PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length).some((test, index) =>
      !exactKeys(test, ["name", "status"]) ||
      test.name !== PROVIDER_VERIFICATION_REPEAT_TEST_NAMES[index] ||
      test.status !== "passed") ||
    value.trust_scope !== PROVIDER_CORE_LOCAL_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification repeat attempt evidence is invalid");
  return freezeRecord(value);
}

export function createProviderVerificationCoverageRecord(input) {
  return parseProviderVerificationCoverageRecord({
    branches: input.branches,
    ...identity(input),
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    functions: input.functions,
    kind: "coverage",
    lines: input.lines,
    paid_operations: input.paidOperations,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    statements: input.statements,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createProviderVerificationFixtureMatrixRecord(input) {
  return parseProviderVerificationFixtureMatrixRecord({
    ...identity(input),
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    kind: "fixture-matrix",
    paid_operations: input.paidOperations,
    report_path: input.reportPath,
    report_sha256: input.reportSha256,
    requirements: input.requirements,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createProviderVerificationRepeatRecord(input) {
  return parseProviderVerificationRepeatRecord({
    attempts: input.attempts,
    ...identity(input),
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    kind: "repeat",
    paid_operations: input.paidOperations,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createProviderVerificationGenerationRecord(input) {
  return parseProviderVerificationGenerationRecord({
    ...identity(input),
    kind: "generation",
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    status: input.status,
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    updated_at: input.updatedAt,
  });
}

export function createProviderVerificationPhaseRecord(input) {
  return parseProviderVerificationPhaseRecord({
    ...identity(input),
    completed_at: input.completedAt,
    details: input.details,
    external_connections: input.externalConnections,
    index: input.index,
    kind: "phase",
    name: PROVIDER_VERIFICATION_GATE_PHASES[input.index - 1],
    output_path: `phase-${String(input.index).padStart(2, "0")}.log`,
    output_sha256: input.outputSha256,
    paid_operations: input.paidOperations,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    started_at: input.startedAt,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createProviderVerificationGateRecord(input) {
  return parseProviderVerificationGateRecord({
    ...identity(input),
    completed_at: input.completedAt,
    kind: "gate",
    phases: input.phases,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    started_at: input.startedAt,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}

export function createProviderVerificationAuditRecord(input) {
  return parseProviderVerificationAuditRecord({
    ...identity(input),
    completed_at: input.completedAt,
    gate_path: "gate.json",
    gate_sha256: input.gateSha256,
    kind: "audit",
    local_status: "LOCAL_PASS",
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
    trusted_evidence_status: "TRUSTED_EVIDENCE_BLOCKED",
  });
}

export function createProviderVerificationAttemptRecord(input) {
  return parseProviderVerificationAttemptRecord({
    attempt: input.attempt,
    ...identity(input),
    external_connections: input.externalConnections,
    kind: "attempt",
    output_path: `attempt-${String(input.attempt).padStart(2, "0")}-result.json`,
    output_sha256: input.outputSha256,
    paid_operations: input.paidOperations,
    safe_result_sha256: input.safeResultSha256,
    scenarios: input.scenarios,
    schema_version: PROVIDER_VERIFICATION_LOCAL_SCHEMA_VERSION,
    status: "PASS",
    tests: input.tests,
    trust_scope: PROVIDER_CORE_LOCAL_TRUST_SCOPE,
  });
}
