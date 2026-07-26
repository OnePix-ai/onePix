import { z } from "zod";

const credentialKeyPattern =
  /(?:^|[^A-Za-z0-9_-])([A-Za-z][A-Za-z0-9_-]{0,63})\s*[:=]/gu;
const secretQueryParameterPattern =
  /[?&](?:x-(?:amz|goog)-(?:credential|security-token|signature)|(?:set-)?cookie|api[_-]?key|access[_-]?key|access[_-]?token|auth|authorization|client[_-]?secret|credential|key|password|security[_-]?token|secret|sig|signature|token)=/iu;
const basicCredentialCandidatePattern =
  /\bbasic\s+([A-Za-z0-9+/]+={0,2})(?=$|[\s,;|}])/giu;
const bearerCredentialCandidatePattern =
  /\bbearer\s+([A-Za-z0-9._~+/=-]+)(?=$|[\s,;|}])/giu;
const compactJwtPattern =
  /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u;
const providerCredentialPattern =
  /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/u;
const uriUserinfoCredentialPattern =
  /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^/\s:@?#]+:[^/\s@?#]+@/iu;
const posixAbsolutePathPattern =
  /(^|[\s'"(=]|:(?!\/\/))\/[^\s,;|'"<>]*/u;
const windowsAbsolutePathPattern =
  /(^|[\s'"(=:])(?:[a-z]:[\\/]|\\\\)[^\s,;|'"<>]*/iu;
const uriShapePattern =
  /\b([a-z][a-z0-9+.-]*):\/\/[^\s,;|'"<>]*/giu;
const secretKeySuffixes = [
  "authorization",
  "apikey",
  "accesskey",
  "credential",
  "credentials",
  "password",
  "privatekey",
  "secret",
  "secretkey",
  "sig",
  "signature",
  "token",
] as const;

interface UnsafeStandardJson {
  readonly message: string;
  readonly path: PropertyKey[];
}

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

function isCredentialKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "auth" ||
    normalized === "bearer" ||
    normalized === "key" ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

function containsCredentialAssignment(value: string): boolean {
  for (const match of value.matchAll(credentialKeyPattern)) {
    if (match[1] !== undefined && isCredentialKey(match[1])) {
      return true;
    }
  }
  return false;
}

function containsBasicCredential(value: string): boolean {
  for (const match of value.matchAll(basicCredentialCandidatePattern)) {
    const encoded = match[1];
    if (encoded === undefined || encoded.length % 4 === 1) continue;
    try {
      if (globalThis.atob(encoded).includes(":")) return true;
    } catch {}
  }
  return false;
}

function containsBearerCredential(value: string): boolean {
  for (const match of value.matchAll(bearerCredentialCandidatePattern)) {
    const token = match[1]?.replace(/\.+$/u, "");
    if (token !== undefined && /[^A-Za-z]/u.test(token)) return true;
  }
  return false;
}

function containsDisallowedUriShape(value: string): boolean {
  for (const match of value.matchAll(uriShapePattern)) {
    const scheme = match[1]?.toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "ws" && scheme !== "wss") {
      return true;
    }
  }
  return false;
}

function unsafeString(value: string): boolean {
  return (
    containsBasicCredential(value) ||
    containsBearerCredential(value) ||
    compactJwtPattern.test(value) ||
    providerCredentialPattern.test(value) ||
    containsCredentialAssignment(value) ||
    secretQueryParameterPattern.test(value) ||
    uriUserinfoCredentialPattern.test(value) ||
    containsDisallowedUriShape(value) ||
    posixAbsolutePathPattern.test(value) ||
    windowsAbsolutePathPattern.test(value)
  );
}

function findUnsafeStandardJson(
  value: JsonValue,
  path: PropertyKey[] = [],
): UnsafeStandardJson | undefined {
  if (typeof value === "string") {
    return unsafeString(value)
      ? { message: "Standard JSON contains an unsafe string", path }
      : undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, nested] of value.entries()) {
      const issue = findUnsafeStandardJson(nested, [...path, index]);
      if (issue !== undefined) return issue;
    }
    return undefined;
  }
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  for (const [key, nested] of Object.entries(value)) {
    const nestedPath = [...path, key];
    if (isCredentialKey(key)) {
      return { message: "Standard JSON contains a credential-bearing key", path: nestedPath };
    }
    const issue = findUnsafeStandardJson(nested, nestedPath);
    if (issue !== undefined) return issue;
  }
  return undefined;
}

function addStandardSafeJsonIssue(value: JsonValue, context: z.RefinementCtx): void {
  const issue = findUnsafeStandardJson(value);
  if (issue !== undefined) {
    context.addIssue({ code: "custom", ...issue });
  }
}

export const standardSafeJsonValueSchema = z.json().superRefine(addStandardSafeJsonIssue);

export const standardSafeJsonRecordSchema = z
  .record(z.string(), z.json())
  .superRefine(addStandardSafeJsonIssue);

export type StandardSafeJsonValue = z.output<typeof standardSafeJsonValueSchema>;
export type StandardSafeJsonRecord = z.output<typeof standardSafeJsonRecordSchema>;
