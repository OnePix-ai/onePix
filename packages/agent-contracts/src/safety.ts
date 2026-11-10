import {
  pipelineReferenceSchema,
  relativeArtifactPathSchema,
  skillReferenceSchema,
  taskIdSchema,
  toolReferenceSchema,
} from "@onepix/domain";
import { z } from "zod";

export type JsonPrimitive = boolean | null | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface SafetyIssue {
  readonly message: string;
  readonly path: readonly (string | number)[];
}

export interface JsonPreflightOptions {
  readonly maxArrayItems: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxObjectKeys: number;
  readonly maxSerializedBytes: number;
  readonly maxStringBytes: number;
}

export interface JsonPreflightSuccess {
  readonly ok: true;
  readonly serializedBytes: number;
  readonly value: JsonValue;
}

export interface JsonPreflightFailure {
  readonly issues: readonly SafetyIssue[];
  readonly ok: false;
}

export type JsonPreflightResult = JsonPreflightSuccess | JsonPreflightFailure;

interface InspectedJsonValue {
  readonly serializedBytes: number;
  readonly value: JsonValue;
}

export const REDACTED = "[redacted]";
export const MAX_AGENT_TASK_ID_CHARS = 128;
export const MAX_AGENT_RELATIVE_ARTIFACT_PATH_BYTES = 4_096;

const textEncoder = new TextEncoder();

const authorizationValuePattern =
  /\bauthorization\s*:\s*(?:basic|bearer)\s+[^\s,;]+/iu;
const standaloneCredentialPattern =
  /\b(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]+/iu;
const credentialAssignmentPattern =
  /\b(?:api[_-]?key|access[_-]?token|auth|authorization|client[_-]?secret|credential|password|private[_-]?key|secret|token)\s*[:=]\s*[^\s,;]+/iu;
const compactJwtPattern =
  /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u;
const providerCredentialPattern =
  /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/u;
const uriUserinfoCredentialPattern =
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@?#]+:[^/\s@?#]+@/iu;
const secretQueryParameterPattern =
  /[?&](?:x-(?:amz|goog)-(?:credential|security-token|signature)|(?:set-)?cookie|api[_-]?key|access[_-]?key|access[_-]?token|auth|authorization|client[_-]?secret|credential|key|password|security[_-]?token|secret|sig|signature|token)=/iu;
const rawResponseLabelPattern =
  /\b(?:(?:raw[\s_-]+)?(?:model|provider)[\s_-]+(?:raw[\s_-]+)?response|raw[\s_-]*(?:model|provider)?[\s_-]*response)\s*:/iu;
const rawResponseKeyPattern =
  /^(?:raw(?:model|provider)?response|(?:model|provider)(?:raw)?response)$/u;
const secretKeyAliases = ["auth", "key"] as const;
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

function byteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

function jsonPrimitiveByteLength(value: JsonPrimitive): number {
  return byteLength(JSON.stringify(value));
}

function jsonStringByteLength(value: string): number {
  return byteLength(JSON.stringify(value));
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function addIssue(issues: SafetyIssue[], message: string, path: readonly (string | number)[]): void {
  issues.push({ message, path });
}

export function addSecretStringIssue(
  context: z.RefinementCtx,
  value: string,
  path: readonly (string | number)[],
  message = "String contains secret-bearing syntax",
): void {
  if (isSecretBearingString(value)) {
    context.addIssue({ code: "custom", message, path: [...path] });
  }
}

export function secretSafeStringSchema(
  schema: z.ZodType<string>,
  message = "String contains secret-bearing syntax",
): z.ZodType<string> {
  return schema.superRefine((value, context) => {
    addSecretStringIssue(context, value, [], message);
  });
}

export const agentDottedIdentifierSchema = secretSafeStringSchema(
  z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  "Identifier contains secret-bearing syntax",
);

export const agentApprovalIdentifierSchema = secretSafeStringSchema(
  z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u),
  "Identifier contains secret-bearing syntax",
);

export const agentTaskIdSchema = secretSafeStringSchema(
  taskIdSchema.superRefine((value, context) => {
    if (value.length > MAX_AGENT_TASK_ID_CHARS) {
      context.addIssue({
        code: "custom",
        message: "Pipeline task ID exceeds 128 ASCII characters",
      });
    }
  }),
  "Pipeline task ID contains secret-bearing syntax",
);

