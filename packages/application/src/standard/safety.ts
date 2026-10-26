import { z } from "zod";

import type { JsonObject, JsonValue } from "../ports.js";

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
  /(^|[\s'"(=]|:(?!\/\/))\/[^\s,;|'"<>]*/gu;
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
const maximumSafetyCacheEntries = 2_048;
const credentialKeyCache = new Map<string, boolean>();
const unsafeStringCache = new Map<string, boolean>();

interface UnsafeStandardJson {
  readonly message: string;
  readonly path: PropertyKey[];
}

interface StandardJsonParseState {
  readonly ancestors: WeakSet<object>;
  readonly copy: boolean;
  issue?: UnsafeStandardJson;
  readonly path: PropertyKey[];
}

const INVALID_STANDARD_JSON = Symbol("INVALID_STANDARD_JSON");

function cacheSafetyResult(
  cache: Map<string, boolean>,
  key: string,
  value: boolean,
): boolean {
  if (cache.size >= maximumSafetyCacheEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

function isCredentialKey(key: string): boolean {
  const cached = credentialKeyCache.get(key);
  if (cached !== undefined) return cached;
  let terminal = "";
  for (let index = key.length - 1; index >= 0; index -= 1) {
    const candidate = key[index]!.toLowerCase();
    if (candidate >= "a" && candidate <= "z" || candidate >= "0" && candidate <= "9") {
      terminal = candidate;
      break;
    }
  }
  if (!"nylsdtgehr".includes(terminal)) {
    return cacheSafetyResult(credentialKeyCache, key, false);
  }
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return cacheSafetyResult(credentialKeyCache, key, (
    normalized === "auth" ||
    normalized === "bearer" ||
    normalized === "key" ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  ));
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

function containsPosixAbsolutePath(value:string):boolean{
  const first=value.search(/\S/u),last=value.trimEnd().length-1;
  for(const match of value.matchAll(posixAbsolutePathPattern)){
    const prefix=match[1]??"",slash=match.index!+prefix.length;
    // A bilingual/prose separator has no path component and has nonempty text
    // on both sides. Roots, leading/quoted paths and later real paths still fail.
    if(match[0].length===prefix.length+1&&first<slash&&last>slash&&
        /\s/u.test(value[slash-1]??"")&&/\s/u.test(value[slash+1]??""))continue;
    return true;
  }
  return false;
}

function unsafeString(value: string): boolean {
  const cached = unsafeStringCache.get(value);
  if (cached !== undefined) return cached;
  const hasAssignment = value.includes(":") || value.includes("=");
  const hasSlash = value.includes("/");
  const providerCandidate =
    value.includes("sk-") ||
    value.includes("ghp_") ||
    value.includes("github_pat_") ||
    value.includes("xox") ||
    value.includes("AKIA") ||
    value.includes("AIza");
  const authorizationCandidate = /basic|bearer/iu.test(value);
  return cacheSafetyResult(unsafeStringCache, value, (
    (authorizationCandidate && containsBasicCredential(value)) ||
    (authorizationCandidate && containsBearerCredential(value)) ||
    (value.indexOf(".") !== value.lastIndexOf(".") &&
      compactJwtPattern.test(value)) ||
    (providerCandidate && providerCredentialPattern.test(value)) ||
    (hasAssignment && containsCredentialAssignment(value)) ||
    (
      value.includes("=") &&
      (value.includes("?") || value.includes("&")) &&
      secretQueryParameterPattern.test(value)
    ) ||
    (
      value.includes("//") &&
      value.includes("@") &&
      uriUserinfoCredentialPattern.test(value)
    ) ||
    (value.includes("://") && containsDisallowedUriShape(value)) ||
    (hasSlash && containsPosixAbsolutePath(value)) ||
    (
      (value.includes("\\") || (hasSlash && value.includes(":"))) &&
      windowsAbsolutePathPattern.test(value)
    )
  ));
}

function rejectStandardJson(
  state: StandardJsonParseState,
  message: string,
): typeof INVALID_STANDARD_JSON {
  state.issue ??= { message, path: [...state.path] };
  return INVALID_STANDARD_JSON;
}

function cloneStandardSafeJson(
  value: unknown,
  state: StandardJsonParseState,
): JsonValue | typeof INVALID_STANDARD_JSON {
  if (typeof value === "string") {
    return unsafeString(value)
      ? rejectStandardJson(state, "Standard JSON contains an unsafe string")
      : value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value
      : rejectStandardJson(state, "Standard JSON contains an invalid value");
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (state.ancestors.has(value)) {
      return rejectStandardJson(state, "Standard JSON contains a cycle");
    }
    state.ancestors.add(value);
    try {
      const parsed: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        state.path.push(index);
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          return rejectStandardJson(
            state,
            "Standard JSON contains an invalid value",
          );
        }
        const nested = cloneStandardSafeJson(value[index], state);
        state.path.pop();
        if (nested === INVALID_STANDARD_JSON) return nested;
        if (state.copy) parsed.push(nested);
      }
      return state.copy ? parsed : value as JsonValue[];
    } finally {
      state.ancestors.delete(value);
    }
  }
  if (typeof value !== "object") {
    return rejectStandardJson(state, "Standard JSON contains an invalid value");
  }
  let prototype: object | null;
  let keys: string[];
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Object.keys(value);
    if (
      Object.getOwnPropertySymbols(value).some((key) =>
        Object.prototype.propertyIsEnumerable.call(value, key)
      )
    ) {
      return rejectStandardJson(state, "Standard JSON contains an invalid key");
    }
  } catch {
    return rejectStandardJson(state, "Standard JSON contains an invalid value");
  }
  if (prototype !== Object.prototype && prototype !== null) {
    return rejectStandardJson(state, "Standard JSON contains an invalid object");
  }
  if (state.ancestors.has(value)) {
    return rejectStandardJson(state, "Standard JSON contains a cycle");
  }
  state.ancestors.add(value);
  try {
    const parsed: Record<string, JsonValue> = {};
    for (const key of keys) {
      state.path.push(key);
      if (isCredentialKey(key)) {
        return rejectStandardJson(
          state,
          "Standard JSON contains a credential-bearing key",
        );
      }
      let nestedValue: unknown;
      try {
        nestedValue = (value as Record<string, unknown>)[key];
      } catch {
        return rejectStandardJson(
          state,
          "Standard JSON contains an invalid value",
        );
      }
      const nested = cloneStandardSafeJson(nestedValue, state);
      state.path.pop();
      if (nested === INVALID_STANDARD_JSON) return nested;
      if (!state.copy) continue;
      if (key === "__proto__") {
        Object.defineProperty(parsed, key, {
          configurable: true,
          enumerable: true,
          value: nested,
          writable: true,
        });
      } else {
        parsed[key] = nested;
      }
    }
    return parsed;
  } finally {
    state.ancestors.delete(value);
  }
}

function parseStandardSafeJson(value: unknown): {
  readonly issue?: UnsafeStandardJson;
  readonly value?: JsonValue;
} {
  const state: StandardJsonParseState = {
    ancestors: new WeakSet(),
    copy: true,
    path: [],
  };
  const parsed = cloneStandardSafeJson(value, state);
  return parsed === INVALID_STANDARD_JSON
    ? { issue: state.issue! }
    : { value: parsed };
}

export function isStandardSafeJsonValue(value: unknown): value is JsonValue {
  const state: StandardJsonParseState = {
    ancestors: new WeakSet(),
    copy: false,
    path: [],
  };
  return cloneStandardSafeJson(value, state) !== INVALID_STANDARD_JSON;
}

function addParseIssue(
  context: z.RefinementCtx,
  issue: UnsafeStandardJson,
): void {
  context.addIssue({ code: "custom", ...issue });
}

export const standardSafeJsonValueSchema = z.unknown().transform(
  (value, context): JsonValue => {
    const parsed = parseStandardSafeJson(value);
    if (parsed.issue !== undefined) {
      addParseIssue(context, parsed.issue);
      return z.NEVER;
    }
    return parsed.value!;
  },
);

export const standardSafeJsonRecordSchema = z.unknown().transform(
  (value, context): JsonObject => {
    const parsed = parseStandardSafeJson(value);
    if (
      parsed.issue !== undefined ||
      parsed.value === null ||
      Array.isArray(parsed.value) ||
      typeof parsed.value !== "object"
    ) {
      addParseIssue(context, parsed.issue ?? {
        message: "Standard JSON record must be an object",
        path: [],
      });
      return z.NEVER;
    }
    return parsed.value;
  },
);

export type StandardSafeJsonValue = z.output<typeof standardSafeJsonValueSchema>;
export type StandardSafeJsonRecord = z.output<typeof standardSafeJsonRecordSchema>;
