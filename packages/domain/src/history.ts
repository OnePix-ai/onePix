import { z } from "zod";

const authorizationValuePattern =
  /\bauthorization\s*:\s*(?:basic|bearer)\s+[^\s,;]+/iu;
const secretQueryParameterPattern =
  /[?&](?:x-(?:amz|goog)-(?:credential|security-token|signature)|(?:set-)?cookie|api[_-]?key|access[_-]?token|authorization|client[_-]?secret|credential|password|security[_-]?token|secret|sig|signature|token)=/iu;
const rawResponseKeyPattern =
  /^(?:raw(?:model|provider)?response|(?:model|provider)(?:raw)?response)$/u;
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
  "token",
] as const;

interface UnsafeHistoryValue {
  readonly message: string;
  readonly path: PropertyKey[];
}

function isSecretBearingKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "bearer" ||
    normalized === "cookie" ||
    normalized === "setcookie" ||
    rawResponseKeyPattern.test(normalized) ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

function findUnsafeHistoryValue(
  value: unknown,
  path: PropertyKey[] = [],
): UnsafeHistoryValue | undefined {
  if (typeof value === "string") {
    if (authorizationValuePattern.test(value)) {
      return { message: "Authorization values are not allowed in history data", path };
    }
    return secretQueryParameterPattern.test(value)
      ? { message: "Signed or credential URL queries are not allowed in history data", path }
      : undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, nested] of value.entries()) {
      const issue = findUnsafeHistoryValue(nested, [...path, index]);
      if (issue !== undefined) {
        return issue;
      }
    }
    return undefined;
  }
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  for (const [key, nested] of Object.entries(value)) {
    const nestedPath = [...path, key];
    if (isSecretBearingKey(key)) {
      return { message: "Secret-bearing keys are not allowed in history data", path: nestedPath };
    }
    const issue = findUnsafeHistoryValue(nested, nestedPath);
    if (issue !== undefined) {
      return issue;
    }
  }
  return undefined;
}

function addHistorySafetyIssue(value: unknown, context: z.RefinementCtx): void {
  const issue = findUnsafeHistoryValue(value);
  if (issue !== undefined) {
    context.addIssue({ code: "custom", ...issue });
  }
}

export const historyTextSchema = z.string().superRefine(addHistorySafetyIssue);

export const historyJsonValueSchema = z.json().superRefine(addHistorySafetyIssue);

export const historyJsonObjectSchema = z
  .record(z.string(), z.json())
  .superRefine(addHistorySafetyIssue);
