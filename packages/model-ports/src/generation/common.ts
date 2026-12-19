import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/domain";
import {
  artifactRefSchema,
  resourceRefSchema,
  taskIdSchema,
  type ArtifactRef,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

const diagnosticDetailLimit = 1_024;
const credentialAssignmentPattern =
  /\b[A-Za-z][A-Za-z0-9_-]{0,63}\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;|}]+)/gu;
const secretQueryParameterPattern =
  /[?&](?:x-(?:amz|goog)-(?:credential|security-token|signature)|(?:set-)?cookie|api[_-]?key|access[_-]?key|access[_-]?token|auth|authorization|client[_-]?secret|credential|key|password|security[_-]?token|secret|sig|signature|token)=/iu;
const standaloneCredentialPattern =
  /\b(?:basic|bearer)\s+[A-Za-z0-9._~+/=-]+/iu;
const compactJwtPattern =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u;
const providerCredentialPattern =
  /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/u;
const uriUserinfoCredentialPattern =
  /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^/\s:@?#]+:[^/\s@?#]+@/iu;
// A slash followed by narrative text after whitespace is a separator. Keep
// named paths and bare/quoted root paths protected.
const posixAbsolutePathPattern =
  /(^|['"(=]|:(?!\/\/))\/[^\s,;|'"<>]*|[\s]\/(?:[^\s,;|'"<>]+|(?=$|[,;|'"<>]))/u;
const windowsAbsolutePathPattern =
  /(^|[\s'"(=:])(?:[a-z]:[\\/]|\\\\)[^\s,;|'"<>]*/iu;
const uriShapePattern =
  /\b([a-z][a-z0-9+.-]*):\/\/[^\s,;|'"<>]*/giu;
const urlShapePattern = /\b[a-z][a-z0-9+.-]*:\/\//iu;
const directMediaUrlPattern = /\b(?:https?|wss?|data|file):(?:\/\/)?[^\s,;|'"<>]*/iu;
const relativePathPattern =
  /(^|[\s'"(=]|:)(?:\.\.?[\\/]|(?:[A-Za-z0-9][A-Za-z0-9._-]*[\\/])+[A-Za-z0-9][A-Za-z0-9._-]*)/u;
const timestampedTaskIdPattern = /^[0-9]{8}_[0-9]{6}_[a-z0-9]+$/u;
const legacyTaskIdPattern = /^task[_-]+[a-z0-9][a-z0-9_-]*$/u;
const forbiddenOpaqueValuePattern = /^credential_[a-z0-9]{26}$/u;
const providerSnapshotIdPattern = /(?:^|\W)provider_snapshot_[a-z0-9]{64}(?:$|\W)/iu;
const rendererRelativeEndpointPathPattern =
  /^\/v[1-9][0-9]*(?:\/[A-Za-z0-9._~-]+)*$/u;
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

function isCredentialKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  return (
    normalized === "auth" ||
    normalized === "bearer" ||
    normalized === "key" ||
    secretKeySuffixes.some((suffix) => normalized.endsWith(suffix))
  );
}

function isDirectMediaParameterKey(key: string): boolean {
  const segments = key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u);
  return segments.some((segment) =>
    ["task", "model", "provider", "route", "url", "path", "resource"].includes(segment)
  );
}

function isRendererUnsafeMetadataKey(key: string): boolean {
  const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
  if (normalized === "credentialkind" || normalized === "credentialrequired") {
    return false;
  }
  const segments = key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((segment) => segment.length > 0);
  return isCredentialKey(key) ||
    ["credentialref", "credentialreference"].includes(normalized) ||
    segments.some((segment) =>
      [
        "credential",
        "credentials",
        "secret",
        "password",
        "task",
        "snapshot",
        "path",
        "directory",
      ].includes(segment)
    ) ||
    normalized === "task" ||
    normalized === "taskid" ||
    normalized === "snapshot" ||
    normalized === "snapshotid" ||
    normalized === "snapshotbody" ||
    normalized === "path" ||
    normalized === "directory" ||
    normalized.endsWith("taskid") ||
    normalized.endsWith("snapshot") ||
    normalized.endsWith("snapshotid") ||
    normalized.endsWith("path") ||
    normalized.endsWith("directory");
}

function isResourceShapedObject(value: object): boolean {
  return ["digest", "id", "schema_version", "task_id"].every((key) =>
    Object.prototype.hasOwnProperty.call(value, key)
  );
}

function containsCredentialAssignment(value: string): boolean {
  for (const match of value.matchAll(credentialAssignmentPattern)) {
    const key = match[0].split(/[:=]/u, 1)[0];
    if (key !== undefined && isCredentialKey(key.trim())) return true;
  }
  return false;
}

function containsDisallowedUriShape(value: string): boolean {
  for (const match of value.matchAll(uriShapePattern)) {
    const scheme = match[1]?.toLowerCase();
    if (
      scheme !== "http" &&
      scheme !== "https" &&
      scheme !== "ws" &&
      scheme !== "wss"
    ) {
      return true;
    }
  }
  return false;
}

function hasUnsafeNonPathContractString(value: string): boolean {
  return (
    standaloneCredentialPattern.test(value) ||
    compactJwtPattern.test(value) ||
    providerCredentialPattern.test(value) ||
    containsCredentialAssignment(value) ||
    secretQueryParameterPattern.test(value) ||
    uriUserinfoCredentialPattern.test(value) ||
    containsDisallowedUriShape(value)
  );
}

function isUnsafeContractString(value: string): boolean {
  return hasUnsafeNonPathContractString(value) ||
    posixAbsolutePathPattern.test(value.trim()) ||
    windowsAbsolutePathPattern.test(value);
}

function hasRendererSensitivePathSegment(value: string): boolean {
  return value.split("/").some((segment) =>
    legacyTaskIdPattern.test(segment) ||
    timestampedTaskIdPattern.test(segment) ||
    forbiddenOpaqueValuePattern.test(segment) ||
    providerSnapshotIdPattern.test(segment)
  );
}

function containsForbiddenOpaqueSegment(value: string): boolean {
  return value.split(/[._:/-]+/u).some(isCredentialKey);
}

export const correlationIdSchema = z.string().regex(/^correlation_[a-z0-9]{26}$/u);
export {adapterIdentitySchema,type AdapterIdentity} from "@onepix/domain";

export const safeGenerationDetailSchema = z.string().min(1)
  .transform((value) => redactGenerationDetail(value))
  .pipe(z.string().min(1).max(diagnosticDetailLimit).refine(
    (value) => !isUnsafeContractString(value) && !urlShapePattern.test(value),
    "Generation diagnostic detail is unsafe",
  ));

export const generationDiagnosticSchema = z.object({
  code: z.enum(["CANCELLED", "INPUT_INVALID", "OUTPUT_INVALID", "UNAVAILABLE"]),
  detail: safeGenerationDetailSchema,
  retryable: z.boolean(),
}).strict();
export type GenerationDiagnostic = z.infer<typeof generationDiagnosticSchema>;

export type StrictJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly StrictJsonValue[]
  | { readonly [key: string]: StrictJsonValue };

function isStrictJsonValue(value: unknown): value is StrictJsonValue {
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "string") return !isUnsafeContractString(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isStrictJsonValue);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.entries(value).every(
      ([key, nested]) => !isCredentialKey(key) && isStrictJsonValue(nested),
    );
}

function isDirectMediaParameterValue(value: unknown): value is StrictJsonValue {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") {
    return !isUnsafeContractString(value) &&
      !directMediaUrlPattern.test(value) &&
      !relativePathPattern.test(value) &&
      !timestampedTaskIdPattern.test(value) &&
      !legacyTaskIdPattern.test(value);
  }
  if (Array.isArray(value)) return value.every(isDirectMediaParameterValue);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    isResourceShapedObject(value)
  ) {
    return false;
  }
  return Object.entries(value).every(
    ([key, nested]) =>
      !isCredentialKey(key) &&
      (!isDirectMediaParameterKey(key) || (key === "reference_task_type" &&
        typeof nested === "string" && ["auto", "reference", "edit", "extend"].includes(nested))) &&
      isDirectMediaParameterValue(nested),
  );
}

function cloneRendererSafeMetadataArray(
  value: readonly unknown[],
): readonly StrictJsonValue[] | undefined {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some((key) => typeof key === "symbol")) {
    return undefined;
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    lengthDescriptor.value !== value.length ||
    lengthDescriptor.enumerable
  ) {
    return undefined;
  }
  const clone: StrictJsonValue[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      return undefined;
    }
    const nested = cloneRendererSafeMetadataValue(descriptor.value);
    if (nested === undefined) return undefined;
    clone.push(nested);
  }
  if (
    Object.keys(descriptors).some((key) =>
      key !== "length" && (!/^(?:0|[1-9][0-9]*)$/u.test(key) || Number(key) >= value.length)
    )
  ) {
    return undefined;
  }
  return clone;
}

function cloneRendererSafeMetadataRecord(
  value: object,
): { readonly [key: string]: StrictJsonValue } | undefined {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (Reflect.ownKeys(value).some((key) => typeof key === "symbol")) {
    return undefined;
  }
  const basePathField = cloneClosedBasePathField(value);
  if (basePathField !== undefined) return basePathField;
  const clone: Record<string, StrictJsonValue> = Object.create(null) as Record<
    string,
    StrictJsonValue
  >;
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      (key !== "reference_task_type" && isRendererUnsafeMetadataKey(key))
    ) {
      return undefined;
    }
    const nested = cloneRendererSafeMetadataValue(descriptor.value);
    if (nested === undefined) return undefined;
    if (key === "reference_task_type") {
      // Only the public mode schema may cross to Settings. Values and arbitrary task metadata stay private.
      if (nested === null || typeof nested !== "object" || Array.isArray(nested) ||
        Object.keys(nested).length !== 2 || !("default" in nested) || nested.default !== "auto" ||
        !("enum" in nested) || JSON.stringify(nested.enum) !== JSON.stringify(["auto", "reference", "edit", "extend"])) return undefined;
    }
    Object.defineProperty(clone, key, {
      configurable: true,
      enumerable: true,
      value: nested,
      writable: true,
    });
  }
  return clone;
}