export const agentRelativeArtifactPathSchema = secretSafeStringSchema(
  relativeArtifactPathSchema.superRefine((value, context) => {
    if (jsonStringByteLength(value) > MAX_AGENT_RELATIVE_ARTIFACT_PATH_BYTES) {
      context.addIssue({
        code: "custom",
        message: "Artifact path exceeds 4096 UTF-8 bytes",
      });
    }
  }),
  "Artifact path contains secret-bearing syntax",
);

export const agentPipelineReferenceSchema = pipelineReferenceSchema.superRefine((pipeline, context) => {
  addSecretStringIssue(context, pipeline.id, ["id"], "Pipeline ID contains secret-bearing syntax");
});

export const agentToolReferenceSchema = toolReferenceSchema.superRefine((tool, context) => {
  addSecretStringIssue(context, tool.id, ["id"], "Tool ID contains secret-bearing syntax");
});

export const agentSkillReferenceSchema = skillReferenceSchema.superRefine((skill, context) => {
  addSecretStringIssue(context, skill.id, ["id"], "Skill ID contains secret-bearing syntax");
});

function isArrayIndexKey(key: string): boolean {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(key)) {
    return false;
  }
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index <= 4_294_967_294;
}

function inspectJsonValue(
  value: unknown,
  options: JsonPreflightOptions,
  issues: SafetyIssue[],
  path: readonly (string | number)[],
  stack: WeakSet<object>,
  state: { nodes: number; serializedExceeded: boolean },
  depth: number,
  ancestorSerializedBytes: number,
): InspectedJsonValue | undefined {
  state.nodes += 1;
  if (state.nodes > options.maxNodes) {
    addIssue(issues, "JSON value exceeds node limit", path);
    return undefined;
  }
  if (value === null || typeof value === "boolean") {
    const serializedBytes = jsonPrimitiveByteLength(value);
    if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
      state.serializedExceeded = true;
      addIssue(issues, "JSON value exceeds serialized byte limit", path);
      return undefined;
    }
    return { serializedBytes, value };
  }
  if (typeof value === "string") {
    if (byteLength(value) > options.maxStringBytes) {
      addIssue(issues, "String exceeds byte limit", path);
      return undefined;
    }
    const serializedBytes = jsonStringByteLength(value);
    if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
      state.serializedExceeded = true;
      addIssue(issues, "JSON value exceeds serialized byte limit", path);
      return undefined;
    }
    return { serializedBytes, value };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      addIssue(issues, "Numbers must be finite", path);
      return undefined;
    }
    const serializedBytes = jsonPrimitiveByteLength(value);
    if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
      state.serializedExceeded = true;
      addIssue(issues, "JSON value exceeds serialized byte limit", path);
      return undefined;
    }
    return { serializedBytes, value };
  }
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    addIssue(issues, "JSON value contains an unsupported type", path);
    return undefined;
  }
  if (typeof value !== "object") {
    addIssue(issues, "JSON value contains an unsupported type", path);
    return undefined;
  }
  if (depth > options.maxDepth) {
    addIssue(issues, "JSON value exceeds depth limit", path);
    return undefined;
  }
  if (stack.has(value)) {
    addIssue(issues, "JSON value contains a cycle", path);
    return undefined;
  }
  stack.add(value);
  if (Array.isArray(value)) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (
      lengthDescriptor === undefined ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      addIssue(issues, "Array length descriptor is invalid", [...path, "length"]);
      stack.delete(value);
      return undefined;
    }
    const length = lengthDescriptor.value as number;
    if (length > options.maxArrayItems) {
      addIssue(issues, "Array exceeds item limit", path);
      stack.delete(value);
      return undefined;
    }
    const ownKeys = Reflect.ownKeys(value);
    for (const key of ownKeys) {
      if (typeof key === "symbol") {
        addIssue(issues, "Symbol keys are not allowed on arrays", path);
        continue;
      }
      if (key !== "length" && !isArrayIndexKey(key)) {
        addIssue(issues, "Extra array properties are not allowed", [...path, key]);
        continue;
      }
      if (key !== "length" && Number(key) >= length) {
        addIssue(issues, "Array index is outside snapshotted length", [...path, key]);
      }
    }
    const output: JsonValue[] = [];
    let serializedBytes = 2;
    if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
      state.serializedExceeded = true;
      addIssue(issues, "JSON value exceeds serialized byte limit", path);
      stack.delete(value);
      return undefined;
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined) {
        addIssue(issues, "Array holes are not allowed", [...path, index]);
        continue;
      }
      if (!descriptor.enumerable) {
        addIssue(issues, "Non-enumerable array indices are not allowed", [...path, index]);
        continue;
      }
      if (!("value" in descriptor)) {
        addIssue(issues, "Accessor array indices are not allowed", [...path, index]);
        continue;
      }
      const commaBytes = output.length === 0 ? 0 : 1;
      const normalized = inspectJsonValue(
        descriptor.value,
        options,
        issues,
        [...path, index],
        stack,
        state,
        depth + 1,
        ancestorSerializedBytes + serializedBytes + commaBytes,
      );
      if (state.serializedExceeded) {
        stack.delete(value);
        return undefined;
      }
      if (normalized !== undefined) {
        serializedBytes += normalized.serializedBytes + commaBytes;
        if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
          state.serializedExceeded = true;
          addIssue(issues, "JSON value exceeds serialized byte limit", path);
          stack.delete(value);
          return undefined;
        }
        output.push(normalized.value);
      }
    }
    stack.delete(value);
    return { serializedBytes, value: output };
  }
  if (!isPlainObject(value)) {
    addIssue(issues, "Objects must be plain JSON objects", path);
    stack.delete(value);
    return undefined;
  }

  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key === "symbol")) {
    addIssue(issues, "Symbol keys are not allowed", path);
  }
  const stringKeys = ownKeys.filter((key): key is string => typeof key === "string");
  if (stringKeys.length > options.maxObjectKeys) {
    addIssue(issues, "Object exceeds key limit", path);
  }
  const output = Object.create(null) as JsonObject;
  let serializedBytes = 2;
  if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
    state.serializedExceeded = true;
    addIssue(issues, "JSON value exceeds serialized byte limit", path);
    stack.delete(value);
    return undefined;
  }
  let outputKeys = 0;
  for (const key of stringKeys.slice(0, options.maxObjectKeys)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      continue;
    }
    if (!descriptor.enumerable) {
      addIssue(issues, "Non-enumerable properties are not allowed", [...path, key]);
      continue;
    }
    if (!("value" in descriptor)) {
      addIssue(issues, "Accessor properties are not allowed", [...path, key]);
      continue;
    }
    const keyBytes = jsonStringByteLength(key);
    const commaBytes = outputKeys === 0 ? 0 : 1;
    const overheadBytes = keyBytes + 1 + commaBytes;
    if (ancestorSerializedBytes + serializedBytes + overheadBytes > options.maxSerializedBytes) {
      state.serializedExceeded = true;
      addIssue(issues, "JSON value exceeds serialized byte limit", path);
      stack.delete(value);
      return undefined;
    }
    const normalized = inspectJsonValue(
      descriptor.value,
      options,
      issues,
      [...path, key],
      stack,
      state,
      depth + 1,
      ancestorSerializedBytes + serializedBytes + overheadBytes,
    );
    if (state.serializedExceeded) {
      stack.delete(value);
      return undefined;
    }
    if (normalized !== undefined) {
      serializedBytes += overheadBytes + normalized.serializedBytes;
      if (ancestorSerializedBytes + serializedBytes > options.maxSerializedBytes) {
        state.serializedExceeded = true;
        addIssue(issues, "JSON value exceeds serialized byte limit", path);
        stack.delete(value);
        return undefined;
      }
      Object.defineProperty(output, key, {
        configurable: true,
        enumerable: true,
        value: normalized.value,
        writable: true,
      });
      outputKeys += 1;
    }
  }
  stack.delete(value);
  return { serializedBytes, value: output };
}

