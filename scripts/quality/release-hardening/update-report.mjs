import { dirname } from "node:path";
import { mkdir } from "node:fs/promises";

import { canonicalJson, writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";

export const RELEASE_HARDENING_UPDATE_FIXTURE_PHASES = Object.freeze([
  "integration",
  "renderer",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const runtimeTargets = Object.freeze([
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
]);

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function fail(message) {
  throw new TypeError(message);
}

export function createUpdateFixtureReport(input) {
  if (!exactKeys(input, [
    "candidate_sha",
    "external_request_count",
    "fixture_transport",
    "paid_operation_count",
    "phases",
    "runtime_target",
  ])) {
    fail("ReleaseHardening update fixture report input is invalid");
  }
  if (
    !candidatePattern.test(input.candidate_sha) ||
    input.external_request_count !== 0 ||
    input.fixture_transport !== "loopback_https" ||
    input.paid_operation_count !== 0 ||
    !runtimeTargets.includes(input.runtime_target) ||
    !Array.isArray(input.phases) ||
    input.phases.length !== RELEASE_HARDENING_UPDATE_FIXTURE_PHASES.length
  ) {
    fail("ReleaseHardening update fixture report identity or isolation is invalid");
  }
  const phases = input.phases.map((entry, index) => {
    if (
      !exactKeys(entry, ["phase", "status"]) ||
      entry.phase !== RELEASE_HARDENING_UPDATE_FIXTURE_PHASES[index] ||
      entry.status !== "PASS"
    ) {
      fail("ReleaseHardening update fixture report phases are invalid");
    }
    return Object.freeze({ phase: entry.phase, status: "PASS" });
  });
  return Object.freeze({
    candidate_sha: input.candidate_sha,
    external_request_count: 0,
    fixture_transport: "loopback_https",
    paid_operation_count: 0,
    phases: Object.freeze(phases),
    runtime_target: input.runtime_target,
    schema_version: 1,
    status: "PASS",
  });
}

export function parseUpdateFixtureReport(value) {
  if (!exactKeys(value, [
    "candidate_sha",
    "external_request_count",
    "fixture_transport",
    "paid_operation_count",
    "phases",
    "runtime_target",
    "schema_version",
    "status",
  ]) || value.schema_version !== 1 || value.status !== "PASS") {
    fail("ReleaseHardening update fixture report shape is invalid");
  }
  const report = createUpdateFixtureReport({
    candidate_sha: value.candidate_sha,
    external_request_count: value.external_request_count,
    fixture_transport: value.fixture_transport,
    paid_operation_count: value.paid_operation_count,
    phases: value.phases,
    runtime_target: value.runtime_target,
  });
  if (canonicalJson(report) !== canonicalJson(value)) {
    fail("ReleaseHardening update fixture report is inconsistent");
  }
  return report;
}

export async function writeUpdateFixtureReport(path, value) {
  const report = parseUpdateFixtureReport(value);
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeCanonicalJsonAtomic(path, report, {
    prefix: ".onepix-release-hardening-update-report-",
  });
}
