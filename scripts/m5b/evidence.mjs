import {
  M5A_LOCAL_TRUST_SCOPE,
  isM5ACandidate,
  isM5ATimestamp,
} from "../m5a/evidence-schema.mjs";

export const M5B_EVIDENCE_SCHEMA_VERSION = 1;
export const M5B_REPEAT_ATTEMPTS = 20;
export const M5B_REPEAT_SCENARIOS = Object.freeze([
  "submit",
  "collect",
  "cancel",
  "ambiguous-submission",
]);
const generationStatuses = new Set([
  "audited",
  "coverage-passed",
  "failed",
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

export function parseM5BCoverageRecord(value) {
  if (
    !exactKeys(value, [
      "branches",
      "candidate",
      "completed_at",
      "external_connections",
      "kind",
      "lines",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !isM5ACandidate(value.candidate) ||
    !isM5ATimestamp(value.completed_at) ||
    value.external_connections !== 0 ||
    value.kind !== "coverage" ||
    !percentage(value.lines) ||
    !percentage(value.branches) ||
    value.lines < 85 ||
    value.branches < 80 ||
    value.schema_version !== M5B_EVIDENCE_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== M5A_LOCAL_TRUST_SCOPE
  ) throw new TypeError("M5B coverage evidence is invalid");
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
    value.scenarios.length !== M5B_REPEAT_SCENARIOS.length ||
    value.scenarios.some((scenario, scenarioIndex) =>
      scenario !== M5B_REPEAT_SCENARIOS[scenarioIndex]) ||
    value.status !== "PASS"
  ) throw new TypeError("M5B repeat requires exactly 20 valid attempts");
  return Object.freeze({ ...value, scenarios: M5B_REPEAT_SCENARIOS });
}

export function parseM5BRepeatRecord(value) {
  if (
    !exactKeys(value, [
      "attempts",
      "candidate",
      "completed_at",
      "external_connections",
      "kind",
      "schema_version",
      "status",
      "trust_scope",
    ]) ||
    !isM5ACandidate(value.candidate) ||
    !isM5ATimestamp(value.completed_at) ||
    value.external_connections !== 0 ||
    value.kind !== "repeat" ||
    !Array.isArray(value.attempts) ||
    value.attempts.length !== M5B_REPEAT_ATTEMPTS ||
    value.schema_version !== M5B_EVIDENCE_SCHEMA_VERSION ||
    value.status !== "PASS" ||
    value.trust_scope !== M5A_LOCAL_TRUST_SCOPE
  ) throw new TypeError("M5B repeat requires exactly 20 valid attempts");
  return Object.freeze({
    ...value,
    attempts: Object.freeze(value.attempts.map(parseAttempt)),
  });
}

export function parseM5BGenerationRecord(value) {
  if (
    !exactKeys(value, [
      "candidate",
      "kind",
      "schema_version",
      "status",
      "trust_scope",
      "updated_at",
    ]) ||
    !isM5ACandidate(value.candidate) ||
    value.kind !== "generation" ||
    value.schema_version !== M5B_EVIDENCE_SCHEMA_VERSION ||
    !generationStatuses.has(value.status) ||
    value.trust_scope !== M5A_LOCAL_TRUST_SCOPE ||
    !isM5ATimestamp(value.updated_at)
  ) throw new TypeError("M5B generation evidence is invalid");
  return Object.freeze({ ...value });
}

export function createM5BCoverageRecord(input) {
  return parseM5BCoverageRecord({
    branches: input.branches,
    candidate: input.candidate,
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    kind: "coverage",
    lines: input.lines,
    schema_version: M5B_EVIDENCE_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: M5A_LOCAL_TRUST_SCOPE,
  });
}

export function createM5BRepeatRecord(input) {
  return parseM5BRepeatRecord({
    attempts: input.attempts,
    candidate: input.candidate,
    completed_at: input.completedAt,
    external_connections: 0,
    kind: "repeat",
    schema_version: M5B_EVIDENCE_SCHEMA_VERSION,
    status: "PASS",
    trust_scope: M5A_LOCAL_TRUST_SCOPE,
  });
}

export function createM5BGenerationRecord(input) {
  return parseM5BGenerationRecord({
    candidate: input.candidate,
    kind: "generation",
    schema_version: M5B_EVIDENCE_SCHEMA_VERSION,
    status: input.status,
    trust_scope: M5A_LOCAL_TRUST_SCOPE,
    updated_at: input.updatedAt,
  });
}
