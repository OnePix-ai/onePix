import { isProxy } from "node:util/types";

import {
  PROVIDER_CORE_TRUSTED_TRUST_SCOPE,
  isProviderCoreCandidate,
  isProviderCoreRelativePath,
  isProviderCoreSha256,
  isProviderCoreTimestamp,
} from "../provider-core/evidence-schema.mjs";

export const PROVIDER_VERIFICATION_MEDIA_SCHEMA_VERSION = 1;
export const PROVIDER_VERIFICATION_MEDIA_PHASES = Object.freeze([
  "preflight",
  "authentication",
  "submission",
  "polling",
  "download",
  "decode",
  "cleanup",
]);
export const PROVIDER_VERIFICATION_MEDIA_TERMINAL_STATUSES = Object.freeze([
  "PASSED",
  "FAILED",
  "SKIPPED",
  "BUDGET_BLOCKED",
]);

export const PROVIDER_VERIFICATION_MEDIA_IDENTITY = Object.freeze({
  adapter_id: "dashscope-media",
  adapter_version: "1.0.0",
  capability: "video",
  model_id: "wan2.7-t2v-2026-06-12",
  model_version: "2026-06-12",
  protocol: "dashscope-video-text",
  provider_id: "dashscope",
  repository: "OnePix-ai/onePix",
});

const phaseStatuses = new Set(["FAILED", "NOT_RUN", "PASSED"]);
const decimalPattern = /^[1-9][0-9]{0,19}$/u;
const maximumElapsedMilliseconds = 3_600_000;
const maximumExternalConnections = 1_000_000;
const maximumOutputBytes = 4 * 1_024 * 1_024 * 1_024;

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

function arrayDataValues(value, expectedLength) {
  if (!Array.isArray(value) || isProxy(value) || value.length !== expectedLength) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const expected = new Set([
    "length",
    ...Array.from({ length: expectedLength }, (_item, index) => String(index)),
  ]);
  if (Reflect.ownKeys(descriptors).some((key) => typeof key !== "string" || !expected.has(key))) {
    return null;
  }
  const values = [];
  for (let index = 0; index < expectedLength; index += 1) {
    const descriptor = descriptors[index];
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      return null;
    }
    values.push(descriptor.value);
  }
  return values;
}

