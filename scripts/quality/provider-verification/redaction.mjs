import { isProxy } from "node:util/types";

import { parseJsonExact } from "../provider-core/evidence-schema.mjs";

const MAX_FILE_BYTES = 1 * 1_024 * 1_024;
const MAX_TOTAL_BYTES = 16 * 1_024 * 1_024;
const SUBJECT_NAMES = Object.freeze([
  "provider-verification-local-gate.json",
  "provider-verification-media-subject.json",
]);
const subjectNames = new Set(SUBJECT_NAMES);
const textPatterns = Object.freeze([
  /a white square moves slowly|white square moves slowly/iu,
  /https?:\/\//iu,
  /(?:signature|token|x-oss-signature|x-amz-signature|accesskeyid)=/iu,
  /authorization|bearer\s/iu,
  /(?:api|access)[_-]?key|dashscope_api_key/iu,
  /(?:task|request)(?:_id|[-_][a-z0-9][a-z0-9._-]{5,})/iu,
  /\/(?:home|private|tmp|users|var)\//iu,
  /[a-z]:\\(?:programdata|users|windows)\\/iu,
  /onepix-provider-verification-(?:audit|media|writer)-/iu,
]);

function invalid() {
  throw new TypeError("ProviderVerification safe evidence contains private or invalid material");
}

function exactEntry(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== 2 ||
    !Object.hasOwn(value, "bytes") ||
    !Object.hasOwn(value, "name") ||
    typeof value.name !== "string" ||
    !subjectNames.has(value.name) ||
    !(value.bytes instanceof Uint8Array) ||
    value.bytes.buffer instanceof SharedArrayBuffer
  ) invalid();
  return value;
}

function forbiddenVariants(values) {
  const variants = new Set();
  if (values === undefined) return variants;
  if (!Array.isArray(values) || values.length > 16) invalid();
  for (const value of values) {
    if (typeof value !== "string" || value.length < 4 || value.length > 4_096) {
      invalid();
    }
    const bytes = Buffer.from(value, "utf8");
    variants.add(value);
    variants.add(bytes.toString("base64"));
    variants.add(bytes.toString("base64url"));
    variants.add(bytes.toString("hex"));
    variants.add(encodeURIComponent(value));
  }
  return variants;
}

function assertSafeText(value, variants) {
  if (typeof value !== "string" || value.length > MAX_FILE_BYTES) invalid();
  if (textPatterns.some((pattern) => pattern.test(value))) invalid();
  const lower = value.toLowerCase();
  for (const variant of variants) {
    if (lower.includes(variant.toLowerCase())) invalid();
  }
}

function scanDecodedStrings(value, variants, depth = 0) {
  if (depth > 16) invalid();
  if (typeof value === "string") {
    assertSafeText(value, variants);
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) scanDecodedStrings(child, variants, depth + 1);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assertSafeText(key, variants);
      scanDecodedStrings(child, variants, depth + 1);
    }
  }
}

export function assertProviderVerificationSafeEvidenceBytes(entries, options = {}) {
  if (
    !Array.isArray(entries) ||
    isProxy(entries) ||
    entries.length < 1 ||
    entries.length > SUBJECT_NAMES.length
  ) invalid();
  const variants = forbiddenVariants(options.forbiddenValues);
  const names = new Set();
  let total = 0;
  for (const value of entries) {
    const entry = exactEntry(value);
    if (names.has(entry.name)) invalid();
    names.add(entry.name);
    const bytes = new Uint8Array(entry.bytes);
    total += bytes.byteLength;
    if (
      bytes.byteLength < 3 ||
      bytes.byteLength > MAX_FILE_BYTES ||
      total > MAX_TOTAL_BYTES
    ) invalid();
    const parsed = parseJsonExact(bytes, MAX_FILE_BYTES);
    assertSafeText(Buffer.from(bytes).toString("utf8"), variants);
    scanDecodedStrings(parsed, variants);
  }
  return true;
}

export const PROVIDER_VERIFICATION_SAFE_SUBJECT_NAMES = SUBJECT_NAMES;