function cloneClosedBasePathField(
  value: object,
): { readonly [key: string]: StrictJsonValue } | undefined {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors).sort();
  if (
    keys.length !== 4 ||
    keys.join("\0") !== ["default", "kind", "name", "options"].sort().join("\0")
  ) {
    return undefined;
  }
  const data = (name: string): unknown => {
    const descriptor = descriptors[name];
    return descriptor !== undefined && "value" in descriptor && descriptor.enumerable
      ? descriptor.value
      : undefined;
  };
  const defaultValue = data("default");
  const options = data("options");
  if (
    data("kind") !== "enum" ||
    data("name") !== "base_path" ||
    typeof defaultValue !== "string" ||
    !Array.isArray(options) ||
    (options.length !== 1 && options.length !== 2) ||
    Object.getOwnPropertyDescriptor(options, "0")?.value !== defaultValue ||
    !isCanonicalProviderBasePath(defaultValue)
  ) {
    return undefined;
  }
  // Only the two fixed Model Studio chat protocols can be selected on one template.
  if (options.length === 2 && (defaultValue !== "/compatible-mode/v1" ||
      Object.getOwnPropertyDescriptor(options, "1")?.value !== "/api/v1")) return undefined;
  return {
    default: defaultValue,
    kind: "enum",
    name: "base_path",
    options: options.length === 2 ? [defaultValue, "/api/v1"] : [defaultValue],
  };
}

