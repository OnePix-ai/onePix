import type { JsonObject, JsonValue } from "./ports.js";

const REDACTED = "[REDACTED]";
const REDACTED_KEY = "redacted";
const MAX_SANITIZE_STRING_LENGTH = 64 * 1_024;
const MAX_SANITIZE_DEPTH = 32;
const MAX_SANITIZE_NODES = 20_000;
const assignmentWhitespacePattern = /\s/u;
const httpUrlPattern = /^\s*https?:\/\//iu;
const queryAssignmentPattern = /([?&])([^=&#\s]+)=[^&#\s]*/gu;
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

const BUDGET_EXCEEDED = Symbol("BUDGET_EXCEEDED");

interface SanitizationBudget {
  visitedNodes: number;
}

interface SanitizedValue {
  changed: boolean;
  value: JsonValue;
}

interface SanitizedText {
  changed: boolean;
  value: string;
}

interface TextReplacement {
  end: number;
  start: number;
  value: string;
}

interface AssignmentCandidate {
  boundary: string;
  delimiter: ":" | "=";
  key: string;
  quoted: boolean;
  valueStart: number;
}

interface AssignmentAttempt {
  candidate?: AssignmentCandidate;
  next: number;
}

type SanitizationResult = SanitizedValue | typeof BUDGET_EXCEEDED;
type ScanResult = number | typeof BUDGET_EXCEEDED;

function isSecretKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "bearer" ||
    normalized === "cookie" ||
    normalized === "setcookie" ||
    /^(?:raw(?:model|provider)?response|(?:model|provider)rawresponse)$/u.test(normalized) ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

function sanitizeString(
  value: string,
  budget: SanitizationBudget,
  depth: number,
): SanitizationResult {
  if (value.length > MAX_SANITIZE_STRING_LENGTH) {
    return BUDGET_EXCEEDED;
  }

  let firstNonWhitespace = 0;
  while (
    firstNonWhitespace < value.length &&
    assignmentWhitespacePattern.test(value[firstNonWhitespace]!)
  ) {
    firstNonWhitespace += 1;
  }
  const first = value[firstNonWhitespace];
  if (first === "{" || first === "[" || first === "\"") {
    try {
      JSON.parse(value);
      return sanitizeCompleteJson(value, budget, depth);
    } catch {}
  }

  const assignmentResult = value.includes(":") || value.includes("=")
    ? redactSecretAssignments(value)
    : { changed: false, value };
  if (assignmentResult === BUDGET_EXCEEDED) {
    return BUDGET_EXCEEDED;
  }
  const withoutCredentials = assignmentResult.value;

  if (httpUrlPattern.test(withoutCredentials)) {
    try {
      const url = new URL(withoutCredentials);
      if (url.protocol === "http:" || url.protocol === "https:") {
        let changed = false;
        for (const key of [...url.searchParams.keys()]) {
          if (isSecretKey(key)) {
            url.searchParams.delete(key);
            changed = true;
          }
        }
        if (changed) {
          return { changed: true, value: url.toString() };
        }
      }
    } catch {}
  }

  const sanitized = withoutCredentials.includes("=") &&
      (withoutCredentials.includes("?") || withoutCredentials.includes("&"))
    ? withoutCredentials.replace(
      queryAssignmentPattern,
      (match, boundary: string, key: string) =>
        isSecretKey(decodeQueryKey(key)) ? `${boundary}${REDACTED}` : match,
    )
    : withoutCredentials;
  return { changed: sanitized !== value, value: sanitized };
}

function sanitizeCompleteJson(
  source: string,
  budget: SanitizationBudget,
  depth: number,
): SanitizationResult {
  const rawResult = sanitizeRawJsonTokens(source, budget, depth + 1);
  if (rawResult === BUDGET_EXCEEDED) {
    return BUDGET_EXCEEDED;
  }
  return rawResult;
}

function sanitizeRawJsonTokens(
  source: string,
  budget: SanitizationBudget,
  depth: number,
): SanitizedText | typeof BUDGET_EXCEEDED {
  const replacements: TextReplacement[] = [];
  const end = scanJsonValue(source, skipJsonWhitespace(source, 0), budget, depth, replacements);
  if (end === BUDGET_EXCEEDED) {
    return BUDGET_EXCEEDED;
  }
  if (replacements.length === 0) {
    return { changed: false, value: source };
  }
  return { changed: true, value: applyTextReplacements(source, replacements) };
}

function scanJsonValue(
  source: string,
  start: number,
  budget: SanitizationBudget,
  depth: number,
  replacements: TextReplacement[],
): ScanResult {
  if (depth > MAX_SANITIZE_DEPTH || !consumeNode(budget)) {
    return BUDGET_EXCEEDED;
  }

  const index = skipJsonWhitespace(source, start);
  const first = source[index];
  if (first === "{") {
    return scanJsonObject(source, index, budget, depth, replacements);
  }
  if (first === "[") {
    return scanJsonArray(source, index, budget, depth, replacements);
  }
  if (first === "\"") {
    return scanJsonStringValue(source, index, budget, depth, replacements);
  }
  return scanJsonPrimitive(source, index);
}

function scanJsonStringValue(
  source: string,
  start: number,
  budget: SanitizationBudget,
  depth: number,
  replacements: TextReplacement[],
): ScanResult {
  const end = scanQuotedValue(source, start, "\"");
  let decoded: unknown;
  try {
    decoded = JSON.parse(source.slice(start, end));
  } catch {
    return BUDGET_EXCEEDED;
  }
  if (typeof decoded !== "string") {
    return BUDGET_EXCEEDED;
  }

  const sanitized = sanitizeVisitedValue(decoded, budget, depth);
  if (sanitized === BUDGET_EXCEEDED || typeof sanitized.value !== "string") {
    return BUDGET_EXCEEDED;
  }
  if (sanitized.changed) {
    replacements.push({ end, start, value: JSON.stringify(sanitized.value) });
  }
  return end;
}

function scanJsonObject(
  source: string,
  start: number,
  budget: SanitizationBudget,
  depth: number,
  replacements: TextReplacement[],
): ScanResult {
  let cursor = skipJsonWhitespace(source, start + 1);
  if (source[cursor] === "}") {
    return cursor + 1;
  }

  while (cursor < source.length) {
    if (source[cursor] !== "\"") {
      return BUDGET_EXCEEDED;
    }
    const keyStart = cursor;
    const keyEnd = scanQuotedValue(source, cursor, "\"");
    let key: unknown;
    try {
      key = JSON.parse(source.slice(cursor, keyEnd));
    } catch {
      return BUDGET_EXCEEDED;
    }
    if (typeof key !== "string" || key.length > MAX_SANITIZE_STRING_LENGTH) {
      return BUDGET_EXCEEDED;
    }

    cursor = skipJsonWhitespace(source, keyEnd);
    if (source[cursor] !== ":") {
      return BUDGET_EXCEEDED;
    }
    cursor = skipJsonWhitespace(source, cursor + 1);

    let valueEnd: ScanResult;
    if (isSecretKey(key)) {
      if (!consumeNode(budget)) {
        return BUDGET_EXCEEDED;
      }
      replacements.push({
        end: keyEnd,
        start: keyStart,
        value: JSON.stringify(REDACTED_KEY),
      });
      valueEnd = scanJsonRawValue(source, cursor, depth + 1);
      if (valueEnd !== BUDGET_EXCEEDED) {
        replacements.push({
          end: valueEnd,
          start: cursor,
          value: JSON.stringify(REDACTED),
        });
      }
    } else {
      valueEnd = scanJsonValue(source, cursor, budget, depth + 1, replacements);
    }
    if (valueEnd === BUDGET_EXCEEDED) {
      return BUDGET_EXCEEDED;
    }

    cursor = skipJsonWhitespace(source, valueEnd);
    if (source[cursor] === "}") {
      return cursor + 1;
    }
    if (source[cursor] !== ",") {
      return BUDGET_EXCEEDED;
    }
    cursor = skipJsonWhitespace(source, cursor + 1);
  }

  return BUDGET_EXCEEDED;
}

function scanJsonArray(
  source: string,
  start: number,
  budget: SanitizationBudget,
  depth: number,
  replacements: TextReplacement[],
): ScanResult {
  let cursor = skipJsonWhitespace(source, start + 1);
  if (source[cursor] === "]") {
    return cursor + 1;
  }

  while (cursor < source.length) {
    const valueEnd = scanJsonValue(source, cursor, budget, depth + 1, replacements);
    if (valueEnd === BUDGET_EXCEEDED) {
      return BUDGET_EXCEEDED;
    }
    cursor = skipJsonWhitespace(source, valueEnd);
    if (source[cursor] === "]") {
      return cursor + 1;
    }
    if (source[cursor] !== ",") {
      return BUDGET_EXCEEDED;
    }
    cursor = skipJsonWhitespace(source, cursor + 1);
  }

  return BUDGET_EXCEEDED;
}

function scanJsonRawValue(source: string, start: number, depth: number): ScanResult {
  if (depth > MAX_SANITIZE_DEPTH) {
    return BUDGET_EXCEEDED;
  }
  const first = source[start];
  if (first === "\"") {
    return scanQuotedValue(source, start, first);
  }
  if (first === "{" || first === "[") {
    return scanStructuredValue(source, start, depth);
  }
  return scanJsonPrimitive(source, start);
}

function scanJsonPrimitive(source: string, start: number): number {
  let cursor = start;
  while (cursor < source.length) {
    const character = source[cursor];
    if (
      character === "," ||
      character === "}" ||
      character === "]" ||
      isJsonWhitespace(character)
    ) {
      break;
    }
    cursor += 1;
  }
  return cursor;
}

function skipJsonWhitespace(source: string, start: number): number {
  let cursor = start;
  while (cursor < source.length && isJsonWhitespace(source[cursor])) {
    cursor += 1;
  }
  return cursor;
}

function isJsonWhitespace(value: string | undefined): boolean {
  return value === " " || value === "\t" || value === "\r" || value === "\n";
}

function applyTextReplacements(source: string, replacements: TextReplacement[]): string {
  const segments: string[] = [];
  let cursor = 0;
  for (const replacement of replacements) {
    segments.push(source.slice(cursor, replacement.start), replacement.value);
    cursor = replacement.end;
  }
  segments.push(source.slice(cursor));
  return segments.join("");
}

function redactSecretAssignments(
  value: string,
): SanitizedText | typeof BUDGET_EXCEEDED {
  let scan = 0;
  let outputCursor = 0;
  let boundary = "";
  let changed = false;
  const segments: string[] = [];

  while (scan < value.length) {
    const attempt = parseAssignmentCandidate(value, scan, boundary);
    boundary = "";
    if (attempt.candidate === undefined) {
      if (attempt.next === scan && isAssignmentBoundary(value[scan])) {
        boundary = value[scan] ?? "";
        scan += 1;
        continue;
      }
      scan = findNextAssignmentBoundary(value, Math.max(scan + 1, attempt.next));
      if (scan < value.length) {
        boundary = value[scan] ?? "";
        scan += 1;
      }
      continue;
    }
    const candidate = attempt.candidate;
    if (!isSecretKey(candidate.key) || !isStructuredAssignment(candidate)) {
      scan = candidate.valueStart;
      continue;
    }

    const valueEnd = scanAssignmentValue(value, candidate.valueStart);
    if (valueEnd === BUDGET_EXCEEDED) {
      return BUDGET_EXCEEDED;
    }
    segments.push(
      value.slice(outputCursor, candidate.valueStart),
      redactEncodedValue(value.slice(candidate.valueStart, valueEnd)),
    );
    changed = true;
    outputCursor = valueEnd;
    scan = valueEnd;
  }

  if (!changed) {
    return { changed: false, value };
  }
  segments.push(value.slice(outputCursor));
  return { changed: true, value: segments.join("") };
}

function findNextAssignmentBoundary(source: string, start: number): number {
  let cursor = start;
  while (cursor < source.length && !isAssignmentBoundary(source[cursor])) {
    cursor += 1;
  }
  return cursor;
}

function parseAssignmentCandidate(
  source: string,
  start: number,
  boundary: string,
): AssignmentAttempt {
  const leadingWhitespace = skipAssignmentWhitespaceWithBoundary(
    source,
    start,
    boundary,
  );
  let cursor = leadingWhitespace.cursor;
  let quoted = false;
  if (source[cursor] === "\"" || source[cursor] === "'") {
    quoted = true;
    cursor += 1;
  }

  const keyStart = cursor;
  if (!isAsciiLetter(source[cursor])) {
    return { next: cursor };
  }
  cursor += 1;
  while (isAssignmentKeyCharacter(source[cursor])) {
    cursor += 1;
  }
  const key = source.slice(keyStart, cursor);

  if (source[cursor] === "\"" || source[cursor] === "'") {
    cursor += 1;
  }
  const whitespaceStart = cursor;
  cursor = skipAssignmentWhitespace(source, cursor);
  const delimiter = source[cursor];
  if (delimiter !== ":" && delimiter !== "=") {
    return { next: whitespaceStart < cursor ? whitespaceStart : cursor };
  }

  return {
    candidate: {
      boundary: leadingWhitespace.boundary,
      delimiter,
      key,
      quoted,
      valueStart: skipAssignmentWhitespace(source, cursor + 1),
    },
    next: cursor + 1,
  };
}

function skipAssignmentWhitespaceWithBoundary(
  source: string,
  start: number,
  boundary: string,
): { boundary: string; cursor: number } {
  let cursor = start;
  let effectiveBoundary = boundary;
  while (cursor < source.length && isAssignmentWhitespace(source[cursor])) {
    const character = source[cursor];
    if (character === "\r" || character === "\n") {
      effectiveBoundary = character;
    }
    cursor += 1;
  }
  return { boundary: effectiveBoundary, cursor };
}

function skipAssignmentWhitespace(source: string, start: number): number {
  let cursor = start;
  while (cursor < source.length && isAssignmentWhitespace(source[cursor])) {
    cursor += 1;
  }
  return cursor;
}

function isAssignmentBoundary(value: string | undefined): boolean {
  return value === "{" || value === "," || value === ";" || isAssignmentWhitespace(value);
}

function isAssignmentWhitespace(value: string | undefined): boolean {
  return value !== undefined && assignmentWhitespacePattern.test(value);
}

function isAsciiLetter(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const code = value.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAssignmentKeyCharacter(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const code = value.charCodeAt(0);
  return (
    isAsciiLetter(value) ||
    (code >= 48 && code <= 57) ||
    value === "_" ||
    value === "." ||
    value === "-"
  );
}

function scanAssignmentValue(source: string, start: number): ScanResult {
  const first = source[start];
  if (first === "\"" || first === "'") {
    return scanQuotedValue(source, start, first);
  }
  if (first === "{" || first === "[") {
    return scanStructuredValue(source, start, 0);
  }
  return scanPlainValue(source, start);
}

function scanQuotedValue(source: string, start: number, quote: string): number {
  let escaped = false;
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) {
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === quote) {
      return index + 1;
    }
  }
  return source.length;
}

function scanStructuredValue(source: string, start: number, baseDepth: number): ScanResult {
  const closing = source[start] === "{" ? "}" : "]";
  const expectedClosings = [closing];
  let malformedBoundary: number | undefined;
  let quote: string | undefined;
  let escaped = false;

  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (quote !== undefined) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }

    if (character === "\"" || character === "'") {
      quote = character;
      continue;
    }
    if (character === ";" && malformedBoundary === undefined) {
      malformedBoundary = index;
      continue;
    }
    if (character === "{" || character === "[") {
      expectedClosings.push(character === "{" ? "}" : "]");
      if (baseDepth + expectedClosings.length > MAX_SANITIZE_DEPTH) {
        return BUDGET_EXCEEDED;
      }
      continue;
    }
    if (character === expectedClosings.at(-1)) {
      expectedClosings.pop();
      if (expectedClosings.length === 0) {
        return index + 1;
      }
    }
  }

  return malformedBoundary ?? source.length;
}