export function preflightJsonValue(value: unknown, options: JsonPreflightOptions): JsonPreflightResult {
  const issues: SafetyIssue[] = [];
  const normalized = inspectJsonValue(value, options, issues, [], new WeakSet(), { nodes: 0, serializedExceeded: false }, 0, 0);
  if (normalized === undefined) {
    return { issues, ok: false };
  }
  return issues.length === 0
    ? { ok: true, serializedBytes: normalized.serializedBytes, value: normalized.value }
    : { issues, ok: false };
}

function findPrototypePollutionIssue(
  value: JsonValue,
  path: readonly (string | number)[] = [],
): SafetyIssue | undefined {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, nested] of value.entries()) {
      const issue = findPrototypePollutionIssue(nested, [...path, index]);
      if (issue !== undefined) {
        return issue;
      }
    }
    return undefined;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key === "__proto__") {
      return { message: "Prototype-pollution keys are not allowed", path: [...path, key] };
    }
    const issue = findPrototypePollutionIssue(nested, [...path, key]);
    if (issue !== undefined) {
      return issue;
    }
  }
  return undefined;
}

export function preflightSafeJsonValue(
  value: unknown,
  options: JsonPreflightOptions,
): JsonPreflightResult {
  const preflight = preflightJsonValue(value, options);
  if (!preflight.ok) {
    return preflight;
  }
  const safetyIssue = findPrototypePollutionIssue(preflight.value) ?? findHistorySafetyIssue(preflight.value);
  return safetyIssue === undefined
    ? preflight
    : { issues: [safetyIssue], ok: false };
}