function isCanonicalProviderBasePath(value: string): boolean {
  if (value === "") return true;
  return value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("//") &&
    !value.endsWith("/") &&
    !/[%\\?#\p{White_Space}\p{Cc}\p{Cf}]/u.test(value) &&
    /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value) &&
    !value.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * Copies only plain Renderer-safe JSON metadata. Descriptor inspection rejects
 * accessors, symbols, non-enumerables, custom prototypes, and MessagePorts
 * without evaluating caller-owned getters.
 */
export function cloneRendererSafeMetadataValue(
  value: unknown,
): StrictJsonValue | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const isRelativeEndpointPath = rendererRelativeEndpointPathPattern.test(value);
    return !(isRelativeEndpointPath
      ? hasUnsafeNonPathContractString(value) || hasRendererSensitivePathSegment(value)
      : isUnsafeContractString(value)) &&
      !legacyTaskIdPattern.test(value) &&
      !timestampedTaskIdPattern.test(value) &&
      !providerSnapshotIdPattern.test(value)
      ? value
      : undefined;
  }
  if (Array.isArray(value)) return cloneRendererSafeMetadataArray(value);
  if (typeof value !== "object") return undefined;
  return cloneRendererSafeMetadataRecord(value);
}

export function isRendererSafeMetadataValue(value: unknown): boolean {
  return cloneRendererSafeMetadataValue(value) !== undefined;
}

