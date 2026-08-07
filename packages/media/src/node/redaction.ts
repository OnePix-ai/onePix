const redacted = "[REDACTED]";
const authorizationPattern =
  /\bauthorization\s*:\s*(?:basic|bearer)\s+[^\s,;|]+/giu;
const standaloneCredentialPattern =
  /\b(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]+/giu;
const compactJwtPattern =
  /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;
const providerCredentialPattern =
  /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/gu;
const uriUserinfoCredentialPattern =
  /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@?#]+:[^/\s@?#]+@/giu;
const authorizationPatternWithValue =
  /\bauthorization["']?\s*[:=]\s*["']?(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]+["']?/giu;
const assignmentPattern =
  /\b([A-Za-z][A-Za-z0-9_-]{0,63})["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;|}]+)/gu;
const queryAssignmentPattern = /([?&])([^=&#\s]+)=[^&#\s|]*/gu;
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

export interface MediaRedactionContext {
  readonly roots: readonly string[];
  readonly userText?: readonly string[];
}

export function redactMediaText(
  value: string,
  context: MediaRedactionContext,
): string {
  let sanitized = value;
  const privateValues = [...context.roots, ...(context.userText ?? [])]
    .filter((candidate) => candidate.length > 0)
    .sort((left, right) => right.length - left.length);
  for (const privateValue of privateValues) {
    sanitized = sanitized.replace(
      new RegExp(escapeRegExp(privateValue), "giu"),
      redacted,
    );
  }
  sanitized = sanitized
    .replace(
      uriUserinfoCredentialPattern,
      (_match, scheme: string) => `${scheme}${redacted}@`,
    )
    .replace(compactJwtPattern, redacted)
    .replace(providerCredentialPattern, redacted)
    .replace(authorizationPatternWithValue, redacted)
    .replace(authorizationPattern, redacted)
    .replace(standaloneCredentialPattern, redacted)
    .replace(
      assignmentPattern,
      (match, key: string) => isSecretKey(key) ? redacted : match,
    )
    .replace(
      queryAssignmentPattern,
      (match, boundary: string, key: string) =>
        isSecretKey(decodeQueryKey(key))
          ? `${boundary}${redacted}`
          : match,
    );
  return sanitized;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isSecretKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "auth" ||
    normalized === "bearer" ||
    normalized === "cookie" ||
    normalized === "key" ||
    normalized === "setcookie" ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

function decodeQueryKey(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
