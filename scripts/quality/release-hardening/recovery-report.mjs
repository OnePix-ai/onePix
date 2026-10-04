import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
  canonicalJson,
  writeCanonicalJsonAtomic,
} from "../../release/canonical-json.mjs";

export const RELEASE_HARDENING_RECOVERY_SCENARIO_IDS = Object.freeze([
  "utility-exit",
  "render-worker-exit",
  "storage-enospc-eio",
  "provider-disconnect",
  "post-checkpoint-app-exit",
  "update-corruption-truncation",
  "installer-interruption",
  "quarantine-shutdown",
]);

const candidatePattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const checkIdPattern = /^[a-z][a-z0-9._-]{2,127}$/u;
const paidIdentityPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;

function fail(message) {
  throw new TypeError(`ReleaseHardening recovery ${message}`);
}

function plainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys) {
  return plainRecord(value) &&
    Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function nonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative integer`);
  }
  return value;
}

function freeze(value) {
  if (Array.isArray(value)) {
    for (const entry of value) freeze(entry);
  } else if (plainRecord(value)) {
    for (const entry of Object.values(value)) freeze(entry);
  }
  return Object.freeze(value);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function digestRecoveryFixture(value) {
  return sha256(canonicalJson(value));
}

function parseRawObservations(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 64) {
    fail("raw observation inventory is invalid");
  }
  const seen = new Set();
  const observations = value.map((entry) => {
    if (!exactKeys(entry, ["check_id", "result"])) {
      fail("raw observation is invalid");
    }
    if (
      typeof entry.check_id !== "string" ||
      !checkIdPattern.test(entry.check_id) ||
      seen.has(entry.check_id)
    ) {
      fail("raw observation check ID is invalid");
    }
    if (
      typeof entry.result !== "boolean" &&
      (!Number.isSafeInteger(entry.result) || entry.result < 0)
    ) {
      fail("raw observation result is invalid");
    }
    seen.add(entry.check_id);
    return { check_id: entry.check_id, result: entry.result };
  });
  return freeze(observations);
}

const observationInputKeys = Object.freeze([
  "cleanup_status",
  "committed_data_readable",
  "duplicate_paid_operation_identity",
  "expected_renderer_survival",
  "explicit_resume",
  "external_request_count",
  "fixture_sha256",
  "interrupted_terminal_count",
  "orphan_process_count",
  "paid_operation_count",
  "paid_operation_identities",
  "raw_observations",
  "renderer_private_value_count",
  "renderer_survived",
  "scenario_id",
  "support_status",
]);

export function createRecoveryObservation(input) {
  if (!exactKeys(input, observationInputKeys)) {
    fail("scenario observation shape is invalid");
  }
  if (!RELEASE_HARDENING_RECOVERY_SCENARIO_IDS.includes(input.scenario_id)) {
    fail("scenario ID is invalid");
  }
  if (input.support_status !== "SUPPORTED") {
    fail("required local scenario is not supported");
  }
  if (input.cleanup_status !== "PASS") {
    fail("scenario cleanup did not pass");
  }
  if (
    typeof input.expected_renderer_survival !== "boolean" ||
    input.renderer_survived !== input.expected_renderer_survival
  ) {
    fail("renderer survival observation is invalid");
  }
  if (input.interrupted_terminal_count !== 1) {
    fail("interrupted terminal observation must occur exactly once");
  }
  if (input.explicit_resume !== true) {
    fail("explicit resume did not pass");
  }
  if (input.committed_data_readable !== true) {
    fail("committed data is not readable");
  }
  if (input.duplicate_paid_operation_identity !== false) {
    fail("duplicate paid-operation identity was observed");
  }
  if (!Array.isArray(input.paid_operation_identities)) {
    fail("paid-operation identity inventory is invalid");
  }
  const paidOperationIdentities = input.paid_operation_identities.map((value) => {
    if (typeof value !== "string" || !paidIdentityPattern.test(value)) {
      fail("paid-operation identity is invalid");
    }
    return value;
  });
  if (new Set(paidOperationIdentities).size !== paidOperationIdentities.length) {
    fail("duplicate paid-operation identity was observed");
  }
  const externalRequestCount = nonNegativeInteger(
    input.external_request_count,
    "external request count",
  );
  const paidOperationCount = nonNegativeInteger(
    input.paid_operation_count,
    "paid operation count",
  );
  const rendererPrivateValueCount = nonNegativeInteger(
    input.renderer_private_value_count,
    "Renderer private value count",
  );
  const orphanProcessCount = nonNegativeInteger(
    input.orphan_process_count,
    "orphan process count",
  );
  if (externalRequestCount !== 0) fail("external network request was observed");
  if (paidOperationCount !== 0 || paidOperationIdentities.length !== 0) {
    fail("paid operation was observed");
  }
  if (rendererPrivateValueCount !== 0) {
    fail("Renderer private value disclosure was observed");
  }
  if (orphanProcessCount !== 0) fail("orphan process was observed");
  if (typeof input.fixture_sha256 !== "string" || !digestPattern.test(input.fixture_sha256)) {
    fail("fixture digest is invalid");
  }
  const rawObservations = parseRawObservations(input.raw_observations);
  return freeze({
    cleanup_status: "PASS",
    committed_data_readable: true,
    duplicate_paid_operation_identity: false,
    expected_renderer_survival: input.expected_renderer_survival,
    explicit_resume: true,
    external_request_count: externalRequestCount,
    fixture_sha256: input.fixture_sha256,
    interrupted_terminal_count: 1,
    orphan_process_count: orphanProcessCount,
    paid_operation_count: paidOperationCount,
    paid_operation_identities: paidOperationIdentities,
    raw_observations: rawObservations,
    raw_observations_sha256: digestRecoveryFixture(rawObservations),
    renderer_private_value_count: rendererPrivateValueCount,
    renderer_survived: input.renderer_survived,
    scenario_id: input.scenario_id,
    status: "PASS",
    support_status: "SUPPORTED",
  });
}

function parseObservation(value) {
  if (!exactKeys(value, [
    ...observationInputKeys,
    "raw_observations_sha256",
    "status",
  ])) {
    fail("scenario observation shape is invalid");
  }
  if (value.status !== "PASS") fail("scenario status is invalid");
  const parsed = createRecoveryObservation(Object.fromEntries(
    observationInputKeys.map((key) => [key, value[key]]),
  ));
  if (value.raw_observations_sha256 !== parsed.raw_observations_sha256) {
    fail("raw observation digest is invalid");
  }
  return parsed;
}

export function createRecoveryReport(input) {
  if (!exactKeys(input, ["candidate_sha", "observations"])) {
    fail("report input is invalid");
  }
  if (typeof input.candidate_sha !== "string" || !candidatePattern.test(input.candidate_sha)) {
    fail("candidate SHA is invalid");
  }
  if (!Array.isArray(input.observations)) fail("scenario inventory is invalid");
  const observations = input.observations.map(parseObservation);
  if (
    canonicalJson(observations.map(({ scenario_id }) => scenario_id)) !==
      canonicalJson(RELEASE_HARDENING_RECOVERY_SCENARIO_IDS)
  ) {
    fail("scenario inventory is incomplete or out of order");
  }
  const fixtureDigests = observations.map(({ fixture_sha256, scenario_id }) => ({
    scenario_id,
    sha256: fixture_sha256,
  }));
  return freeze({
    candidate_sha: input.candidate_sha,
    fixture_digests: fixtureDigests,
    observations,
    schema_version: 1,
    summary: {
      local_status: "PASS",
      passed_scenarios: observations.length,
      scenario_count: RELEASE_HARDENING_RECOVERY_SCENARIO_IDS.length,
      trusted_status: "TRUSTED_DEFERRED",
    },
  });
}

export function parseRecoveryReport(value) {
  if (!exactKeys(value, [
    "candidate_sha",
    "fixture_digests",
    "observations",
    "schema_version",
    "summary",
  ]) || value.schema_version !== 1) {
    fail("report shape is invalid");
  }
  if (!exactKeys(value.summary, [
    "local_status",
    "passed_scenarios",
    "scenario_count",
    "trusted_status",
  ])) {
    fail("report summary is invalid");
  }
  const report = createRecoveryReport({
    candidate_sha: value.candidate_sha,
    observations: value.observations,
  });
  if (canonicalJson(report) !== canonicalJson(value)) {
    fail("report is not canonical or internally consistent");
  }
  return report;
}

export async function writeRecoveryReport(path, value) {
  const report = parseRecoveryReport(value);
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeCanonicalJsonAtomic(path, report, {
    prefix: ".onepix-release-hardening-recovery-report-",
  });
}