export function isSecretBearingKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "bearer" ||
    normalized === "cookie" ||
    normalized === "setcookie" ||
    rawResponseKeyPattern.test(normalized) ||
    secretKeyAliases.some((alias) => normalized === alias) ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

/** Exempt only verified hostname spans and the exact public command that resembles a compact token. */
function hasCompactJwt(value: string): boolean {
  if (!compactJwtPattern.test(value)) return false;
  const hostnames: { start: number; end: number }[] = [];
  for (const match of value.matchAll(/https?:\/\/([^/?#\s<>"'`]+)/giu)) {
    try {
      const url = new URL(match[0]), authority = match[1]!;
      if (url.username || url.password || url.hostname.length > 253 ||
          url.hostname.replace(/\.$/u, "").split(".").some(label => label.length === 0 || label.length > 63) ||
          authority.slice(0, url.hostname.length).toLowerCase() !== url.hostname.toLowerCase() ||
          !/^(?::[0-9]+)?$/u.test(authority.slice(url.hostname.length))) continue;
      const start = match.index + match[0].length - authority.length;
      hostnames.push({ start, end: start + url.hostname.length });
    } catch { /* Unrecognized URL text retains the conservative token check. */ }
  }
  // Overlapping triples retain tokens after a long hostname prefix.
  for (const match of value.matchAll(new RegExp(`(?=(${compactJwtPattern.source}))`, "gu"))) {
    const token = match[1]!;
    const end = match.index + token.length;
    const publicNativeCommand = token === "resources.knowledge.read-section" &&
      !/[A-Za-z0-9_.-]/u.test(value.charAt(match.index - 1)) &&
      (!/[A-Za-z0-9_.-]/u.test(value.charAt(end)) ||
        value.charAt(end) === "." && !/[A-Za-z0-9_.-]/u.test(value.charAt(end + 1)));
    if (!publicNativeCommand && !hostnames.some(host => match.index >= host.start && match.index + token.length <= host.end)) return true;
    // Real JWT headers are JSON objects, including when a token is placed in a hostname.
    try {
      const header = JSON.parse(atob(token.split(".")[0]!.replaceAll("-", "+").replaceAll("_", "/"))) as unknown;
      if (header !== null && typeof header === "object" && !Array.isArray(header)) return true;
    } catch { /* Ordinary DNS labels are not encoded JSON token headers. */ }
  }
  return false;
}

export function isSecretBearingString(value: string): boolean {
  return (
    authorizationValuePattern.test(value) ||
    standaloneCredentialPattern.test(value) ||
    credentialAssignmentPattern.test(value) ||
    hasCompactJwt(value) ||
    providerCredentialPattern.test(value) ||
    uriUserinfoCredentialPattern.test(value) ||
    secretQueryParameterPattern.test(value) ||
    rawResponseLabelPattern.test(value)
  );
}

export function findHistorySafetyIssue(value: JsonValue, path: readonly (string | number)[] = []): SafetyIssue | undefined {
  if (typeof value === "string") {
    if (isSecretBearingString(value)) {
      return { message: "Secret-bearing strings are not allowed in history data", path };
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const [index, nested] of value.entries()) {
      const issue = findHistorySafetyIssue(nested, [...path, index]);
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
    const issue = findHistorySafetyIssue(nested, nestedPath);
    if (issue !== undefined) {
      return issue;
    }
  }
  return undefined;
}

export function canonicalJsonValue(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((nested) => canonicalJsonValue(nested)).join(",")}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(value[key] as JsonValue)}`)
    .join(",")}}`;
}

export function addPreflightIssues(context: z.RefinementCtx, issues: readonly SafetyIssue[]): void {
  for (const issue of issues) {
    context.addIssue({ code: "custom", message: issue.message, path: [...issue.path] });
  }
}
