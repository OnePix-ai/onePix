import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_HOST = "token-plan.cn-beijing.maas.aliyuncs.com";
const EXPECTED_MODEL = "qwen-audio-3.0-realtime-plus";
const EXPECTED_CLIENT_EVENTS = Object.freeze(["session.update"]);
const EXPECTED_SERVER_EVENTS = Object.freeze(["session.created", "session.updated"]);
const EVIDENCE_KEYS = Object.freeze([
  "client_events",
  "host",
  "model",
  "result",
  "sanitized_transcript_sha256",
  "schema_version",
  "server_events",
  "verified_at",
].sort());

export function parseTokenPlanRealtimeProtocolEvidence(value) {
  try {
    if (!isPlainObject(value)) throw new Error("invalid");
    if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(EVIDENCE_KEYS)) {
      throw new Error("invalid");
    }
    if (
      value.schema_version !== 1 ||
      value.host !== EXPECTED_HOST ||
      value.model !== EXPECTED_MODEL ||
      JSON.stringify(value.client_events) !== JSON.stringify(EXPECTED_CLIENT_EVENTS) ||
      JSON.stringify(value.server_events) !== JSON.stringify(EXPECTED_SERVER_EVENTS) ||
      !["protocol-verification-required", "verified"].includes(value.result) ||
      (value.sanitized_transcript_sha256 !== null &&
        !/^[a-f0-9]{64}$/u.test(value.sanitized_transcript_sha256))
    ) throw new Error("invalid");
    if (
      (value.result === "protocol-verification-required" && value.verified_at !== null) ||
      (value.result === "verified" && !isCanonicalIsoTimestamp(value.verified_at))
    ) throw new Error("invalid");
    if (/sk-sp-|authorization|bearer/iu.test(JSON.stringify(value))) {
      throw new Error("invalid");
    }
    return Object.freeze({
      schema_version: 1,
      host: EXPECTED_HOST,
      model: EXPECTED_MODEL,
      client_events: EXPECTED_CLIENT_EVENTS,
      server_events: EXPECTED_SERVER_EVENTS,
      verified_at: value.verified_at,
      result: value.result,
      sanitized_transcript_sha256: value.sanitized_transcript_sha256,
    });
  } catch {
    throw new Error("TOKEN_PLAN_REALTIME_EVIDENCE_INVALID");
  }
}

export function auditTokenPlanRealtimeProtocol(options) {
  const evidence = parseTokenPlanRealtimeProtocolEvidence(options?.evidence);
  const blockers = [];
  if (evidence.result === "protocol-verification-required") {
    if (
      options?.model_verified !== false ||
      options?.protocol_status !== "protocol-verification-required"
    ) blockers.push("TOKEN_PLAN_REALTIME_CODE_EVIDENCE_MISMATCH");
  } else if (
    options?.model_verified !== true ||
    options?.protocol_status !== "verified"
  ) {
    blockers.push("TOKEN_PLAN_REALTIME_REVIEW_REQUIRED");
  }
  return Object.freeze({
    blockers: Object.freeze(blockers),
    status: blockers.length > 0
      ? "FAIL"
      : evidence.result === "verified"
        ? "PASS_VERIFIED"
        : "PASS_FAIL_CLOSED",
  });
}

async function runAudit() {
  const repositoryRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
  const evidence = parseTokenPlanRealtimeProtocolEvidence(JSON.parse(await readFile(
    resolve(repositoryRoot, "docs/quality/aliyun-token-plan-realtime-protocol.json"),
    "utf8",
  )));
  const {
    providerTemplateById,
    TOKEN_PLAN_REALTIME_PROTOCOL_STATUS,
  } = await import("@onepix/provider-adapters");
  const template = providerTemplateById("aliyun-token-plan-personal");
  const realtime = template.profile_defaults.models.find(
    ({ model_id }) => model_id === EXPECTED_MODEL,
  );
  if (realtime === undefined) throw new Error("TOKEN_PLAN_REALTIME_MODEL_MISSING");
  const result = auditTokenPlanRealtimeProtocol({
    evidence,
    model_verified: realtime.verified,
    protocol_status: TOKEN_PLAN_REALTIME_PROTOCOL_STATUS,
  });
  if (result.blockers.length > 0) throw new Error(result.blockers.join("\n"));
  process.stdout.write(`Token Plan realtime protocol audit: ${result.status}\n`);
}

function isCanonicalIsoTimestamp(value) {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runAudit();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "TOKEN_PLAN_REALTIME_AUDIT_FAILED");
    process.exitCode = 1;
  }
}