function scanPlainValue(source: string, start: number): number {
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (
      character === ";" ||
      character === "\r" ||
      character === "\n" ||
      character === "}" ||
      character === "]" ||
      (character === "," && hasFollowingAssignment(source, index + 1))
    ) {
      return index;
    }
  }
  return source.length;
}

function hasFollowingAssignment(source: string, start: number): boolean {
  return parseAssignmentCandidate(source, start, ",").candidate !== undefined;
}

function isStructuredAssignment(candidate: AssignmentCandidate): boolean {
  if (
    candidate.delimiter === "=" ||
    candidate.quoted ||
    candidate.boundary === "" ||
    candidate.boundary === "{" ||
    candidate.boundary === "," ||
    candidate.boundary === ";" ||
    candidate.boundary === "\n" ||
    candidate.boundary === "\r"
  ) {
    return true;
  }
  return false;
}

function redactEncodedValue(value: string): string {
  const leadingWhitespace = value.match(/^\s*/u)?.[0] ?? "";
  const trailingWhitespace = value.match(/\s*$/u)?.[0] ?? "";
  const content = value.slice(
    leadingWhitespace.length,
    value.length - trailingWhitespace.length,
  );
  if (
    content === "[REDACTED]" ||
    content === "\"[REDACTED]\"" ||
    content === "'[REDACTED]'"
  ) {
    return value;
  }

  const quote = content[0];
  const replacement =
    (quote === "\"" || quote === "'") && content.at(-1) === quote
      ? `${quote}[REDACTED]${quote}`
      : "[REDACTED]";
  return `${leadingWhitespace}${replacement}${trailingWhitespace}`;
}