export const strictJsonValueSchema = z.custom<StrictJsonValue>(isStrictJsonValue, {
  message: "Expected strict JSON",
});
export const strictJsonRecordSchema = z.custom<{ readonly [key: string]: StrictJsonValue }>(
  (value): value is { readonly [key: string]: StrictJsonValue } =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    isStrictJsonValue(value),
  { message: "Expected a strict JSON record" },
);
export type StrictJsonRecord = z.infer<typeof strictJsonRecordSchema>;

export const directMediaParametersSchema = z.custom<StrictJsonRecord>(
  (value): value is StrictJsonRecord =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    isDirectMediaParameterValue(value),
  { message: "Expected provider-neutral direct media parameters" },
);

export const generationTaskIdSchema = taskIdSchema;
export const generationArtifactRefSchema = artifactRefSchema;
export const generationResourceRefSchema = z.union([
  artifactRefSchema,
  resourceRefSchema,
]);
export const generationCapabilitySelectionSchema = capabilitySelectionSchema;
export type GenerationCapabilitySelection = CapabilitySelection;
export type GenerationArtifactRef = ArtifactRef;
export type GenerationResourceRef = ArtifactRef | ResourceRef;
export type GenerationTaskId = TaskId;

export const opaqueExternalTaskRefSchema = z.string()
  .regex(/^[A-Za-z0-9._:/-]{1,256}$/u)
  .refine(
    (value) =>
      !containsForbiddenOpaqueSegment(value) &&
      !isUnsafeContractString(value) &&
      !urlShapePattern.test(value),
    "Expected an opaque external task reference",
  );

export function redactGenerationDetail(value: string, sensitive = ""): string {
  const redacted = "[REDACTED]";
  let result = sensitive.length > 0 ? value.replaceAll(sensitive, redacted) : value;
  result = result.replace(/\b(?:basic|bearer)\s+[^\s,;|]+/giu, redacted);
  result = result.replace(
    /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu,
    redacted,
  );
  result = result.replace(
    /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/gu,
    redacted,
  );
  result = result.replace(
    credentialAssignmentPattern,
    (match) => {
      const key = match.split(/[:=]/u, 1)[0];
      return key !== undefined && isCredentialKey(key.trim()) ? redacted : match;
    },
  );
  result = result.replace(/([?&](?:token|key|signature|sig|authorization)=[^&#\s|]*)/giu, redacted);
  result = result.replace(uriShapePattern, redacted);
  result = result.replace(
    /(^|[\s'"(=:])(?:[a-z]:[\\/]|\\\\)[^\s,;|'"<>]*/giu,
    `$1${redacted}`,
  );
  result = result.replace(
    /(^|[\s'"(=]|:(?!\/\/))\/(?:[^/\s,;|'"<>]+\/)*[^\s,;|'"<>]*/gu,
    `$1${redacted}`,
  );
  result = result.replace(
    /\b(?:command|cmd|executable)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;|]+)/giu,
    redacted,
  );
  result = result.replace(/\b(?:art|comfy_output|res|workflow)_[a-z0-9_-]{8,64}\b/giu, redacted);
  return result.length <= diagnosticDetailLimit
    ? result
    : `${result.slice(0, diagnosticDetailLimit - 3)}...`;
}
