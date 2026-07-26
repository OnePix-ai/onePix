import { capabilitySelectionSchema, type CapabilitySelection } from "@onepix/application";
import {
  artifactRefSchema,
  contractVersionSchema,
  resourceRefSchema,
  taskIdSchema,
  type ArtifactRef,
  type ResourceRef,
  type TaskId,
} from "@onepix/domain";
import { z } from "zod";

const diagnosticDetailLimit = 1_024;

export const correlationIdSchema = z.string().regex(/^correlation_[a-z0-9]{26}$/u);
export const adapterIdentitySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u),
  version: contractVersionSchema,
}).strict();
export type AdapterIdentity = z.infer<typeof adapterIdentitySchema>;

export const generationDiagnosticSchema = z.object({
  code: z.enum(["CANCELLED", "INPUT_INVALID", "OUTPUT_INVALID", "UNAVAILABLE"]),
  detail: z.string().min(1).max(diagnosticDetailLimit),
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

const credentialParameterKeySchema = /^(?:api[-_]?key|access[-_]?token|authorization|credentials?|password|secrets?)$/iu;
const absolutePathValueSchema = /^(?:\/|[a-z]:\\|\\\\)/iu;

function isStrictJsonValue(value: unknown): value is StrictJsonValue {
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "string") return !absolutePathValueSchema.test(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isStrictJsonValue);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.entries(value).every(
      ([key, nested]) => !credentialParameterKeySchema.test(key) && isStrictJsonValue(nested),
    );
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

export const generationTaskIdSchema = taskIdSchema;
export const generationArtifactRefSchema = artifactRefSchema;
export const generationResourceRefSchema = resourceRefSchema;
export const generationCapabilitySelectionSchema = capabilitySelectionSchema;
export type GenerationCapabilitySelection = CapabilitySelection;
export type GenerationArtifactRef = ArtifactRef;
export type GenerationResourceRef = ResourceRef;
export type GenerationTaskId = TaskId;

export function redactGenerationDetail(value: string, sensitive = ""): string {
  const redacted = "[REDACTED]";
  let result = sensitive.length > 0 ? value.replaceAll(sensitive, redacted) : value;
  result = result.replace(/\b(?:basic|bearer)\s+[^\s,;|]+/giu, redacted);
  result = result.replace(/([?&](?:token|key|signature|sig|authorization)=[^&#\s|]*)/giu, redacted);
  result = result.replace(/\b(?:https?|wss?|file):\/\/[^\s,;|'"<>]+/giu, redacted);
  result = result.replace(/\b[a-z]:\\[^\s,;|'"<>]+/giu, redacted);
  result = result.replace(/(^|[\s'"(=])\/(?:[^/\s,;|'"<>]+\/)*[^\s,;|'"<>]*/gu, `$1${redacted}`);
  result = result.replace(
    /\b(?:command|cmd|executable)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;|]+)/giu,
    redacted,
  );
  result = result.replace(/\b(?:art|comfy_output|res|workflow)_[a-z0-9_-]{8,64}\b/giu, redacted);
  return result.length <= diagnosticDetailLimit
    ? result
    : `${result.slice(0, diagnosticDetailLimit - 3)}...`;
}