function decodeQueryKey(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function consumeNode(budget: SanitizationBudget): boolean {
  if (budget.visitedNodes >= MAX_SANITIZE_NODES) {
    return false;
  }
  budget.visitedNodes += 1;
  return true;
}

function sanitizeValue(
  value: unknown,
  budget: SanitizationBudget,
  depth: number,
): SanitizationResult {
  if (depth > MAX_SANITIZE_DEPTH || !consumeNode(budget)) {
    return BUDGET_EXCEEDED;
  }
  return sanitizeVisitedValue(value, budget, depth);
}

function sanitizeVisitedValue(
  value: unknown,
  budget: SanitizationBudget,
  depth: number,
): SanitizationResult {
  if (typeof value === "string") {
    return sanitizeString(value, budget, depth);
  }
  if (typeof value === "boolean" || typeof value === "number" || value === null) {
    return { changed: false, value };
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_SANITIZE_NODES) {
      return BUDGET_EXCEEDED;
    }
    const sanitized: JsonValue[] = [];
    let changed = false;
    for (const nested of value) {
      const nestedResult = sanitizeValue(nested, budget, depth + 1);
      if (nestedResult === BUDGET_EXCEEDED) {
        return BUDGET_EXCEEDED;
      }
      sanitized.push(nestedResult.value);
      changed ||= nestedResult.changed;
    }
    return { changed, value: sanitized };
  }
  if (typeof value !== "object") {
    return { changed: true, value: null };
  }

  const sanitized: Record<string, JsonValue> = {};
  let changed = false;
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue;
    }
    if (key.length > MAX_SANITIZE_STRING_LENGTH) {
      return BUDGET_EXCEEDED;
    }
    if (isSecretKey(key)) {
      if (!consumeNode(budget)) {
        return BUDGET_EXCEEDED;
      }
      changed = true;
      continue;
    }
    const nestedResult = sanitizeValue(record[key], budget, depth + 1);
    if (nestedResult === BUDGET_EXCEEDED) {
      return BUDGET_EXCEEDED;
    }
    sanitized[key] = nestedResult.value;
    changed ||= nestedResult.changed;
  }
  return { changed, value: sanitized };
}

export function sanitizeJsonValue(value: unknown): JsonValue {
  const result = sanitizeValue(value, { visitedNodes: 0 }, 0);
  return result === BUDGET_EXCEEDED ? REDACTED : result.value;
}

export function sanitizeJsonObject(value: JsonObject): JsonObject {
  const result = sanitizeValue(value, { visitedNodes: 0 }, 0);
  if (
    result === BUDGET_EXCEEDED ||
    result.value === null ||
    Array.isArray(result.value) ||
    typeof result.value !== "object"
  ) {
    return { redacted: REDACTED };
  }
  return result.value;
}
