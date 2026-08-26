import { chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { writeCanonicalJsonAtomic } from "../../release/canonical-json.mjs";
import { compareUnicodeCodePoints } from "./order.mjs";

const REPORT_KEYS = Object.freeze([
  "base", "candidate_requirements", "changed_paths", "commands", "dirty", "escalation", "head",
  "local_status", "mode", "schema_version", "scopes", "trust_scope",
]);
const COMMAND_KEYS = Object.freeze([
  "args", "completed_at", "duration_ms", "executable", "exit_code", "id", "reasons", "started_at", "status",
]);
const MODES = new Set(["changed", "task", "full"]);
const ESCALATIONS = new Set(["NONE", "INTEGRATION"]);
const LOCAL_STATUSES = new Set(["LOCAL_PASS", "LOCAL_FAIL", "NO_RUNTIME_CHANGE"]);
const COMMAND_STATUSES = new Set(["PASS", "FAIL"]);

function fail(message) {
  throw new TypeError(`Development verification report ${message}`);
}

function isPlainRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, keys, label) {
  if (!isPlainRecord(value)) fail(`${label} must be a plain object`);
  const actual = Object.keys(value).sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
    fail(`${label} keys are invalid`);
  }
}

function string(value, label) {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  return value;
}

function sortedUniqueStrings(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    fail(`${label} must be an array of non-empty strings`);
  }
  if (value.some((entry, index) => index > 0 && compareUnicodeCodePoints(value[index - 1], entry) >= 0)) {
    fail(`${label} must be sorted and unique`);
  }
  return Object.freeze([...value]);
}

function stringArray(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    fail(`${label} must be an array of non-empty strings`);
  }
  return Object.freeze([...value]);
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) ||
    Number.isNaN(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    fail(`${label} must be an ISO timestamp`);
  }
  return value;
}

function validCommand(value) {
  exactKeys(value, COMMAND_KEYS, "command");
  const startedAt = timestamp(value.started_at, "command started_at");
  const completedAt = timestamp(value.completed_at, "command completed_at");
  if (Date.parse(completedAt) < Date.parse(startedAt)) fail("command timestamps are out of order");
  if (!Number.isSafeInteger(value.duration_ms) || value.duration_ms < 0) {
    fail("command duration_ms must be a safe non-negative integer");
  }
  if (!Number.isInteger(value.exit_code) || value.exit_code < 0 || value.exit_code > 255) {
    fail("command exit_code must be an integer from 0 to 255");
  }
  if (!COMMAND_STATUSES.has(value.status)) fail("command status is invalid");
  if ((value.exit_code === 0) !== (value.status === "PASS")) fail("command status does not match exit_code");
  return Object.freeze({
    args: stringArray(value.args, "command args"),
    completed_at: completedAt,
    duration_ms: value.duration_ms,
    executable: string(value.executable, "command executable"),
    exit_code: value.exit_code,
    id: string(value.id, "command id"),
    reasons: stringArray(value.reasons, "command reasons"),
    started_at: startedAt,
    status: value.status,
  });
}

function deepFreeze(value) {
  if (Array.isArray(value)) value.forEach(deepFreeze);
  else if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

export function validateDevelopmentVerificationReport(value) {
  exactKeys(value, REPORT_KEYS, "top-level report");
  if (value.schema_version !== 1) fail("schema_version is invalid");
  if (!MODES.has(value.mode)) fail("mode is invalid");
  if (!ESCALATIONS.has(value.escalation)) fail("escalation is invalid");
  if (!LOCAL_STATUSES.has(value.local_status)) fail("local_status is invalid");
  if (value.trust_scope !== "development-feedback-v1") fail("trust_scope is invalid");
  if (typeof value.dirty !== "boolean") fail("dirty must be boolean");
  if (!/^[a-f0-9]{40}$/u.test(value.head)) fail("head must be a lowercase 40-character SHA");
  if (!Array.isArray(value.commands)) fail("commands must be an array");

  const commands = Object.freeze(value.commands.map(validCommand));
  if (value.local_status === "LOCAL_FAIL" && !commands.some(({ status }) => status === "FAIL")) {
    fail("LOCAL_FAIL requires a failed command");
  }
  if (value.local_status === "LOCAL_PASS" && commands.some(({ status }) => status === "FAIL")) {
    fail("LOCAL_PASS cannot contain a failed command");
  }
  if (value.local_status === "NO_RUNTIME_CHANGE" && commands.some(({ status }) => status === "FAIL")) {
    fail("NO_RUNTIME_CHANGE cannot contain a failed command");
  }

  return deepFreeze({
    base: string(value.base, "base"),
    candidate_requirements: sortedUniqueStrings(value.candidate_requirements, "candidate_requirements"),
    changed_paths: sortedUniqueStrings(value.changed_paths, "changed_paths"),
    commands,
    dirty: value.dirty,
    escalation: value.escalation,
    head: value.head,
    local_status: value.local_status,
    mode: value.mode,
    schema_version: 1,
    scopes: sortedUniqueStrings(value.scopes, "scopes"),
    trust_scope: "development-feedback-v1",
  });
}

export async function writeDevelopmentVerificationReport(path, report) {
  const validated = validateDevelopmentVerificationReport(report);
  const reportDirectory = dirname(path);
  await mkdir(reportDirectory, { mode: 0o700, recursive: true });
  if (process.platform !== "win32") await chmod(reportDirectory, 0o700);
  await writeCanonicalJsonAtomic(path, validated, { prefix: ".onepix-development-verification-" });
  return validated;
}