function clonePlainData(value, seen = new WeakSet(), depth = 0) {
  if (depth > 8) throw new TypeError("ProviderVerification media evidence exceeds the data depth limit");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > 1_024 || value.includes("\0")) {
      throw new TypeError("ProviderVerification media evidence string is invalid");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("ProviderVerification media evidence number is invalid");
    }
    return value;
  }
  if (typeof value !== "object" || isProxy(value) || seen.has(value)) {
    throw new TypeError("ProviderVerification media evidence must contain only acyclic plain data");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const values = arrayDataValues(value, value.length);
      if (values === null || values.length > 32) {
        throw new TypeError("ProviderVerification media evidence array is invalid");
      }
      return Object.freeze(values.map((item) => clonePlainData(item, seen, depth + 1)));
    }
    const descriptors = dataDescriptors(value);
    if (descriptors === null || Object.keys(descriptors).length > 64) {
      throw new TypeError("ProviderVerification media evidence object is invalid");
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

function safeInteger(value, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function parseOutput(value) {
  if (
    !exactKeys(value, [
      "bytes",
      "container",
      "duration_ms",
      "height",
      "mime_type",
      "sha256",
      "video_codec",
      "width",
    ]) ||
    !safeInteger(value.bytes, 1, maximumOutputBytes) ||
    value.container !== "mov,mp4,m4a,3gp,3g2,mj2" ||
    !safeInteger(value.duration_ms, 500, 10_000) ||
    value.height !== 720 ||
    value.mime_type !== "video/mp4" ||
    !isProviderCoreSha256(value.sha256) ||
    value.video_codec !== "h264" ||
    value.width !== 1_280
  ) throw new TypeError("ProviderVerification media output evidence is invalid");
  return clonePlainData(value);
}

function parsePhases(value) {
  const phases = arrayDataValues(value, PROVIDER_VERIFICATION_MEDIA_PHASES.length);
  if (phases === null) throw new TypeError("ProviderVerification media phase evidence is invalid");
  const parsed = phases.map((phase, index) => {
    if (
      !exactKeys(phase, ["elapsed_ms", "name", "status"]) ||
      phase.name !== PROVIDER_VERIFICATION_MEDIA_PHASES[index] ||
      !phaseStatuses.has(phase.status) ||
      !safeInteger(phase.elapsed_ms, 0, maximumElapsedMilliseconds) ||
      (phase.status === "NOT_RUN" && phase.elapsed_ms !== 0)
    ) throw new TypeError("ProviderVerification media phase evidence is invalid");
    return clonePlainData(phase);
  });
  return Object.freeze(parsed);
}

function sameFixedIdentity(value) {
  return Object.entries(PROVIDER_VERIFICATION_MEDIA_IDENTITY).every(([key, expected]) => value[key] === expected);
}

function validFailedSequence(phases) {
  const work = phases.slice(0, -1);
  const firstFailure = work.findIndex(({ status }) => status === "FAILED");
  if (firstFailure < 0 && phases.at(-1).status !== "FAILED") return false;
  if (firstFailure >= 0) {
    if (work.slice(0, firstFailure).some(({ status }) => status === "FAILED")) return false;
    if (work.slice(firstFailure + 1).some(({ status }) => status !== "NOT_RUN")) return false;
  } else if (work.some(({ status }) => status !== "PASSED")) {
    return false;
  }
  return phases.at(-1).status === "PASSED" || phases.at(-1).status === "FAILED";
}

function validTerminalSemantics(value, phases, output) {
  const statuses = phases.map(({ status }) => status);
  const authenticationAccepted = statuses[1] === "PASSED";
  const submissionAccepted = statuses[2] === "PASSED";
  if (authenticationAccepted !== submissionAccepted) return false;
  if (value.paid_operations !== (submissionAccepted ? 1 : 0)) return false;

  if (value.terminal_status === "PASSED") {
    return statuses.every((status) => status === "PASSED") &&
      value.safe_reason === null &&
      value.external_connections > 0 &&
      output !== null;
  }
  if (value.terminal_status === "BUDGET_BLOCKED" || value.terminal_status === "SKIPPED") {
    const expectedReason = value.terminal_status === "BUDGET_BLOCKED"
      ? "budget-not-approved"
      : "credential-unavailable";
    return statuses[0] === "PASSED" &&
      statuses.slice(1).every((status) => status === "NOT_RUN") &&
      value.safe_reason === expectedReason &&
      value.external_connections === 0 &&
      value.paid_operations === 0 &&
      output === null;
  }
  return value.terminal_status === "FAILED" &&
    value.safe_reason === "phase-failed" &&
    output === null &&
    validFailedSequence(phases);
}

export function parseProviderVerificationMediaSubject(value) {
  if (
    !exactKeys(value, [
      "adapter_id",
      "adapter_version",
      "candidate",
      "capability",
      "completed_at",
      "external_connections",
      "kind",
      "lane",
      "model_id",
      "model_version",
      "output",
      "paid_operations",
      "phases",
      "protocol",
      "provider_id",
      "repository",
      "safe_reason",
      "schema_version",
      "source_digest",
      "started_at",
      "terminal_status",
      "trust_scope",
    ]) ||
    !sameFixedIdentity(value) ||
    !isProviderCoreCandidate(value.candidate) ||
    value.source_digest !== value.candidate ||
    !isProviderCoreTimestamp(value.started_at) ||
    !isProviderCoreTimestamp(value.completed_at) ||
    Date.parse(value.started_at) > Date.parse(value.completed_at) ||
    !safeInteger(value.external_connections, 0, maximumExternalConnections) ||
    !safeInteger(value.paid_operations, 0, 1) ||
    value.kind !== "media-subject" ||
    value.lane !== "media-rc" ||
    value.schema_version !== PROVIDER_VERIFICATION_MEDIA_SCHEMA_VERSION ||
    !PROVIDER_VERIFICATION_MEDIA_TERMINAL_STATUSES.includes(value.terminal_status) ||
    value.trust_scope !== PROVIDER_CORE_TRUSTED_TRUST_SCOPE
  ) throw new TypeError("ProviderVerification media subject evidence is invalid");

  const phases = parsePhases(value.phases);
  const output = value.output === null ? null : parseOutput(value.output);
  if (!validTerminalSemantics(value, phases, output)) {
    throw new TypeError("ProviderVerification media subject evidence is invalid");
  }
  return Object.freeze({ ...clonePlainData(value), output, phases });
}

export function createProviderVerificationMediaSubject(input) {
  return parseProviderVerificationMediaSubject({
    ...PROVIDER_VERIFICATION_MEDIA_IDENTITY,
    candidate: input.candidate,
    completed_at: input.completedAt,
    external_connections: input.externalConnections,
    kind: "media-subject",
    lane: "media-rc",
    output: input.output,
    paid_operations: input.paidOperations,
    phases: input.phases,
    safe_reason: input.safeReason,
    schema_version: PROVIDER_VERIFICATION_MEDIA_SCHEMA_VERSION,
    source_digest: input.candidate,
    started_at: input.startedAt,
    terminal_status: input.terminalStatus,
    trust_scope: PROVIDER_CORE_TRUSTED_TRUST_SCOPE,
  });
}

export function parseProviderVerificationTrustedWrapper(value) {
  const workflowPrefix = `${PROVIDER_VERIFICATION_MEDIA_IDENTITY.repository}/.github/workflows/desktop-build.yml@`;
  const expectedJob = value?.lane === "local-gate"
    ? "provider-verification-local"
    : value?.lane === "media-rc" ? "provider-verification-media-rc" : undefined;
  const expectedSubject = value?.lane === "local-gate"
    ? "provider-verification-local-gate.json"
    : value?.lane === "media-rc" ? "provider-verification-media-subject.json" : undefined;
  const invocation = `https://github.com/${PROVIDER_VERIFICATION_MEDIA_IDENTITY.repository}/actions/runs/${value?.run_id}/attempts/${value?.run_attempt}`;
  if (
    !exactKeys(value, [
      "candidate",
      "created_at",
      "invocation_id",
      "job",
      "lane",
      "producer_result",
      "repository",
      "run_attempt",
      "run_id",
      "schema_version",
      "source_digest",
      "status",
      "subject_path",
      "subject_sha256",
      "trust_scope",
      "workflow_ref",
      "workflow_sha",
    ]) ||
    !isProviderCoreCandidate(value.candidate) ||
    !isProviderCoreTimestamp(value.created_at) ||
    value.invocation_id !== invocation ||
    value.job !== expectedJob ||
    !["local-gate", "media-rc"].includes(value.lane) ||
    value.producer_result !== "success" ||
    value.repository !== PROVIDER_VERIFICATION_MEDIA_IDENTITY.repository ||
    typeof value.run_attempt !== "string" ||
    !decimalPattern.test(value.run_attempt) ||
    typeof value.run_id !== "string" ||
    !decimalPattern.test(value.run_id) ||
    value.schema_version !== PROVIDER_VERIFICATION_MEDIA_SCHEMA_VERSION ||
    value.source_digest !== value.candidate ||
    value.status !== "PASS" ||
    value.subject_path !== expectedSubject ||
    !isProviderCoreRelativePath(value.subject_path) ||
    !isProviderCoreSha256(value.subject_sha256) ||
    value.trust_scope !== PROVIDER_CORE_TRUSTED_TRUST_SCOPE ||
    typeof value.workflow_ref !== "string" ||
    value.workflow_ref.length <= workflowPrefix.length ||
    value.workflow_ref.length > 512 ||
    !value.workflow_ref.startsWith(workflowPrefix) ||
    /[\0\s]/u.test(value.workflow_ref) ||
    value.workflow_sha !== value.candidate
  ) throw new TypeError("ProviderVerification trusted wrapper evidence is invalid");
  return clonePlainData(value);
}
